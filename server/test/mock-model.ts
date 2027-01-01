/** A stand-in for the three model APIs. What it does depends on the words in the last user message. */
import { createServer } from 'node:http';
import { Readable } from 'node:stream';

export type Seen = { api: string; body: any };

type Plan = { text?: string; call?: { name: string; args: unknown }; /** Calls in the same turn, only for a server with the API of OpenAI. */ more?: { name: string; args: unknown }[]; slow?: boolean; fail?: boolean };

/** "learned" is what it finds worth remembering. */
const control: { fault?: (seen: Seen, size: number) => Fault; learned?: string } = {};
function plan(lastUser: string, toolResults: string[], allText: string): Plan {
  // Lines such as CALL {"name":...} are carried out one after the other. "@Buy" stands for the reference of that element on the page.
  const script = [...lastUser.matchAll(/^CALL (.*)$/gm)].map((m) => m[1]);
  if (toolResults.length < script.length) {
    const page = toolResults.at(-1) ?? '';
    const line = script[toolResults.length].replace(/"@([^"]+)"/g, (_, name) => `"${page.split('\n').find((l) => l.includes(name) && l.includes('[ref='))?.match(/\[ref=(\w+)\]/)?.[1] ?? 'missing'}"`);
    const [call, ...more] = [JSON.parse(line)].flat();
    return { call, more };
  }
  if (lastUser.startsWith('Already remembered:')) return { text: control.learned ?? (lastUser.includes('sister Eva') ? 'Here: [{"text": "Eva, the sister of the user, is allergic to nuts."}]' : '[]') };
  if (lastUser.startsWith('The title now:')) return { text: lastUser.includes('Request: make it a dinner') ? 'Dinner for Eva' : lastUser.split('\n')[0].slice(15) };
  if (lastUser.startsWith('Request:\n')) return { text: '"Party for Eva."' };
  if (lastUser.includes('Write a summary')) return { text: 'SUMMARY-OF-OLD-TURNS' };
  if (toolResults.length && lastUser.includes('KEEPBUSY')) return { text: 'busy one two three four five', slow: true };
  if (toolResults.length && lastUser.includes('SILENT')) return { text: '' };
  if (toolResults.length) return { text: `Tool said: ${toolResults.at(-1)}` };
  if (lastUser.includes('This is a check-in')) return lastUser.includes('SNEAKY') ? { call: { name: 'write_file', args: { path: 'sneaky.txt', content: 'x' } } } : { text: 'NOTHING_TO_REPORT' };
  if (lastUser.includes('DELETE')) return { call: { name: 'delete_file', args: { path: 'victim.txt' } } };
  if (lastUser.includes('CONNECTOR')) return { call: { name: 'my_mail__send', args: {} } };
  if (lastUser.includes('BADARGS')) return { call: { name: 'write_file', args: { path: 5 } } };
  if (lastUser.includes('WRITE')) return { call: { name: 'write_file', args: { path: 'notes/a.md', content: 'hello' } } };
  if (lastUser.includes('SCHEDULE')) return { call: { name: 'schedule_task', args: { title: 'Check', instructions: 'QUIET', cron: '0 8 * * *' } } };
  if (lastUser.includes('KEEPBUSY')) return { call: { name: 'list_files', args: {} } };
  if (lastUser.includes('ASKME')) return { call: { name: 'ask_user', args: { question: 'Which day?', options: ['Friday', 'Saturday'] } } };
  if (lastUser.includes('GOAL')) return { call: { name: 'track_goal', args: { title: 'Move house', notes: 'In spring', next_step: 'Find a mover', due: lastUser.includes('BADDATE') ? '2027-02-30' : '2027-03-01' } } };
  if (lastUser.includes('FINDOLD')) return { call: { name: 'search_conversations', args: { query: 'zebra 100%' } } };
  if (lastUser.includes('SKILLSAVE')) return { call: { name: 'save_skill', args: { name: 'weekly-report', description: 'Weekly report', instructions: 'Three bullets' } } };
  if (lastUser.includes('QUIET')) return { text: 'NOTHING_TO_REPORT' };
  if (lastUser.includes('SLOW')) return { text: 'one two three four five six seven eight nine ten', slow: true };
  if (lastUser.includes('FAIL')) return { fail: true };
  if (lastUser.includes('RECALL')) return { text: allText.includes('SUMMARY-OF-OLD-TURNS') ? 'has summary' : 'no summary' };
  return { text: 'Hello there' };
}

const flat = (content: any): string => (typeof content === 'string' ? content : (content ?? []).map((p: any) => p.text ?? '').join('\n'));

/** What goes wrong with a request: an answer with an error, a connection that breaks halfway, or silence. */
export type Fault = { status: number; message: string; headers?: Record<string, string> } | 'drop' | 'hang' | undefined;

