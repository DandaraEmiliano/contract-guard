export type Role = 'AUDITOR' | 'LEGAL_REVIEWER' | 'VIEWER';
export type Severity = 'INFO' | 'WARNING' | 'CRITICAL';
export type FindingStatus = 'OPEN' | 'CONFIRMED' | 'DISMISSED';

export interface SessionUser {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  regionalCode: string;
}

export interface Dashboard {
  regionalCode: string;
  contracts: number;
  consumed: string;
  findings: { open: number; critical: number; confirmed: number; dismissed: number };
  exposure: { overbilled: string; underbilled: string };
  byRule: { ruleCode: string; count: number; exposure: string }[];
  pendingLegalReviews: number;
}

export interface FindingSummary {
  id: string;
  contractId: string;
  contractCode: string;
  categoryCode: string;
  ruleCode: string;
  severity: Severity;
  status: FindingStatus;
  subjectType: string;
  subjectRef: string;
  competenceDate: string | null;
  expectedAmount: string | null;
  chargedAmount: string | null;
  differenceAmount: string | null;
  reason: string;
  createdAt: string;
}

export interface FindingPage {
  total: number;
  page: number;
  pageSize: number;
  items: FindingSummary[];
}

export interface FindingDetail extends FindingSummary {
  calculation: Record<string, unknown>;
  evidence: Record<string, unknown>;
  contractVersion: Record<string, unknown>;
  resultHash: string;
  supersededAt: string | null;
  decision: { decision: 'CONFIRM' | 'DISMISS'; reasonCode: string | null; comment: string | null; decidedAt: string; decidedBy: string } | null;
  history: { id: string; status: string; createdAt: string; supersededAt: string | null; differenceAmount: string | null }[];
  clauses: { documentId: string; fileName: string; docType: string; sourceRef: string; text: string }[];
}

export interface ContractSummary {
  id: string;
  sourceCode: string;
  categoryCode: string;
  regionalCode: string;
  startDate: string;
  originalEndDate: string;
  initialCeiling: string;
  consumed: string;
  openFindings: number;
  criticalFindings: number;
}

export interface ContractState {
  competence: string;
  status: 'NOT_STARTED' | 'IN_FORCE' | 'SUSPENDED' | 'EXPIRED' | 'TERMINATED';
  startDate: string;
  endDate: string;
  terminationCutoff: string | null;
  ceiling: string;
  version: { number: number; label: string; appliedEventIds: string[] };
}

export interface ContractDetail {
  id: string;
  sourceCode: string;
  categoryCode: string;
  regionalCode: string;
  startDate: string;
  originalEndDate: string;
  initialCeiling: string;
  sourceReportedBalance: string | null;
  consumed: string;
  ledgerEntries: number;
  available: string;
  currentState: ContractState;
}

export interface TimelineEntry {
  id: string;
  kind: string;
  version: number | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  description: string;
  appliedAtCompetence: boolean;
  superseded: boolean;
  reconciled?: boolean;
  reconcilesMasterSlot?: string | null;
  origin: string;
  evidenceQuote: string | null;
  sourceRef: string;
}

export interface Timeline {
  competence: string;
  activeVersion: { number: number; label: string };
  state: ContractState;
  entries: TimelineEntry[];
}

export interface Extraction {
  id: string;
  status: string;
  file_name: string;
  doc_type: string;
  source_ref: string;
  injection_suspected: boolean;
  prompt_version: string;
  provider: string;
  model: string;
  attempts: number;
  input_tokens: number | null;
  output_tokens: number | null;
  error_message: string | null;
  created_at: string;
  proposals: {
    type: string;
    effectiveFrom: string | null;
    effectiveTo: string | null;
    newEndDate: string | null;
    amount: string | null;
    evidenceQuote: string;
    confidence: number;
    checks: { quoteVerified: boolean; possibleDuplicateOf: string | null; alreadyApproved?: boolean; masterCandidates?: { id: string; sourceRef: string }[] };
  }[];
  discarded_proposals: { reasons: string[] }[];
  review: { decision: 'APPROVE' | 'REJECT'; approvedIndexes: number[]; comment: string | null; reviewedBy: string; reviewedAt: string } | null;
}
