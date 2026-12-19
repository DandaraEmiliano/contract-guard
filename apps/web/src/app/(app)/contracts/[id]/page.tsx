import { Suspense } from 'react';
import { runAudit, runExtraction } from '@/app/actions';
import { AskPanel } from '@/components/ai-panels';
import { ExtractionReviewForm } from '@/components/forms';
import { FindingsTable, Kpi, StatusBadge } from '@/components/ui';
import { apiFetch, getSessionUser } from '@/lib/api';
import { EVENT_LABELS, STATUS_LABELS, formatDate, formatDateTime, formatMoney, label } from '@/lib/format';
import type { ContractDetail, Extraction, FindingPage, Timeline } from '@/lib/types';

export default async function ContractPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ competence?: string }> }) {
  const { id } = await params;
  const { competence } = await searchParams;
  const validCompetence = competence && /^\d{4}-\d{2}-\d{2}$/.test(competence) ? competence : undefined;
  const [c, findings, user] = await Promise.all([
    apiFetch<ContractDetail>(`/contracts/${id}`),
    apiFetch<FindingPage>(`/findings?contractId=${id}&pageSize=100`),
    getSessionUser(),
  ]);
  // Default competence: today, capped at the end of the term, so an expired contract opens on its last version.
  const today = new Date().toISOString().slice(0, 10);
  const defaultCompetence = c.currentState.endDate < today ? c.currentState.endDate : today;
  const timeline = await apiFetch<Timeline>(`/contracts/${id}/timeline?competence=${validCompetence ?? defaultCompetence}`);

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>{c.sourceCode}</h1>
          <p className="muted">{c.categoryCode} · Regional {c.regionalCode} · {formatDate(c.startDate)} a {formatDate(c.currentState.endDate)}</p>
        </div>
        <div className="row gap">
          {user.role === 'AUDITOR' && <form action={runAudit.bind(null, id)}><button className="btn btn-ghost">Reprocessar auditoria</button></form>}
          {user.role === 'LEGAL_REVIEWER' && <form action={runExtraction.bind(null, id)}><button className="btn btn-ghost">Extrair eventos com IA</button></form>}
        </div>
      </header>

      <div className="kpis">
        <Kpi title="Teto vigente (hoje)" value={formatMoney(c.currentState.ceiling)} hint={`inicial ${formatMoney(c.initialCeiling)}`} />
        <Kpi title="Consumido (ledger)" value={formatMoney(c.consumed)} hint={`${c.ledgerEntries} lançamentos`} />
        <Kpi title="Saldo disponível" value={formatMoney(c.available)} tone={c.available.startsWith('-') ? 'danger' : 'ok'} hint={`origem informa ${formatMoney(c.sourceReportedBalance)} (saldo inicial)`} />
        <Kpi title="Situação hoje" value={label(STATUS_LABELS, c.currentState.status)} hint={c.currentState.version.label} />
      </div>

      <section className="card">
        <header className="card-header">
          <div>
            <h3>Linha do tempo jurídica</h3>
            <p className="muted small">Versão vigente na competência {formatDate(timeline.competence)}: <strong>v{timeline.activeVersion.number}</strong> ({label(STATUS_LABELS, timeline.state.status)})</p>
          </div>
          <form method="get" className="row gap-sm">
            <label className="muted small" htmlFor="competence">Competência</label>
            <input id="competence" type="date" name="competence" defaultValue={timeline.competence} className="input input-sm" />
            <button className="btn btn-sm">Ver versão</button>
          </form>
        </header>
        <ol className="timeline">
          {timeline.entries.map((e) => (
            <li key={e.id} className={`${e.appliedAtCompetence ? 'applied' : 'future'} ${(e.superseded || e.reconciled) ? 'superseded' : ''}`}>
              <div className="tl-dot" />
              <div className="tl-body">
                <div className="row gap-sm">
                  <strong>{label(EVENT_LABELS, e.kind)}</strong>
                  {e.version && <span className="tag">v{e.version}</span>}
                  {e.appliedAtCompetence && !e.superseded && <span className="tag tag-ok">vigente na competência</span>}
                  {e.superseded && <span className="tag tag-warn">substituído na origem</span>}
                  {e.reconciled && <span className="tag tag-warn">conciliado com o instrumento aprovado</span>}
                  {e.reconcilesMasterSlot && <span className="tag">conciliação explícita: {e.reconcilesMasterSlot}</span>}
                  <span className="tag">{e.origin === 'APPROVED_EXTRACTION' ? 'aprovado por humano (IA)' : 'dado mestre'}</span>
                </div>
                <div>{e.description}</div>
                <div className="muted small">efetivo em {formatDate(e.effectiveFrom)} · fonte {e.sourceRef}</div>
                {e.evidenceQuote && <blockquote className="quote">“{e.evidenceQuote}”</blockquote>}
              </div>
            </li>
          ))}
        </ol>
      </section>

      <section className="card">
        <header className="card-header"><h3>Exceções do contrato</h3><span className="muted">{findings.total}</span></header>
        <FindingsTable items={findings.items} showContract={false} />
      </section>

      <div className="grid-2">
        <Suspense fallback={<section className="card"><div className="skeleton-line" /><div className="skeleton-line short" /></section>}>
          <ExtractionsSection contractId={id} canReview={user.role === 'LEGAL_REVIEWER'} />
        </Suspense>
        <AskPanel contractId={id} canUse={user.role !== 'VIEWER'} />
      </div>
    </div>
  );
}

async function ExtractionsSection({ contractId, canReview }: { contractId: string; canReview: boolean }) {
  const extractions = await apiFetch<Extraction[]>(`/contracts/${contractId}/extractions`);
  return (
    <section className="card">
      <header className="card-header">
        <div><h3>Extrações jurídicas (IA)</h3><p className="muted small">Propostas só alteram o contrato após aprovação humana.</p></div>
      </header>
      {extractions.length === 0 && <div className="empty">Nenhuma extração ainda.</div>}
      <ul className="extractions">
        {extractions.map((x) => (
          <li key={x.id}>
            <div className="row gap-sm">
              <strong>{x.file_name}</strong>
              <StatusBadge status={x.status} />
              <span className="muted small">{x.prompt_version} · {x.provider}/{x.model} · {x.attempts} tentativa(s) · {x.input_tokens ?? '?'}→{x.output_tokens ?? '?'} tokens · {formatDateTime(x.created_at)}</span>
            </div>
            {x.error_message && <div className="alert alert-error small">{x.error_message}</div>}
            {x.discarded_proposals.length > 0 && <div className="muted small">{x.discarded_proposals.length} proposta(s) descartada(s) pela validação.</div>}
            {x.review && (
              <div className="muted small">
                {x.review.decision === 'APPROVE' ? `Aprovada (${x.review.approvedIndexes.length} evento[s])` : 'Rejeitada'} por {x.review.reviewedBy} em {formatDateTime(x.review.reviewedAt)}
                {x.review.comment && <> — “{x.review.comment}”</>}
              </div>
            )}
            {x.status === 'PENDING_REVIEW' && (canReview ? <ExtractionReviewForm extraction={x} contractId={contractId} /> : (
              <ul className="proposals">{x.proposals.map((p, i) => <li key={i}><strong>{label(EVENT_LABELS, p.type)}</strong> — “{p.evidenceQuote}”</li>)}</ul>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}
