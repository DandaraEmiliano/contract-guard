import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="page">
      <div className="card stack">
        <h2>Registro não encontrado</h2>
        <p className="muted">O item não existe ou pertence a outra Regional.</p>
        <Link href="/" className="link">Voltar à visão geral</Link>
      </div>
    </div>
  );
}
