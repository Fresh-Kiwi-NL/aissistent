import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.ts';
import type { Message, Provider, TurnRequest } from '../types.ts';
import { ProviderError } from './errors.ts';
import { IMAGE_TYPES, isEmptyTurn, userText, visibleFiles } from './shared.ts';

/** Models from before adaptive thinking existed. They get no thinking parameter at all. */
const PRE_ADAPTIVE = /claude-(3|(opus|sonnet|haiku)-4-(0|1|5|2025))/;
const safeId = (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, '_');

export function toAnthropic(messages: Message[]): Anthropic.MessageParam[] {
  const out: Anthropic.MessageParam[] = [];
  const pushUser = (blocks: Anthropic.ContentBlockParam[]) => {
    const last = out.at(-1);
    // All results of one turn must be in a single user message.
    if (last?.role === 'user') (last.content as Anthropic.ContentBlockParam[]).push(...blocks);
    else out.push({ role: 'user', content: blocks });
  };
  for (const m of messages) {
    if (isEmptyTurn(m)) continue;
    if (m.role === 'user') {
      const files = visibleFiles(m, [...IMAGE_TYPES, 'application/pdf']).map(({ file, base64 }) =>
        file.mime === 'application/pdf'
          ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64 } }
          : { type: 'image', source: { type: 'base64', media_type: file.mime, data: base64 } });
      pushUser([...files as Anthropic.ContentBlockParam[], { type: 'text', text: userText(m) }]);
    } else if (m.role === 'tool') {
      pushUser([{ type: 'tool_result', tool_use_id: safeId(m.callId), content: m.result || '(no output)', is_error: m.isError }]);
    } else if (m.raw) {
      out.push({ role: 'assistant', content: m.raw as Anthropic.ContentBlockParam[] });
    } else {
      out.push({
        role: 'assistant',
        content: [
          ...(m.text.trim() ? [{ type: 'text' as const, text: m.text }] : []),
          ...m.toolCalls.map((c) => ({ type: 'tool_use' as const, id: safeId(c.id), name: c.name, input: c.args })),
        ],
      });
    }
  }
  return out;
}

export function anthropicProvider(apiKey: string): Provider {
  const client = new Anthropic({ apiKey });
  return {
    id: 'anthropic',
    label: 'Anthropic',
    async listModels() {
      const models = [];
      for await (const m of client.models.list({ limit: 100 })) {
        models.push({ id: m.id, name: m.display_name, context: m.max_input_tokens ?? undefined, maxOutput: m.max_tokens ?? undefined, images: true });
      }
      return models;
    },
    async run(req: TurnRequest) {
      const stream = client.messages.stream({
        model: req.model,
        max_tokens: Math.min(config.maxOutputTokens, req.maxOutput ?? Infinity),
        cache_control: { type: 'ephemeral' },
        ...(PRE_ADAPTIVE.test(req.model) ? {} : { thinking: { type: 'adaptive', display: 'summarized' } }),
        ...(req.system ? { system: req.system } : {}),
        tools: req.tools.map((t) => ({
          name: t.name, description: t.description, eager_input_streaming: true,
          input_schema: t.parameters as Anthropic.Tool.InputSchema,
        })),
        messages: toAnthropic(req.messages),
      }, { signal: req.signal, maxRetries: 0 });
      let sawText = false;
      for await (const event of stream) {
        req.onActivity();
        if (event.type === 'content_block_start' && event.content_block.type === 'text') {
          if (sawText) req.onText('\n\n');
          sawText = true;
        }
        if (event.type !== 'content_block_delta') continue;
        if (event.delta.type === 'text_delta') req.onText(event.delta.text);
        if (event.delta.type === 'thinking_delta') req.onThinking(event.delta.thinking);
      }
      const message = await stream.finalMessage();
      const usage = {
        input: message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0),
        output: message.usage.output_tokens, cached: message.usage.cache_read_input_tokens ?? 0, written: message.usage.cache_creation_input_tokens ?? 0,
      };
      const text = message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n\n');
      const thinking = message.content.flatMap((b) => (b.type === 'thinking' ? [b.thinking] : [])).join('\n\n');
      if ((message.stop_reason as string) === 'model_context_window_exceeded' && !text) throw new ProviderError('The context window is full: context length exceeded.', 400);
      if (message.stop_reason === 'tool_use') {
        const toolCalls = message.content.flatMap((b) =>
          b.type === 'tool_use'
            ? [b.input && typeof b.input === 'object' && !Array.isArray(b.input)
              ? { id: b.id, name: b.name, args: b.input as Record<string, unknown> }
              : { id: b.id, name: b.name, args: {}, invalid: true }]
            : []);
        return { text, thinking, toolCalls, raw: message.content, stop: 'tools', usage };
      }
      const stop = message.stop_reason === 'refusal' ? 'refusal' : ['max_tokens', 'model_context_window_exceeded'].includes(message.stop_reason ?? '') ? 'length' : 'done';
      return { text, thinking, toolCalls: [], raw: undefined, stop, usage };
    },
  };
}
