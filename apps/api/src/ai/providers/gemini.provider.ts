import { ApiError, GoogleGenAI } from '@google/genai';
import { AppEnv } from '../../config/env';
import { LlmError, LlmProvider, LlmRequest, LlmResult, LlmStreamChunk } from './llm-provider';

function mapError(error: unknown, signal?: AbortSignal): LlmError {
  if (error instanceof LlmError) return error;
  if (signal?.aborted) return new LlmError('Request aborted', true, 'TIMEOUT');
  if (error instanceof ApiError) {
    if (error.status === 429) return new LlmError(`Gemini rate limited: ${error.message}`, true, 'RATE_LIMITED');
    if (error.status >= 500) return new LlmError(`Gemini unavailable (${error.status}): ${error.message}`, true, 'UNAVAILABLE');
    return new LlmError(`Gemini rejected request (${error.status}): ${error.message}`, false, 'REJECTED');
  }
  return new LlmError(`Gemini call failed: ${(error as Error)?.message ?? String(error)}`, true, 'UNAVAILABLE');
}

/**
 * Vertex AI (service account / ADC, recommended on GCP) or Gemini API key.
 * temperature 0 for extraction to reduce variance; output is still validated.
 */
export class GeminiProvider implements LlmProvider {
  readonly name = 'gemini' as const;
  readonly model: string;
  private readonly client: GoogleGenAI;

  constructor(env: AppEnv) {
    this.model = env.GEMINI_MODEL;
    this.client = env.GOOGLE_CLOUD_PROJECT
      ? new GoogleGenAI({ vertexai: true, project: env.GOOGLE_CLOUD_PROJECT, location: env.GOOGLE_CLOUD_LOCATION })
      : new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });
  }

  private config(request: LlmRequest) {
    return {
      systemInstruction: request.system,
      maxOutputTokens: request.maxOutputTokens,
      temperature: request.json ? 0 : 0.3,
      abortSignal: request.signal,
      ...(request.json ? { responseMimeType: 'application/json' } : {}),
    };
  }

  async generate(request: LlmRequest): Promise<LlmResult> {
    try {
      const response = await this.client.models.generateContent({
        model: this.model,
        contents: request.prompt,
        config: this.config(request),
      });
      const text = response.text;
      if (!text) throw new LlmError('Gemini returned an empty response', true, 'INVALID_RESPONSE');
      return {
        text,
        inputTokens: response.usageMetadata?.promptTokenCount ?? null,
        outputTokens: response.usageMetadata?.candidatesTokenCount ?? null,
      };
    } catch (error) {
      throw mapError(error, request.signal);
    }
  }

  async *stream(request: LlmRequest): AsyncIterable<LlmStreamChunk> {
    let stream: AsyncGenerator<{ text?: string; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number } }>;
    try {
      stream = await this.client.models.generateContentStream({ model: this.model, contents: request.prompt, config: this.config(request) });
    } catch (error) {
      throw mapError(error, request.signal);
    }
    let usage: LlmStreamChunk | null = null;
    try {
      for await (const chunk of stream) {
        if (chunk.text) yield { type: 'text', text: chunk.text };
        if (chunk.usageMetadata) {
          usage = { type: 'usage', usage: { inputTokens: chunk.usageMetadata.promptTokenCount ?? null, outputTokens: chunk.usageMetadata.candidatesTokenCount ?? null } };
        }
      }
    } catch (error) {
      throw mapError(error, request.signal);
    }
    if (usage) yield usage;
  }
}
