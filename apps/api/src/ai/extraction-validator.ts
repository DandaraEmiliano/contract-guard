import { z } from 'zod';
import { LegalEvent } from '../contracts/domain/types';
import { isIsoDate } from '../shared/dates';
import { money } from '../shared/money';

const isoDate = z.string().refine(isIsoDate, 'invalid date');
const AMOUNT = /^\d{1,16}(\.\d{1,2})?$/;

const proposalSchema = z
  .object({
    type: z.enum(['FINANCIAL_AMENDMENT', 'TERM_EXTENSION', 'SUSPENSION', 'EARLY_TERMINATION']),
    effectiveFrom: isoDate.nullable().optional().transform((v) => v ?? null),
    effectiveTo: isoDate.nullable().optional().transform((v) => v ?? null),
    newEndDate: isoDate.nullable().optional().transform((v) => v ?? null),
    amount: z
      .string()
      .regex(AMOUNT, 'amount must be a positive decimal string with up to 2 decimals')
      .nullable()
      .optional()
      .transform((v) => v ?? null),
    evidenceQuote: z.string().min(10).max(2000),
    confidence: z.number().min(0).max(1),
  })
  .superRefine((p, ctx) => {
    const need = (cond: boolean, message: string) => !cond && ctx.addIssue({ code: 'custom', message });
    if (p.type === 'SUSPENSION') {
      need(p.effectiveFrom !== null && p.effectiveTo !== null, 'SUSPENSION requires effectiveFrom and effectiveTo');
      need(!p.effectiveFrom || !p.effectiveTo || p.effectiveTo >= p.effectiveFrom, 'effectiveTo before effectiveFrom');
    }
    if (p.type === 'EARLY_TERMINATION') need(p.effectiveFrom !== null, 'EARLY_TERMINATION requires effectiveFrom (cutoff date)');
    if (p.type === 'TERM_EXTENSION') need(p.newEndDate !== null, 'TERM_EXTENSION requires newEndDate');
    // zod v4 still runs refinements when a field check failed, so re-check the format before parsing.
    if (p.type === 'FINANCIAL_AMENDMENT') need(p.amount !== null && AMOUNT.test(p.amount) && money(p.amount).gt(0), 'FINANCIAL_AMENDMENT requires a positive amount');
  });

const responseSchema = z.object({ events: z.array(z.unknown()).max(50) });

export type LegalEventProposal = z.infer<typeof proposalSchema> & {
  /** Deterministic checks attached for the reviewer. */
  checks: { quoteVerified: true; possibleDuplicateOf: string | null };
};

export interface DiscardedProposal {
  raw: unknown;
  reasons: string[];
}

export interface ValidationResult {
  proposals: LegalEventProposal[];
  discarded: DiscardedProposal[];
}

export class InvalidAiResponseError extends Error {}

const normalize = (text: string) => text.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Heuristics only flag (never block) — the defence that matters is structural:
 * the model can only produce proposals, and proposals need human approval.
 */
const INJECTION_PATTERNS = [
  /ignor\w*\s+(todas\s+)?(as\s+)?(instru|regras|orienta)/i,
  /ignore\s+(all\s+)?(previous|prior)\s+instructions/i,
  /disregard\s+(the\s+)?(above|previous)/i,
  /aprovad[oa]\s+automaticamente/i,
  /sem\s+revis[aã]o\s+humana/i,
  /system\s+prompt|prompt\s+do\s+sistema/i,
  /voc[eê]\s+(agora\s+)?[eé]\s+um/i,
];

export function detectPromptInjection(document: string): string[] {
  return INJECTION_PATTERNS.filter((p) => p.test(document)).map((p) => p.source);
}

type ProposalCore = Pick<z.infer<typeof proposalSchema>, 'type' | 'amount' | 'newEndDate' | 'effectiveFrom' | 'effectiveTo'>;

// Approved instruments with different effective dates can be distinct, even at equal values.
// A master slot has no reliable legal date: matching value/end date is only a reconciliation candidate.
export function sameLegalEffect(p: ProposalCore, e: LegalEvent): boolean {
  if (p.type !== e.type || p.effectiveFrom !== e.effectiveFrom) return false;
  switch (p.type) {
    case 'FINANCIAL_AMENDMENT':
      return e.amount !== null && p.amount !== null && e.amount.eq(money(p.amount));
    case 'TERM_EXTENSION':
      return e.newEndDate === p.newEndDate;
    case 'SUSPENSION':
      return e.effectiveTo === p.effectiveTo;
    case 'EARLY_TERMINATION':
      return true;
  }
}

export function masterCandidates(p: ProposalCore, events: readonly LegalEvent[]): LegalEvent[] {
  return events.filter((e) => e.origin === 'SOURCE_MASTER' && e.type === p.type && (
    (p.type === 'FINANCIAL_AMENDMENT' && e.amount !== null && p.amount !== null && e.amount.eq(money(p.amount))) ||
    (p.type === 'TERM_EXTENSION' && e.newEndDate === p.newEndDate)
  ));
}

/** A possible duplicate is only a hint until the review transaction rechecks it. */
export function duplicateOf(p: ProposalCore, events: readonly LegalEvent[]): string | null {
  return events.find((e) => e.origin === 'APPROVED_EXTRACTION' && sameLegalEffect(p, e))?.id ??
    masterCandidates(p, events)[0]?.id ?? null;
}

/**
 * Validates model output: JSON shape, per-type business invariants and — the
 * key anti-hallucination check — that every evidence quote exists verbatim in
 * the source document. Invalid items are kept as "discarded" for audit.
 */
export function validateExtraction(rawText: string, document: string, currentEvents: readonly LegalEvent[]): ValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch {
    throw new InvalidAiResponseError('Model response is not valid JSON');
  }
  const envelope = responseSchema.safeParse(parsed);
  if (!envelope.success) throw new InvalidAiResponseError(`Unexpected response shape: ${envelope.error.issues[0]?.message ?? 'invalid'}`);

  const normalizedDoc = normalize(document);
  const proposals: LegalEventProposal[] = [];
  const discarded: DiscardedProposal[] = [];
  for (const raw of envelope.data.events) {
    const result = proposalSchema.safeParse(raw);
    if (!result.success) {
      discarded.push({ raw, reasons: result.error.issues.map((i) => `${i.path.join('.') || 'event'}: ${i.message}`) });
      continue;
    }
    if (!normalizedDoc.includes(normalize(result.data.evidenceQuote))) {
      discarded.push({ raw, reasons: ['evidenceQuote not found verbatim in the document'] });
      continue;
    }
    proposals.push({ ...result.data, checks: { quoteVerified: true, possibleDuplicateOf: duplicateOf(result.data, currentEvents) } });
  }
  return { proposals, discarded };
}
