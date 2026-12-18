export type LlmTask = 'LEGAL_EXTRACTION' | 'CONTRACT_QA' | 'NOTIFICATION_DRAFT';

export interface LlmRequest {
  task: LlmTask;
  system: string;
  prompt: string;
  maxOutputTokens: number;
  /** Ask for a JSON-only answer (structured extraction). */
  json: boolean;
  signal?: AbortSignal;
}

export interface LlmUsage {
  inputTokens: number | null;
  outputTokens: number | null;
}

export interface LlmResult extends LlmUsage {
  text: string;
}

export type LlmStreamChunk = { type: 'text'; text: string } | { type: 'usage'; usage: LlmUsage };

/**
 * Port for language models. The financial domain never depends on it; only
 * the AI module does, and only to produce proposals and drafts.
 */
export interface LlmProvider {
  readonly name: 'mock' | 'gemini';
  readonly model: string;
  generate(request: LlmRequest): Promise<LlmResult>;
  stream(request: LlmRequest): AsyncIterable<LlmStreamChunk>;
}

export const LLM_PROVIDER = Symbol('LLM_PROVIDER');

export class LlmError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly code: 'TIMEOUT' | 'UNAVAILABLE' | 'RATE_LIMITED' | 'INVALID_RESPONSE' | 'REJECTED' | 'ABORTED',
  ) {
    super(message);
  }
}
