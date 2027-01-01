import path from 'node:path';
import { config } from './config.ts';
import { space } from './space.ts';
import { readWorkspaceFile } from './workspace.ts';

/** A program only gets at files in the place that the sandbox shares with this server. */
export const canRun = () => !!config.sandboxUrl && !!config.spacesDir && path.dirname(space().workspace) === config.spacesDir;
if (config.sandboxUrl && !config.spacesDir) console.error('Programs cannot run: set SPACES_DIR to the folder that the sandbox sees as /spaces.');

async function ask(body: Record<string, string>, signal: AbortSignal) {
  const response = await fetch(new URL('/run', config.sandboxUrl), { method: 'POST', body: JSON.stringify({ ...body, folder: path.basename(space().workspace) }), signal });
  if (!response.ok) throw new Error(`The sandbox answered with status ${response.status}.`);
  return await response.json() as { exitCode: number; output: string };
}

/** Runs a program in the container that has no internet, no secrets and only the workspace. */
export const runInSandbox = (language: string, code: string, signal: AbortSignal) => ask({ language, code }, signal);

export const hasPreview = (path: string) => /\.(xlsx|xlsm|docx|pptx)$/i.test(path);
/** The sandbox could not be reached or has too much to do. That says nothing about the file. */
export class Busy extends Error {}
export type Preview = { text?: string; sheets?: { name: string; more: boolean; rows: { text: string; bold?: boolean }[][] }[] };
/** What is in an Office file, for the app to show. It is read in the sandbox, because such files can come from anyone. */
export async function preview(file: string): Promise<Preview> {
  const { exitCode, output } = await ask({ preview: path.basename(file), content: readWorkspaceFile(file).toString('base64') }, AbortSignal.timeout(60_000)).catch(() => ({ exitCode: -9, output: 'No answer.' }));
  if (exitCode === -9) throw new Busy(output);
  if (exitCode) throw new Error(output);
  return JSON.parse(output) as Preview;
}
