import { money, moneyOrNull } from '../shared/money';
import { ContractFacts, InvoiceMovement, LegalEvent, LegalEventOrigin, LegalEventType, Measurement, MovementType, PriceEntry } from './domain/types';

export interface ContractRow {
  id: string;
  source_code: string;
  category_code: string;
  regional_code: string;
  start_date: string;
  original_end_date: string;
  initial_ceiling: string;
  source_reported_balance: string | null;
}

export interface LegalEventRow {
  id: string;
  event_type: LegalEventType;
  effective_from: string;
  effective_to: string | null;
  new_end_date: string | null;
  amount: string | null;
  origin: LegalEventOrigin;
  source_ref: string;
  evidence_quote: string | null;
  recorded_at: Date;
  superseded_at: Date | null;
  slot: string;
  extraction_id: string | null;
  reconciles_master_slot: string | null;
}

export interface PriceRow {
  id: string;
  source_seq: string;
  service_item_code: string;
  unit_price: string;
  valid_from: string;
  valid_to: string | null;
  amendment_number: number | null;
}

export interface MeasurementRow {
  id: string;
  source_bulletin_id: string;
  service_item_code: string;
  execution_date: string;
  approval_date: string | null;
  quantity: string;
  sla_pct: string | null;
}

export interface MovementRow {
  id: string;
  miro_document: string;
  occurrence: number;
  line_fingerprint: string;
  movement_type: MovementType;
  bulletin_ref: string | null;
  issue_date: string;
  quantity: string;
  charged_unit_price: string;
  source_total_amount: string;
  signed_amount: string;
}

export const toContract = (r: ContractRow): ContractFacts => ({
  id: r.id,
  sourceCode: r.source_code,
  categoryCode: r.category_code,
  regionalCode: r.regional_code,
  startDate: r.start_date,
  originalEndDate: r.original_end_date,
  initialCeiling: money(r.initial_ceiling),
});

export const toLegalEvent = (r: LegalEventRow): LegalEvent => ({
  id: r.id,
  type: r.event_type,
  effectiveFrom: r.effective_from,
  effectiveTo: r.effective_to,
  newEndDate: r.new_end_date,
  amount: moneyOrNull(r.amount),
  origin: r.origin,
  sourceRef: r.source_ref,
  evidenceQuote: r.evidence_quote,
  recordedAt: r.recorded_at.toISOString(),
});

export const toPriceEntry = (r: PriceRow): PriceEntry => ({
  id: r.id,
  sourceSeq: Number(r.source_seq),
  serviceItemCode: r.service_item_code,
  unitPrice: money(r.unit_price),
  validFrom: r.valid_from,
  validTo: r.valid_to,
  amendmentNumber: r.amendment_number,
});

export const toMeasurement = (r: MeasurementRow): Measurement => ({
  id: r.id,
  bulletinId: r.source_bulletin_id,
  serviceItemCode: r.service_item_code,
  executionDate: r.execution_date,
  approvalDate: r.approval_date,
  quantity: money(r.quantity),
  slaPct: moneyOrNull(r.sla_pct),
});

export const toMovement = (r: MovementRow): InvoiceMovement => ({
  id: r.id,
  miroDocument: r.miro_document,
  occurrence: r.occurrence,
  lineFingerprint: r.line_fingerprint,
  movementType: r.movement_type,
  bulletinRef: r.bulletin_ref,
  issueDate: r.issue_date,
  quantity: money(r.quantity),
  chargedUnitPrice: money(r.charged_unit_price),
  sourceTotalAmount: money(r.source_total_amount),
  signedAmount: money(r.signed_amount),
});
