import Link from 'next/link';
import { RULE_LABELS, STATUS_LABELS, formatDate, formatMoney, label } from '@/lib/format';
import type { FindingSummary, Severity } from '@/lib/types';

export function SeverityBadge({ severity }: { severity: Severity }) {
  const text = { CRITICAL: 'Crítica', WARNING: 'Atenção', INFO: 'Info' }[severity];
  return <span className={`badge sev-${severity.toLowerCase()}`}>{text}</span>;
}

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge status-${status.toLowerCase()}`}>{label(STATUS_LABELS, status)}</span>;
}

export function Kpi({ title, value, hint, tone }: { title: string; value: string; hint?: string; tone?: 'danger' | 'warning' | 'ok' }) {
  return (
    <div className={`kpi ${tone ? `kpi-${tone}` : ''}`}>
      <span className="kpi-title">{title}</span>
      <strong className="kpi-value">{value}</strong>
      {hint && <span className="kpi-hint">{hint}</span>}
    </div>
  );
}

export function Diff({ value }: { value: string | null }) {
  if (!value) return <span className="muted">—</span>;
  const cls = value.startsWith('-') ? 'neg' : value === '0.00' ? '' : 'pos';
  return <span className={`num ${cls}`}>{formatMoney(value)}</span>;
}

export function FindingsTable({ items, showContract = true }: { items: FindingSummary[]; showContract?: boolean }) {
  if (items.length === 0) return <div className="empty">Nenhuma exceção para os filtros selecionados.</div>;
  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>Severidade</th>
            <th>Regra</th>
            {showContract && <th>Contrato</th>}
            <th>Referência</th>
            <th>Competência</th>
            <th className="right">Esperado</th>
            <th className="right">Cobrado</th>
            <th className="right">Diferença</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {items.map((f) => (
            <tr key={f.id}>
              <td><SeverityBadge severity={f.severity} /></td>
              <td><Link href={`/findings/${f.id}`} className="link strong">{label(RULE_LABELS, f.ruleCode)}</Link></td>
              {showContract && <td><Link href={`/contracts/${f.contractId}`} className="link">{f.contractCode}</Link></td>}
              <td className="mono small">{f.subjectRef}</td>
              <td>{formatDate(f.competenceDate)}</td>
              <td className="right num">{formatMoney(f.expectedAmount)}</td>
              <td className="right num">{formatMoney(f.chargedAmount)}</td>
              <td className="right"><Diff value={f.differenceAmount} /></td>
              <td><StatusBadge status={f.status} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
