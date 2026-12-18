import Decimal from 'decimal.js';
import { LocalDate } from '../../shared/dates';

export type LegalEventType = 'FINANCIAL_AMENDMENT' | 'TERM_EXTENSION' | 'SUSPENSION' | 'EARLY_TERMINATION';
export type LegalEventOrigin = 'SOURCE_MASTER' | 'APPROVED_EXTRACTION';

export interface ContractFacts {
  id: string;
  sourceCode: string;
  categoryCode: string;
  regionalCode: string;
  startDate: LocalDate;
  originalEndDate: LocalDate;
  initialCeiling: Decimal;
}

export interface LegalEvent {
  id: string;
  type: LegalEventType;
  effectiveFrom: LocalDate;
  effectiveTo: LocalDate | null;
  newEndDate: LocalDate | null;
  amount: Decimal | null;
  origin: LegalEventOrigin;
  sourceRef: string;
  evidenceQuote: string | null;
  recordedAt: string;
}

export interface PriceEntry {
  id: string;
  sourceSeq: number;
  serviceItemCode: string;
  unitPrice: Decimal;
  validFrom: LocalDate;
  validTo: LocalDate | null;
  amendmentNumber: number | null;
}

export interface Measurement {
  id: string;
  bulletinId: string;
  serviceItemCode: string;
  executionDate: LocalDate;
  approvalDate: LocalDate | null;
  quantity: Decimal;
  slaPct: Decimal | null;
}

export type MovementType = 'INVOICE' | 'REVERSAL';

export interface InvoiceMovement {
  id: string;
  miroDocument: string;
  occurrence: number;
  lineFingerprint: string;
  movementType: MovementType;
  bulletinRef: string | null;
  issueDate: LocalDate;
  quantity: Decimal;
  chargedUnitPrice: Decimal;
  sourceTotalAmount: Decimal;
  signedAmount: Decimal;
}
