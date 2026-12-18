import Link from 'next/link';
import { FindingsTable, Kpi } from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { RULE_LABELS, formatMoney, label } from '@/lib/format';
import type { Dashboard, FindingPage } from '@/lib/types';

export default async function DashboardPage() {
  const [d, top] = await Promise.all([
    apiFetch<Dashboard>('/dashboard'),
    apiFetch<FindingPage>('/findings?status=OPEN&pageSize=8'),
  ]);
  const maxCount = Math.max(1, ...d.byRule.map((r) => r.count));
  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Visão geral da auditoria</h1>
          <p className="muted">Regional {d.regionalCode} · valores calculados pelo motor determinístico</p>
        </div>
      </header>

      <div className="kpis">
        <Kpi title="Contratos" value={String(d.contracts)} />
        <Kpi title="Consumo no ledger" value={formatMoney(d.consumed)} />
        <Kpi title="Exceções abertas" value={String(d.findings.open)} hint={`${d.findings.critical} críticas`} tone={d.findings.critical ? 'danger' : 'ok'} />
        <Kpi title="Cobrança a maior" value={formatMoney(d.exposure.overbilled)} hint="abertas + confirmadas" tone="danger" />
        <Kpi title="Cobrança a menor" value={formatMoney(d.exposure.underbilled)} hint="valores a complementar" tone="warning" />
        <Kpi title="Revisões jurídicas" value={String(d.pendingLegalReviews)} hint="propostas da IA aguardando" tone={d.pendingLegalReviews ? 'warning' : 'ok'} />
      </div>

      <div className="grid-2">
        <section className="card">
          <header className="card-header"><h3>Exceções abertas por regra</h3></header>
          {d.byRule.length === 0 ? <div className="empty">Sem exceções abertas.</div> : (
            <ul className="bars">
              {d.byRule.map((r) => (
                <li key={r.ruleCode}>
                  <Link href={`/findings?ruleCode=${r.ruleCode}&status=OPEN`} className="bar-label link">{label(RULE_LABELS, r.ruleCode)}</Link>
                  <div className="bar"><span style={{ width: `${(r.count / maxCount) * 100}%` }} /></div>
                  <span className="bar-value">{r.count}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="card">
          <header className="card-header"><h3>Decisões humanas</h3></header>
          <div className="kpis kpis-compact">
            <Kpi title="Confirmadas" value={String(d.findings.confirmed)} />
            <Kpi title="Descartadas" value={String(d.findings.dismissed)} hint="com motivo estruturado" />
          </div>
          <p className="muted small">A IA não confirma nem descarta exceções: toda decisão é registrada com autor, motivo e horário.</p>
        </section>
      </div>

      <section className="card">
        <header className="card-header">
          <h3>Maiores exceções abertas</h3>
          <Link href="/findings?status=OPEN" className="link">Ver todas →</Link>
        </header>
        <FindingsTable items={top.items} />
      </section>
    </div>
  );
}
