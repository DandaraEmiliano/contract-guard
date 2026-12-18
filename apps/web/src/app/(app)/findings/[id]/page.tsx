import Link from 'next/link';
import { NotificationDraftPanel } from '@/components/ai-panels';
import { DecisionForm } from '@/components/forms';
import { Diff, SeverityBadge, StatusBadge } from '@/components/ui';
import { apiFetch, getSessionUser } from '@/lib/api';
import { DISMISS_REASONS, RULE_LABELS, STATUS_LABELS, formatDate, formatDateTime, formatMoney, label } from '@/lib/format';
import type { FindingDetail } from '@/lib/types';

const CALC_LABELS: Record<string, string> = {
  formula: 'Fórmula',
  competence: 'Competência (execução)',
  serviceItemCode: 'Item de serviço',
  billedQuantity: 'Quantidade faturada',
  chargedUnitPrice: 'Preço unitário cobrado',
  contractUnitPrice: 'Preço unitário vigente',
  slaPct: 'SLA atingido (%)',
  slaFactor: 'Fator de SLA',
  slaPolicy: 'Política de SLA',
  slaExplanation: 'Aplicação do SLA',
  undeflatedAmount: 'Valor sem deflator',
  expectedAmount: 'Valor esperado',
  chargedAmount: 'Valor cobrado',
  invoicedQuantity: 'Qtd. faturada',
  reversedQuantity: 'Qtd. estornada',
  netQuantity: 'Qtd. líquida',
  measuredQuantity: 'Qtd. medida',
  initialCeiling: 'Teto inicial',
  finalConsumed: 'Consumo final',
  maxExcess: 'Excesso máximo',
  netBilledAmount: 'Valor líquido faturado',
  expectedAmountForMeasured: 'Valor devido pela medição',
  priceEntry: 'Linha de preço aplicada (LPU)',
  amendments: 'Aditivos financeiros',
  firstCrossing: 'Primeira ultrapassagem do teto',
  bulletinRef: 'Boletim referenciado',
  signedAmount: 'Valor assinado (ledger)',
  issueDate: 'Emissão da NF',
  approvalDate: 'Aprovação em campo',
  pendingExtractions: 'Extrações pendentes',
  rulesetVersion: 'Versão do ruleset',
  categoryPack: 'Regras da categoria',
  note: 'Observação',
};

// JSONB does not preserve key order, so the memory is shown in a fixed, readable order.
const ORDER = Object.keys(CALC_LABELS);
const byOrder = ([a]: [string, unknown], [b]: [string, unknown]) =>
  (ORDER.indexOf(a) === -1 ? 999 : ORDER.indexOf(a)) - (ORDER.indexOf(b) === -1 ? 999 : ORDER.indexOf(b));

const MONEY_KEYS = new Set(['undeflatedAmount', 'expectedAmount', 'signedAmount', 'chargedAmount', 'initialCeiling', 'finalConsumed', 'maxExcess', 'expectedAmountForMeasured', 'netBilledAmount']);

function render(key: string, value: unknown): React.ReactNode {
  if (value === null || value === undefined) return <span className="muted">—</span>;
  if (MONEY_KEYS.has(key) && typeof value === 'string') return <span className="num">{formatMoney(value)}</span>;
  if (typeof value === 'object') return <pre className="json">{JSON.stringify(value, null, 2)}</pre>;
  return String(value);
}

