/** Provider-neutral conversation format. Every provider adapter translates to and from this. */

export type FileRef = {
  path: string; name: string; mime: string; size: number;
  /** Only on the way to a model: why it gets the name of this file and not its content. */
  omitted?: string;
};

export type ToolCall = {
  id: string;
  name: string;
  args: Record<string, unknown>;
  /** The model produced arguments that are not a JSON object. The call is never run. */
  invalid?: boolean;
};

export type UserMessage = { role: 'user'; text: string; files?: FileRef[]; sentAt?: string; source?: Exclude<RunSource, 'user'>; spoken?: boolean;
  /** Who uses the device this came from, when that was filled in. */
  from?: string;
  /** The language and regional form in which that device shows the app, such as "en-GB". */
  locale?: string;
  /** Passed on by the live voice, in its words. Not something the user typed or said literally. */
  relayed?: boolean;
};
export type AssistantMessage = {
  role: 'assistant';
  text: string;
  thinking?: string;
  toolCalls: ToolCall[];
  /**
   * The provider's own version of this turn, such as signed reasoning blocks. It is only sent back
   * during the run that produced it, so conversations can move freely between providers.
   */
  raw?: unknown;
  model?: string;
};
export type ToolMessage = { role: 'tool'; callId: string; name: string; result: string; isError?: boolean; /** Files that this made or changed. */ files?: { path: string; size: number }[];
  /** Set when the user decided about this: what they were asked, and what they said. */
  decision?: { approved: boolean; question: string } };
export type Message = UserMessage | AssistantMessage | ToolMessage;

export type ToolSpec = { name: string; description: string; parameters: Record<string, unknown> };

export type TurnRequest = {
  model: string;
  system: string;
  tools: ToolSpec[];
  messages: Message[];
  signal: AbortSignal;
  maxOutput?: number;
  /** Called for everything that comes in, so a connection that went silent can be told from a slow answer. */
  onActivity: () => void;
  onText: (delta: string) => void;
  onThinking: (delta: string) => void;
};

export type Turn = {
  text: string;
  thinking: string;
  toolCalls: ToolCall[];
  raw: unknown;
  stop: 'done' | 'tools' | 'length' | 'refusal';
  usage: Usage;
};

export type Usage = {
  /** All text that was read, also what came from the cache of the provider or was put in it. */
  input: number; output: number; cached?: number; written?: number;
  /** In dollars, when the provider says so. */ cost?: number;
};

/** What a provider tells about a model. Anything it leaves out is unknown. */
export type ModelLimits = { context?: number; maxOutput?: number; images?: boolean };
export type ModelInfo = { id: string; name: string; provider: string; /** Set on the few models that suit most people. */ tier?: 'fast' | 'balanced' | 'smart' } & ModelLimits;

export interface Provider {
  id: string;
  label: string;
  listModels(): Promise<({ id: string; name: string } & ModelLimits)[]>;
  run(req: TurnRequest): Promise<Turn>;
}

/**
 * Who started a run. A check-in is started by the assistant itself and can only look, not act.
 * A helper works on a part of another conversation and cannot do anything that needs approval.
 */
export type RunSource = 'user' | 'task' | 'checkin' | 'helper';
export type RunStatus = 'running' | 'waiting' | 'done' | 'error' | 'stopped';
export type Policy = 'allow' | 'ask' | 'deny';
