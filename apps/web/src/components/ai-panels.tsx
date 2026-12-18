'use client';

import { FormEvent, useState } from 'react';
import { StreamOutput, useAiStream } from './ai-stream';

export function NotificationDraftPanel({ findingId, canUse }: { findingId: string; canUse: boolean }) {
  const { state, start } = useAiStream(`/api/ai/findings/${findingId}/notification-draft`);
  const busy = state.phase === 'waiting' || state.phase === 'streaming';
  return (
    <section className="card">
      <header className="card-header">
        <div>
          <h3>Minuta de notificação</h3>
          <p className="muted small">Gerada por IA a partir dos valores determinísticos. Exige revisão antes do envio.</p>
        </div>
        <span className="tag tag-ai">IA · rascunho</span>
      </header>
      <StreamOutput state={state} placeholder={canUse ? 'Gere a minuta quando precisar; os dados financeiros já estão disponíveis ao lado.' : 'Disponível para auditores.'} />
      {canUse && (
        <div className="row gap">
          <button className="btn" disabled={busy} onClick={() => void start()}>
            {state.phase === 'idle' ? 'Gerar minuta' : state.phase === 'error' ? 'Tentar novamente' : 'Gerar novamente'}
          </button>
          {state.phase === 'done' && (
            <button className="btn btn-ghost" onClick={() => void navigator.clipboard.writeText(state.text)}>Copiar</button>
          )}
        </div>
      )}
    </section>
  );
}

export function AskPanel({ contractId, canUse }: { contractId: string; canUse: boolean }) {
  const { state, start } = useAiStream(`/api/ai/contracts/${contractId}/ask`);
  const [question, setQuestion] = useState('');
  const busy = state.phase === 'waiting' || state.phase === 'streaming';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (question.trim().length >= 3) void start({ question });
  };
  return (
    <section className="card">
      <header className="card-header">
        <div>
          <h3>Assistente do contrato</h3>
          <p className="muted small">Responde com base nos documentos e nos números do motor determinístico. Não decide nada.</p>
        </div>
        <span className="tag tag-ai">IA</span>
      </header>
      {canUse ? (
        <form onSubmit={submit} className="row gap">
          <input className="input grow" value={question} maxLength={1000} onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ex.: Existe cláusula de suspensão vigente? Qual o saldo disponível?" aria-label="Pergunta" />
          <button className="btn" disabled={busy || question.trim().length < 3}>Perguntar</button>
        </form>
      ) : (
        <p className="muted">Seu perfil é somente leitura.</p>
      )}
      <StreamOutput state={state} placeholder="As respostas aparecem aqui, em streaming." />
    </section>
  );
}
