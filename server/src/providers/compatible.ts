import { randomUUID } from 'node:crypto';
import OpenAI from 'openai';
import type { Message, Provider, TurnRequest, Usage } from '../types.ts';
import { ProviderError } from './errors.ts';
import { AUDIO_TYPES, IMAGE_TYPES, isEmptyTurn, parseCall, recording, userText, visibleFiles } from './shared.ts';

type ChatMessage = OpenAI.Chat.ChatCompletionMessageParam;
type Options = { id: string; label: string; baseURL: string; apiKey: string; pdf?: boolean; openRouter?: boolean; context?: number };

export function toChat(messages: Message[], pdf = false): ChatMessage[] {
  return messages.filter((m) => !isEmptyTurn(m)).map((m): ChatMessage => {
    if (m.role === 'user') {
      const files = visibleFiles(m, [...IMAGE_TYPES, ...AUDIO_TYPES, ...(pdf ? ['application/pdf'] : [])]).map(({ file, base64 }) => {
        const url = `data:${file.mime};base64,${base64}`;
        // The types only know two formats, but OpenRouter takes more of them.
        if (AUDIO_TYPES.includes(file.mime)) return { type: 'input_audio' as const, input_audio: { data: base64, format: recording(file.path)![1] as 'mp3' } };
        return file.mime === 'application/pdf'
          ? { type: 'file' as const, file: { filename: file.name, file_data: url } }
          : { type: 'image_url' as const, image_url: { url } };
      });
      const text = userText(m);
      return { role: 'user', content: files.length ? [{ type: 'text', text }, ...files] : text };
    }
    if (m.role === 'tool') return { role: 'tool', tool_call_id: m.callId, content: m.isError ? `Error: ${m.result}` : m.result };
    if (m.raw) return m.raw as ChatMessage;
    return { role: 'assistant', content: m.text || null, ...toolCallParam(m.toolCalls) };
  });
}

const toolCallParam = (calls: { id: string; name: string; args: unknown }[]) => calls.length
  ? { tool_calls: calls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: JSON.stringify(c.args) } })) }
  : {};

/** Any API that speaks OpenAI's Chat Completions format: OpenRouter, Ollama, vLLM, LM Studio, Mistral and so on. */
export function compatibleProvider(options: Options): Provider {
  const client = new OpenAI({ apiKey: options.apiKey || 'none', baseURL: options.baseURL });
  return {
    id: options.id,
    label: options.label,
    async listModels() {
      const models = [];
      for await (const m of client.models.list()) {
        const extra = m as unknown as {
          name?: string; supported_parameters?: string[]; context_length?: number; max_model_len?: number;
          top_provider?: { context_length?: number | null; max_completion_tokens?: number | null }; architecture?: { input_modalities?: string[] };
        };
        if (options.openRouter && !extra.supported_parameters?.includes('tools')) continue;
        models.push({
          id: m.id, name: extra.name ?? m.id, context: options.context ?? extra.top_provider?.context_length ?? extra.context_length ?? extra.max_model_len,
          maxOutput: extra.top_provider?.max_completion_tokens ?? undefined, images: extra.architecture?.input_modalities?.includes('image'),
        });
      }
      return models;
    },
    async run(req: TurnRequest) {
      const stream = await client.chat.completions.create({
        model: req.model,
        messages: [...(req.system ? [{ role: 'system' as const, content: req.system }] : []), ...toChat(req.messages, options.pdf)],
        ...(req.tools.length ? { tools: req.tools.map((t) => ({ type: 'function' as const, function: t })) } : {}),
        stream: true,
        stream_options: { include_usage: true },
        // Claude only reuses its prompt cache when asked to; other models do so by themselves.
        ...(options.openRouter && req.model.startsWith('anthropic/') ? { cache_control: { type: 'ephemeral' } } : {}),
      }, { signal: req.signal, maxRetries: 0 });

      let text = '';
      let thinking = '';
      let finish: string | null = null;
      const reasoningDetails: unknown[] = [];
      let reasoningContent = '';
      const usage: Usage = { input: 0, output: 0 };
      const calls: { id: string; name: string; args: string }[] = [];
      for await (const chunk of stream) {
        req.onActivity();
        const failure = (chunk as { error?: { message?: string; code?: number | string } }).error;
        if (failure) throw new ProviderError(failure.message ?? `${options.label} reported an error.`, Number(failure.code) || 502);
        if (chunk.usage) {
          const { cost } = chunk.usage as { cost?: number };
          Object.assign(usage, { input: chunk.usage.prompt_tokens, output: chunk.usage.completion_tokens, cached: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0, ...(typeof cost === 'number' ? { cost } : {}) });
        }
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        finish = choice.finish_reason ?? finish;
        const delta = (choice.delta ?? {}) as OpenAI.Chat.ChatCompletionChunk.Choice.Delta
          & { reasoning?: string; reasoning_content?: string; reasoning_details?: unknown[] };
        if (delta.content) { text += delta.content; req.onText(delta.content); }
        const thought = delta.reasoning ?? delta.reasoning_content;
        if (thought) { thinking += thought; req.onThinking(thought); }
        if (delta.reasoning_content) reasoningContent += delta.reasoning_content;
        if (delta.reasoning_details) reasoningDetails.push(...delta.reasoning_details);
        for (const part of delta.tool_calls ?? []) {
          const call = (calls[part.index ?? calls.length] ??= { id: '', name: '', args: '' });
          if (part.id) call.id = part.id;
          if (part.function?.name) call.name = part.function.name;
          call.args += part.function?.arguments ?? '';
        }
      }
      if (!finish) throw new ProviderError(`The connection to ${options.label} closed before the answer was complete.`);
      if (finish === 'error') throw new ProviderError(`${options.label} could not finish the response.`, 502);
      if (finish === 'length') return { text, thinking, toolCalls: [], raw: undefined, stop: 'length', usage };
      if (finish === 'content_filter') return { text, thinking, toolCalls: [], raw: undefined, stop: 'refusal', usage };
      // Some local servers leave ids out or repeat them within a turn.
      const seen = new Set<string>();
      const toolCalls = calls.filter(Boolean).map((c) => {
        const id = c.id && !seen.has(c.id) ? c.id : randomUUID();
        seen.add(id);
        return parseCall(id, c.name, c.args);
      });
      const raw = toolCalls.length ? {
        role: 'assistant', content: text || null, ...toolCallParam(toolCalls),
        ...(reasoningDetails.length ? { reasoning_details: reasoningDetails } : {}),
        ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
      } : undefined;
      return { text, thinking, toolCalls, raw, stop: toolCalls.length ? 'tools' : 'done', usage };
    },
  };
}
