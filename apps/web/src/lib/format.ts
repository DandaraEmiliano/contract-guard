/**
 * Money arrives from the API as decimal strings and is only re-formatted here
 * (string manipulation, no Number conversion), so the UI never introduces
 * floating point rounding.
 */
export function formatMoney(value: string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  const negative = value.startsWith('-');
  const [intPart = '0', decPart = ''] = value.replace('-', '').split('.');
  const grouped = intPart.replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${negative ? '− ' : ''}R$ ${grouped},${(decPart + '00').slice(0, 2)}`;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

export const RULE_LABELS: Record<string, string> = {
  UNREFERENCED_INVOICE: 'Fatura sem boletim',
  BULLETIN_NOT_FOUND: 'Boletim inexistente',
  EXECUTION_OUTSIDE_TERM: 'Execução fora da vigência',
  EXECUTION_DURING_SUSPENSION: 'Execução durante suspensão',
  EXECUTION_AFTER_TERMINATION: 'Execução após encerramento',
  ITEM_PRICE_NOT_FOUND: 'Item sem preço vigente',
  UNIT_PRICE_DIVERGENCE: 'Preço unitário divergente',
  RETROACTIVE_ADJUSTMENT_PENDING: 'Reajuste retroativo pendente',
  SLA_DEFLATOR_NOT_APPLIED: 'Deflator de SLA não aplicado',
  AMOUNT_DIVERGENCE: 'Valor divergente',
  BILLED_QUANTITY_EXCEEDS_MEASURED: 'Quantidade faturada > medida',
  REVERSAL_WITHOUT_MATCHING_INVOICE: 'Estorno sem fatura',
  CEILING_EXCEEDED: 'Teto contratual excedido',
  LEGAL_REVIEW_PENDING: 'Revisão jurídica pendente',
  INVOICED_BEFORE_FIELD_APPROVAL: 'Faturado antes da aprovação',
};

export const STATUS_LABELS: Record<string, string> = {
  OPEN: 'Aberta',
  CONFIRMED: 'Confirmada',
  DISMISSED: 'Descartada',
  IN_FORCE: 'Vigente',
  SUSPENDED: 'Suspenso',
  EXPIRED: 'Expirado',
  TERMINATED: 'Encerrado',
  NOT_STARTED: 'Não iniciado',
  PENDING_REVIEW: 'Aguardando revisão',
  NO_CHANGES: 'Sem eventos',
  APPROVED: 'Aprovada',
  REJECTED: 'Rejeitada',
  FAILED: 'Falhou',
  PROCESSING: 'Processando',
};

export const EVENT_LABELS: Record<string, string> = {
  ORIGINAL: 'Instrumento original',
  FINANCIAL_AMENDMENT: 'Aditivo financeiro',
  TERM_EXTENSION: 'Prorrogação',
  SUSPENSION: 'Suspensão',
  EARLY_TERMINATION: 'Encerramento antecipado',
};

export const DISMISS_REASONS: Record<string, string> = {
  FALSE_POSITIVE: 'Falso positivo',
  SOURCE_DATA_ERROR: 'Erro no dado de origem',
  CONTRACTUALLY_ACCEPTED: 'Aceito contratualmente',
  DUPLICATE: 'Duplicada',
  OTHER: 'Outro',
};

export const label = (map: Record<string, string>, key: string) => map[key] ?? key;
