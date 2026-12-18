'use client';

export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="page">
      <div className="card stack">
        <h2>Não foi possível carregar esta tela</h2>
        <p className="muted">O serviço de dados respondeu com erro. Nenhuma decisão foi registrada. {error.digest && <span className="mono small">ref {error.digest}</span>}</p>
        <div><button className="btn" onClick={reset}>Tentar novamente</button></div>
      </div>
    </div>
  );
}
