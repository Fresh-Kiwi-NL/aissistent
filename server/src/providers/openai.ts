import OpenAI from 'openai';
import { config } from '../config.ts';
import type { Message, Provider, ToolCall, TurnRequest } from '../types.ts';
import { ProviderError } from './errors.ts';
import { AUDIO_TYPES, IMAGE_TYPES, isEmptyTurn, parseCall, userText, visibleFiles } from './shared.ts';

type Item = OpenAI.Responses.ResponseInputItem;
const NOT_CHAT = /embed|whisper|tts|dall-e|image|audio|realtime|moderation|transcri|translat|sora|babbage|davinci|instruct|live|search-api|codex|healthcare/;
/** Models without reasoning reject the request for encrypted reasoning. */
const NO_REASONING = /^(ft:)?(gpt-3|gpt-4|chatgpt)/;

export function toResponses(messages: Message[]): Item[] {
  return messages.filter((m) => !isEmptyTurn(m)).flatMap((m): Item[] => {
    if (m.role === 'user') {
      const files = visibleFiles(m, [...IMAGE_TYPES, ...AUDIO_TYPES, 'application/pdf']).map(({ file, base64 }) => {
        const url = `data:${file.mime};base64,${base64}`;
        if (AUDIO_TYPES.includes(file.mime)) return { type: 'input_audio' as const, audio_url: url };
        return file.mime === 'application/pdf'
          ? { type: 'input_file' as const, filename: file.name, file_data: url }
          : { type: 'input_image' as const, image_url: url, detail: 'auto' as const };
      });
      return [{ role: 'user', content: [...files, { type: 'input_text', text: userText(m) }] }];
    }
    if (m.role === 'tool') {
      return [{ type: 'function_call_output', call_id: m.callId, output: m.isError ? `Error: ${m.result}` : m.result }];
    }
    if (m.raw) return m.raw as Item[];
    return [
      ...(m.text ? [{ role: 'assistant' as const, content: m.text }] : []),
      ...m.toolCalls.map((c) => ({ type: 'function_call' as const, call_id: c.id, name: c.name, arguments: JSON.stringify(c.args) })),
    ];
  });
}

/** OpenAI's own API. Its newest models only support tools through the Responses API. */
export function openaiProvider(apiKey: string): Provider {
  const client = new OpenAI({ apiKey });
  return {
    id: 'openai',
    label: 'OpenAI',
    async listModels() {
      const models = [];
      for await (const m of client.models.list()) if (!NOT_CHAT.test(m.id)) models.push({ id: m.id, name: m.id, created: m.created });
      // A name with a date is a fixed copy of the model without it.
      const ids = new Set(models.map((m) => m.id));
      return models.filter((m) => !ids.has(m.id.replace(/-\d{4}-\d{2}-\d{2}$/, '')) || !/-\d{4}-\d{2}-\d{2}$/.test(m.id)).sort((a, b) => b.created - a.created).map(({ id, name }) => ({ id, name }));
    },
    async run(req: TurnRequest) {
      const stream = await client.responses.create({
        model: req.model,
        ...(req.system ? { instructions: req.system } : {}),
        input: toResponses(req.messages),
        tools: req.tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: false })),
        // Older models have a lower limit than this and refuse the request; their own default is fine.
        ...(NO_REASONING.test(req.model) ? {} : { max_output_tokens: config.maxOutputTokens }),
        store: false,
        stream: true,
        ...(NO_REASONING.test(req.model) ? {} : { include: ['reasoning.encrypted_content'] }),
      }, { signal: req.signal, maxRetries: 0 });
      let text = '';
      let final: OpenAI.Responses.Response | undefined;
      for await (const event of stream) {
        req.onActivity();
        if (event.type === 'response.output_text.delta' || event.type === 'response.refusal.delta') {
          text += event.delta;
          req.onText(event.delta);
        } else if (event.type === 'response.completed' || event.type === 'response.incomplete') {
          final = event.response;
        } else if (event.type === 'response.failed') {
          const { code, message } = event.response.error ?? {};
          throw new ProviderError(`${message ?? 'OpenAI could not finish the response.'} (${code ?? 'server_error'})`, code === 'rate_limit_exceeded' ? 429 : code === 'server_error' || !code ? 500 : 400);
        } else if (event.type === 'error') {
          throw new ProviderError(event.message, /rate_limit/.test(event.code ?? '') ? 429 : /server_error|^$/.test(event.code ?? '') ? 500 : 400);
        }
      }
      if (!final) throw new ProviderError('The connection to OpenAI closed before the answer was complete.');
      const usage = { input: final.usage?.input_tokens ?? 0, output: final.usage?.output_tokens ?? 0, cached: final.usage?.input_tokens_details?.cached_tokens ?? 0 };
      if (final.status === 'incomplete') {
        const stop = final.incomplete_details?.reason === 'content_filter' ? 'refusal' : 'length';
        return { text, thinking: '', toolCalls: [], raw: undefined, stop, usage };
      }
      const toolCalls = final.output.flatMap((i): ToolCall[] => (i.type === 'function_call' ? [parseCall(i.call_id, i.name, i.arguments)] : []));
      return { text, thinking: '', toolCalls, raw: toolCalls.length ? final.output : undefined, stop: toolCalls.length ? 'tools' : 'done', usage };
    },
  };
}
