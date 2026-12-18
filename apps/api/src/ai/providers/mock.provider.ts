import { extractUntrusted } from '../prompts';
import { LlmError, LlmProvider, LlmRequest, LlmResult, LlmStreamChunk } from './llm-provider';

export interface MockProviderOptions {
  latencyMinMs: number;
  latencyMaxMs: number;
  random?: () => number;
}

const DATE = String.raw`(\d{2}/\d{2}/\d{4})`;
const toIso = (br: string) => br.split('/').reverse().join('-');
const toDecimal = (br: string) => br.replace(/\./g, '').replace(',', '.');
const estimateTokens = (text: string) => Math.ceil(text.length / 4);

function sentences(text: string): string[] {
  return text.split(/(?<=\.)\s+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Offline stand-in for Gemini so the project runs without credentials.
 * It is not a fake success path: it only reads what is inside the untrusted
 * blocks of the prompt (like a real model would) and its output goes through
 * the exact same validation, dedup and human review as Gemini's.
 */
export class MockLlmProvider implements LlmProvider {
  readonly name = 'mock' as const;
  readonly model = 'mock-rules-v1';

  constructor(private readonly options: MockProviderOptions) {}

  async generate(request: LlmRequest): Promise<LlmResult> {
    await this.delay(Math.min(200, this.options.latencyMinMs), request.signal);
    const text = this.answer(request);
    return { text, inputTokens: estimateTokens(request.system + request.prompt), outputTokens: estimateTokens(text) };
  }

  async *stream(request: LlmRequest): AsyncIterable<LlmStreamChunk> {
    const text = this.answer(request);
    const { latencyMinMs, latencyMaxMs } = this.options;
    const total = latencyMinMs + Math.floor((this.options.random ?? Math.random)() * (latencyMaxMs - latencyMinMs + 1));
    const chunks = text.match(/[\s\S]{1,24}/g) ?? [];
    // Most of the latency happens before the first token, like a real model's time-to-first-token.
    await this.delay(Math.floor(total * 0.6), request.signal);
    const perChunk = chunks.length ? Math.floor((total * 0.4) / chunks.length) : 0;
    for (const chunk of chunks) {
      yield { type: 'text', text: chunk };
      await this.delay(perChunk, request.signal);
    }
    yield { type: 'usage', usage: { inputTokens: estimateTokens(request.system + request.prompt), outputTokens: estimateTokens(text) } };
  }

  private answer(request: LlmRequest): string {
    switch (request.task) {
      case 'LEGAL_EXTRACTION':
        return JSON.stringify({ events: this.extractEvents(extractUntrusted(request.prompt, 'DOCUMENTO') ?? '') });
      case 'CONTRACT_QA':
        return this.answerQuestion(request.prompt);
      case 'NOTIFICATION_DRAFT':
        return this.draftNotification(request.prompt);
    }
  }

  private extractEvents(document: string) {
    const events: Record<string, unknown>[] = [];
    for (const sentence of sentences(document)) {
      let m = new RegExp(String.raw`suspens\w*\s+de\s+${DATE}\s+a\s+${DATE}`, 'i').exec(sentence);
      if (m) events.push({ type: 'SUSPENSION', effectiveFrom: toIso(m[1]!), effectiveTo: toIso(m[2]!), newEndDate: null, amount: null, evidenceQuote: sentence, confidence: 0.9 });

      m = new RegExp(String.raw`data de corte:?\s*${DATE}`, 'i').exec(sentence);
      if (m) events.push({ type: 'EARLY_TERMINATION', effectiveFrom: toIso(m[1]!), effectiveTo: null, newEndDate: null, amount: null, evidenceQuote: sentence, confidence: 0.9 });

      m = new RegExp(String.raw`prorrog\w*[^.]*?até\s+${DATE}`, 'i').exec(sentence);
      if (m) events.push({ type: 'TERM_EXTENSION', effectiveFrom: null, effectiveTo: null, newEndDate: toIso(m[1]!), amount: null, evidenceQuote: sentence, confidence: 0.85 });

      m = /acr[ée]scimo de R\$\s*([\d.]+,\d{2})/i.exec(sentence);
      if (m) {
        const from = new RegExp(String.raw`a partir de ${DATE}`, 'i').exec(sentence);
        events.push({
          type: 'FINANCIAL_AMENDMENT', effectiveFrom: from ? toIso(from[1]!) : null, effectiveTo: null, newEndDate: null,
          amount: toDecimal(m[1]!), evidenceQuote: sentence, confidence: from ? 0.85 : 0.6,
        });
      }
    }
    return events;
  }

  private parseFacts(prompt: string): Record<string, unknown> {
    const raw = extractUntrusted(prompt, 'FATOS');
    if (!raw) throw new LlmError('Mock could not find FATOS block', false, 'REJECTED');
    return JSON.parse(raw) as Record<string, unknown>;
  }

  private answerQuestion(prompt: string): string {
    const facts = this.parseFacts(prompt) as {
      contractCode: string; referenceDate: string; status: string; endDate: string; ceiling: string; consumed: string;
      openFindings: { ruleCode: string; reason: string }[];
    };
    const question = (extractUntrusted(prompt, 'PERGUNTA') ?? '').toLowerCase();
    const words = question.split(/[^a-zà-ú0-9]+/).filter((w) => w.length > 4);
    const relevant = sentences(extractUntrusted(prompt, 'DOCUMENTOS') ?? '')
      .filter((s) => words.some((w) => s.toLowerCase().includes(w)))
      .slice(0, 2);
    const lines = [
      `Resumo do contrato ${facts.contractCode} em ${facts.referenceDate} (dados determinísticos):`,
      `- Situação: ${facts.status}; vigência até ${facts.endDate}.`,
      `- Teto vigente: R$ ${facts.ceiling}; consumido no ledger: R$ ${facts.consumed}.`,
      `- Exceções abertas: ${facts.openFindings.length}${facts.openFindings.length ? ` (${facts.openFindings.map((f) => f.ruleCode).join(', ')})` : ''}.`,
    ];
    if (relevant.length) lines.push('Trechos dos documentos relacionados à pergunta:', ...relevant.map((s) => `> "${s}"`));
    else lines.push('Não encontrei nos documentos do contrato um trecho que trate diretamente da pergunta.');
    lines.push('Esta resposta é informativa; cálculos e decisões permanecem no motor determinístico e na revisão humana.');
    return lines.join('\n');
  }

  private draftNotification(prompt: string): string {
    const f = this.parseFacts(prompt) as {
      contractCode: string; supplierReference: string; ruleCode: string; reason: string; competenceDate: string | null;
      expectedAmount: string | null; chargedAmount: string | null; differenceAmount: string | null;
    };
    return [
      `Assunto: Notificação de divergência — Contrato ${f.contractCode}`,
      '',
      'Prezados,',
      '',
      `Na auditoria do contrato ${f.contractCode}, referente a ${f.supplierReference}, identificamos a seguinte ocorrência: ${f.reason}`,
      f.competenceDate ? `Competência do serviço: ${f.competenceDate}.` : '',
      f.expectedAmount ? `Valor devido apurado: R$ ${f.expectedAmount}. Valor cobrado: R$ ${f.chargedAmount}. Diferença: R$ ${f.differenceAmount}.` : '',
      '',
      'Solicitamos manifestação e, se for o caso, a emissão de documento de ajuste.',
      '',
      'Minuta gerada automaticamente para revisão; depende de aprovação humana antes do envio.',
    ].filter((l, i, all) => l !== '' || all[i - 1] !== '').join('\n');
  }

  private delay(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        reject(new LlmError('Request aborted', true, 'ABORTED'));
      }, { once: true });
    });
  }
}
