import { Worker } from 'node:worker_threads';
import { config } from './config.ts';

export const isPdf = (content: Uint8Array) => Buffer.from(content.subarray(0, 1024)).includes('%PDF-');

/** Reads the text in a worker of its own, which ends when it takes too long or the user presses stop. */
export function pdfText(content: Uint8Array, signal?: AbortSignal) {
  signal?.throwIfAborted();
  return new Promise<string>((resolve, reject) => {
    const worker = new Worker(new URL('./pdf-worker.ts', import.meta.url), { workerData: content, resourceLimits: { maxOldGenerationSizeMb: 512 } });
    const end = (settle: () => void) => { clearTimeout(timer); signal?.removeEventListener('abort', stop); void worker.terminate(); settle(); };
    const stop = () => end(() => reject(signal!.reason));
    const timer = setTimeout(() => end(() => reject(new Error('This PDF takes too long to read. Use run_code to take out the part you need.'))), config.pdfMs);
    signal?.addEventListener('abort', stop);
    worker.once('message', ({ text, error }: { text?: string; error?: string }) => end(() => (error === undefined ? resolve(text!) : reject(new Error(error)))));
    worker.once('error', (e) => end(() => reject(new Error(`This PDF cannot be read: ${e.message}`))));
  });
}

const PART = 28_000;
/** One part of a long text, with a line that says how to get the others. */
export function partOf(text: string, part = 1) {
  const parts = Math.max(1, Math.ceil(text.length / PART));
  if (part > parts) throw new Error(`There are only ${parts} parts.`);
  return parts === 1 ? text : `[Part ${part} of ${parts}]\n${text.slice((part - 1) * PART, part * PART)}${part < parts ? `\n[Ask for part ${part + 1} to read on]` : ''}`;
}
