'use client';

import { useActionState, useState } from 'react';
import { ActionState, decideFinding, reviewExtraction } from '@/app/actions';
import { DISMISS_REASONS, EVENT_LABELS, formatDate, formatMoney, label } from '@/lib/format';
import type { Extraction } from '@/lib/types';

const initial: ActionState = { ok: false, message: null };

export function DecisionForm({ findingId }: { findingId: string }) {
  const [state, action, pending] = useActionState(decideFinding.bind(null, findingId), initial);
  const [mode, setMode] = useState<'CONFIRM' | 'DISMISS'>('CONFIRM');
  return (
    <form action={action} className="stack">
      <div className="segmented" role="radiogroup" aria-label="Decisão">
        {(['CONFIRM', 'DISMISS'] as const).map((m) => (
          <label key={m} className={mode === m ? 'active' : ''}>
            <input type="radio" name="decision" value={m} checked={mode === m} onChange={() => setMode(m)} />
            {m === 'CONFIRM' ? 'Confirmar exceção' : 'Descartar exceção'}
          </label>
        ))}
      </div>
      {mode === 'DISMISS' && (
        <label className="field">
          <span>Motivo (feedback estruturado)</span>
          <select name="reasonCode" className="input" required defaultValue="">
            <option value="" disabled>Selecione…</option>
            {Object.entries(DISMISS_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
      )}
      <label className="field">
        <span>Comentário {mode === 'DISMISS' ? '(obrigatório)' : '(opcional)'}</span>
        <textarea name="comment" className="input" rows={3} minLength={mode === 'DISMISS' ? 5 : 0} required={mode === 'DISMISS'} />
      </label>
      <button className={`btn ${mode === 'DISMISS' ? 'btn-secondary' : ''}`} disabled={pending}>
        {pending ? 'Registrando…' : 'Registrar decisão'}
      </button>
      {state.message && <div className={`alert ${state.ok ? 'alert-ok' : 'alert-error'}`}>{state.message}</div>}
    </form>
  );
}

export function ExtractionReviewForm({ extraction, contractId }: { extraction: Extraction; contractId: string }) {
  const [state, action, pending] = useActionState(reviewExtraction.bind(null, extraction.id, contractId), initial);
  return (
    <form action={action} className="stack">
      {extraction.injection_suspected && (
        <div className="alert alert-warning">
          O documento contém texto com padrão de <strong>prompt injection</strong>. As propostas não foram aplicadas; aprovar exige justificativa.
        </div>
      )}
      <ul className="proposals">
        {extraction.proposals.map((p, i) => (
          <li key={i}>
            <label className="proposal">
              <input type="checkbox" name="approved" value={i} disabled={p.checks.alreadyApproved} defaultChecked={!p.checks.possibleDuplicateOf && !extraction.injection_suspected} />
              <div>
                <div className="row gap-sm">
                  <strong>{label(EVENT_LABELS, p.type)}</strong>
                  {p.effectiveFrom && <span className="muted small">desde {formatDate(p.effectiveFrom)}</span>}
                  {p.effectiveTo && <span className="muted small">até {formatDate(p.effectiveTo)}</span>}
                  {p.newEndDate && <span className="muted small">nova vigência {formatDate(p.newEndDate)}</span>}
                  {p.amount && <span className="num small">{formatMoney(p.amount)}</span>}
                  <span className="tag">confiança {(p.confidence * 100).toFixed(0)}%</span>
                  {p.checks.quoteVerified && <span className="tag tag-ok">citação verificada</span>}
                  {p.checks.alreadyApproved ? <span className="tag tag-warn">evento equivalente já aprovado</span> :
                    p.checks.possibleDuplicateOf && <span className="tag tag-warn">possível duplicidade</span>}
                </div>
                <blockquote className="quote">“{p.evidenceQuote}”</blockquote>
              </div>
            </label>
            {!p.checks.alreadyApproved && !!p.checks.masterCandidates?.length && (
              <label className="field">
                <span>Conciliação com o mestre (justifique no comentário)</span>
                <select name={`resolution-${i}`} className="input" defaultValue="">
                  <option value="">Selecione uma decisão</option>
                  {p.checks.masterCandidates.map((e) => <option key={e.id} value={e.id}>Mesmo instrumento: {e.sourceRef}</option>)}
                  <option value="new">Instrumento jurídico distinto</option>
                </select>
              </label>
            )}
          </li>
        ))}
      </ul>
      <label className="field">
        <span>Comentário do revisor</span>
        <textarea name="comment" className="input" rows={2} />
      </label>
      <div className="row gap">
        <button className="btn" name="decision" value="APPROVE" disabled={pending}>Aprovar selecionados</button>
        <button className="btn btn-secondary" name="decision" value="REJECT" disabled={pending}>Rejeitar extração</button>
      </div>
      {state.message && <div className={`alert ${state.ok ? 'alert-ok' : 'alert-error'}`}>{state.message}</div>}
    </form>
  );
}