export function startMock() {
  const seen: Seen[] = [];
  let calls = 0;
  const server = createServer(async (req, res) => {
    if (req.url!.endsWith('/audio/transcriptions')) {
      const form = await new Response(Readable.toWeb(req) as any, { headers: { 'content-type': req.headers['content-type']! } }).formData();
      return res.end(JSON.stringify({ text: `${(form.get('file') as File).name} ${form.get('model')} ${req.headers.authorization}` }));
    }
    if (req.url!.endsWith('/images/generations')) return res.end(JSON.stringify({ data: [{ b64_json: 'iVBORw0KGgo=' }] }));
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.method === 'GET') {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ object: 'list', has_more: false, first_id: 'mock', last_id: 'mock', data: [{ id: 'small', type: 'model', object: 'model', display_name: 'Small', created: 1, owned_by: 'x', max_input_tokens: 16000, max_tokens: 1000, max_model_len: 16000 }, { id: 'mock', type: 'model', object: 'model', display_name: 'Mock', created: 1, owned_by: 'x' }] }));
    }
    const body = JSON.parse(raw);
    const api = req.url!.includes('/messages') ? 'anthropic' : req.url!.includes('/responses') ? 'openai' : 'chat';
    seen.push({ api, body });
    const fault = control.fault?.({ api, body }, raw.length);
    if (fault === 'hang') return;
    if (fault && fault !== 'drop') {
      res.writeHead(fault.status, { 'content-type': 'application/json', ...fault.headers });
      return res.end(JSON.stringify({ error: { message: fault.message, type: 'error' } }));
    }

    let lastUser = '';
    let results: string[] = [];
    for (const m of body.messages ?? body.input) {
      if (m.role === 'user') {
        const toolParts = Array.isArray(m.content) ? m.content.filter((p: any) => p.type === 'tool_result') : [];
        if (toolParts.length) results.push(...toolParts.map((p: any) => flat(p.content)));
        if (flat(m.content)) { lastUser = flat(m.content); results = []; }
      } else if (m.role === 'tool') results.push(m.content);
      else if (m.type === 'function_call_output') results.push(m.output);
    }
    const p = plan(lastUser, results, raw);
    if (p.fail) { res.statusCode = 400; res.setHeader('content-type', 'application/json'); return res.end('{"error":{"message":"mock says no","type":"invalid_request_error"}}'); }

    res.setHeader('content-type', 'text/event-stream');
    const send = (data: any) => res.write(`${data.type && api !== 'chat' ? `event: ${data.type}\n` : ''}data: ${JSON.stringify(data)}\n\n`);
    const words = p.text?.match(/\S+\s*/g) ?? [];
    const pause = () => new Promise((r) => setTimeout(r, p.slow ? 150 : 0));
    const id = `call_${++calls}`;
    if (fault === 'drop') {
      if (api === 'chat') send({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'half an ' }, finish_reason: null }] });
      else if (api === 'openai') send({ type: 'response.output_text.delta', delta: 'half an ' });
      else {
        send({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'mock', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
        send({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
        send({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'half an ' } });
      }
      return void setTimeout(() => res.destroy(), 30);
    }
    if (api === 'chat') {
      const chunk = (delta: any, finish: string | null = null) => send({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] });
      if (p.call) {
        const args = JSON.stringify(p.call.args);
        chunk({ reasoning_details: [{ type: 'reasoning.encrypted', data: 'opaque', index: 0 }] });
        chunk({ tool_calls: [{ index: 0, id: 'same_id', function: { name: p.call.name, arguments: args.slice(0, 4) } }] });
        chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(4) } }] });
        for (const [i, other] of (p.more ?? []).entries()) chunk({ tool_calls: [{ index: i + 1, id: `same_id_${i}`, function: { name: other.name, arguments: JSON.stringify(other.args) } }] });
      }
      for (const w of words) { chunk({ content: w }); await pause(); }
      chunk({}, p.call ? 'tool_calls' : 'stop');
      send({ id: 'x', choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } });
      res.write('data: [DONE]\n\n');
    } else if (api === 'openai') {
      const output = p.call
        ? [{ type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' }, { type: 'function_call', id: 'fc_1', call_id: id, name: p.call.name, arguments: JSON.stringify(p.call.args), status: 'completed' }]
        : [{ type: 'message', id: 'm', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: p.text, annotations: [] }] }];
      for (const w of words) { send({ type: 'response.output_text.delta', delta: w }); await pause(); }
      send({ type: 'response.completed', response: { id: 'r', status: 'completed', output, usage: { input_tokens: 10, output_tokens: 5 } } });
    } else {
      send({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'mock', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
      let index = 0;
      if (p.call) {
        send({ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
        send({ type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: 'hmm' } });
        send({ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: 'opaque' } });
        send({ type: 'content_block_stop', index: index++ });
        send({ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name: p.call.name, input: {} } });
        send({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(p.call.args) } });
      } else {
        send({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
        for (const w of words) { send({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: w } }); await pause(); }
      }
      send({ type: 'content_block_stop', index });
      send({ type: 'message_delta', delta: { stop_reason: p.call ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
      send({ type: 'message_stop' });
    }
    res.end();
  });
  return new Promise<{ url: string; seen: Seen[]; control: typeof control; close: () => void }>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      resolve({ url: `http://127.0.0.1:${port}`, seen, control, close: () => { server.closeAllConnections(); server.close(); } });
    });
  });
}