export default async function FindingWorkspace({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [f, user] = await Promise.all([apiFetch<FindingDetail>(`/findings/${id}`), getSessionUser()]);
  const version = f.contractVersion as { resolved?: boolean; number?: number; label?: string; status?: string; endDate?: string; ceiling?: string; competence?: string };
  const canDecide = user.role === 'AUDITOR' && f.status === 'OPEN' && !f.supersededAt;
  const quotes = Object.values(f.evidence)
    .filter((e): e is { quote: string; sourceRef: string; type: string } => typeof e === 'object' && e !== null && 'quote' in e && Boolean((e as { quote: unknown }).quote));

  return (
    <div className="page">
      <nav className="crumbs"><Link href="/findings" className="link">Exceções</Link> / <Link href={`/contracts/${f.contractId}`} className="link">{f.contractCode}</Link></nav>
      <header className="page-header">
        <div>
          <div className="row gap-sm"><SeverityBadge severity={f.severity} /><StatusBadge status={f.status} />{f.supersededAt && <span className="tag tag-warn">versão substituída</span>}</div>
          <h1>{label(RULE_LABELS, f.ruleCode)}</h1>
          <p className="lead">{f.reason}</p>
        </div>
        <div className="amounts">
          <div><span className="muted small">Esperado</span><strong className="num">{formatMoney(f.expectedAmount)}</strong></div>
          <div><span className="muted small">Cobrado</span><strong className="num">{formatMoney(f.chargedAmount)}</strong></div>
          <div><span className="muted small">Diferença</span><strong><Diff value={f.differenceAmount} /></strong></div>
        </div>
      </header>

      <div className="workspace">
        <section className="card">
          <header className="card-header">
            <div><h3>Memória de cálculo</h3><p className="muted small">Motor determinístico · reproduzível · sem IA</p></div>
            <span className="tag tag-ok">determinístico</span>
          </header>
          <dl className="calc">
            {Object.entries(f.calculation).sort(byOrder).map(([k, v]) => (
              <div key={k} className={k === 'expectedAmount' || k === 'expectedAmountForMeasured' ? 'calc-hl' : ''}>
                <dt>{CALC_LABELS[k] ?? k}</dt>
                <dd>{render(k, v)}</dd>
              </div>
            ))}
          </dl>
          <p className="muted small mono">hash do resultado: {f.resultHash.slice(0, 16)}…</p>
        </section>

        <section className="card">
          <header className="card-header"><div><h3>Base contratual</h3><p className="muted small">Versão aplicada e cláusulas literais</p></div></header>
          {version.resolved ? (
            <div className="version-box">
              <strong>Versão {version.number}</strong> — {version.label}
              <div className="muted small">Competência {formatDate(version.competence)} · situação {label(STATUS_LABELS, version.status ?? '')} · vigência até {formatDate(version.endDate)} · teto {formatMoney(version.ceiling)}</div>
            </div>
          ) : <p className="muted">Versão contratual não resolvida (competência desconhecida).</p>}
          {quotes.map((q, i) => (
            <figure key={i} className="clause">
              <blockquote>“{q.quote}”</blockquote>
              <figcaption>Evidência do evento {q.type} · {q.sourceRef}</figcaption>
            </figure>
          ))}
          {f.clauses.map((c, i) => (
            <figure key={i} className="clause">
              <blockquote>“{c.text}”</blockquote>
              <figcaption>{c.fileName} · {c.docType}</figcaption>
            </figure>
          ))}
          {quotes.length === 0 && f.clauses.length === 0 && <p className="muted">Nenhuma cláusula relacionada encontrada nos documentos do contrato.</p>}
          <details>
            <summary>Evidências brutas</summary>
            <pre className="json">{JSON.stringify(f.evidence, null, 2)}</pre>
          </details>
        </section>

        <div className="stack">
          <NotificationDraftPanel findingId={f.id} canUse={user.role === 'AUDITOR'} />
          <section className="card">
            <header className="card-header"><h3>Decisão humana</h3></header>
            {f.decision ? (
              <div className="stack-sm">
                <div><StatusBadge status={f.status} /> por <strong>{f.decision.decidedBy}</strong> em {formatDateTime(f.decision.decidedAt)}</div>
                {f.decision.reasonCode && <div>Motivo: {label(DISMISS_REASONS, f.decision.reasonCode)}</div>}
                {f.decision.comment && <blockquote className="quote">{f.decision.comment}</blockquote>}
              </div>
            ) : canDecide ? <DecisionForm findingId={f.id} /> : (
              <p className="muted">{f.supersededAt ? 'Esta versão foi substituída por um reprocessamento; decida na versão atual.' : 'Somente auditores podem decidir.'}</p>
            )}
          </section>
          {f.history.length > 1 && (
            <section className="card">
              <header className="card-header"><h3>Histórico de reprocessamento</h3></header>
              <ol className="history">
                {f.history.map((h) => (
                  <li key={h.id} className={h.id === f.id ? 'current' : ''}>
                    <Link href={`/findings/${h.id}`} className="link">{formatDateTime(h.createdAt)}</Link> · {label(STATUS_LABELS, h.status)} · <Diff value={h.differenceAmount} />
                    {h.supersededAt && <span className="muted small"> (substituída)</span>}
                  </li>
                ))}
              </ol>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
