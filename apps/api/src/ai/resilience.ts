import { LlmError } from './providers/llm-provider';

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  timeoutMs: number;
  maxDelayMs?: number;
  random?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface RetryOutcome<T> {
  value: T;
  attempts: number;
}

export class RetryExhaustedError extends Error {
  constructor(readonly attempts: number, readonly lastError: Error) {
    super(`AI call failed after ${attempts} attempt(s): ${lastError.message}`);
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Exponential backoff with full jitter: delay ~ U(0, min(max, base * 2^(attempt-1))). */
export function backoffDelay(attempt: number, policy: RetryPolicy): number {
  const cap = Math.min(policy.maxDelayMs ?? 10_000, policy.baseDelayMs * 2 ** (attempt - 1));
  return Math.floor((policy.random ?? Math.random)() * cap);
}

/**
 * Runs `fn` with a per-attempt timeout (AbortSignal) and retries only errors
 * marked retryable. Non-retryable errors (e.g. request rejected) fail fast.
 */
export async function withRetry<T>(fn: (signal: AbortSignal, attempt: number) => Promise<T>, policy: RetryPolicy): Promise<RetryOutcome<T>> {
  const sleep = policy.sleep ?? defaultSleep;
  let lastError: Error = new Error('not attempted');
  for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new LlmError(`Timed out after ${policy.timeoutMs} ms`, true, 'TIMEOUT'));
      }, policy.timeoutMs);
    });
    try {
      const value = await Promise.race([fn(controller.signal, attempt), timeout]);
      return { value, attempts: attempt };
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      const retryable = error instanceof LlmError ? error.retryable : false;
      if (!retryable || attempt === policy.maxAttempts) throw new RetryExhaustedError(attempt, lastError);
      await sleep(backoffDelay(attempt, policy));
    } finally {
      clearTimeout(timer);
    }
  }
  throw new RetryExhaustedError(policy.maxAttempts, lastError);
}
