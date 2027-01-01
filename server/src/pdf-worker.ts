import { parentPort, workerData } from 'node:worker_threads';
import { extractText, getDocumentProxy } from 'unpdf';

const MAX_PAGES = 1000;
/** Runs beside the server, because reading a PDF can take long and the server could do nothing else in the meantime. */
async function read(content: Uint8Array) {
  const pdf = await getDocumentProxy(content).catch((e) => { throw new Error(`This PDF cannot be read: ${(e as Error).message}`); });
  if (pdf.numPages > MAX_PAGES) throw new Error(`This PDF has ${pdf.numPages} pages, which is too many to read here. Use run_code to take out the part you need.`);
  const { text } = await extractText(pdf, { mergePages: false });
  if (!text.some((t) => t.trim())) throw new Error('This PDF has no text in it. It is probably a scan.');
  return text.map((t, i) => `[Page ${i + 1}]\n${t}`).join('\n\n');
}
read(new Uint8Array(workerData as Uint8Array)).then((text) => parentPort!.postMessage({ text }), (e) => parentPort!.postMessage({ error: (e as Error).message }));
