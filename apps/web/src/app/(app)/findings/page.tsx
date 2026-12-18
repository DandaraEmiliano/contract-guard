import Link from 'next/link';
import { FindingsTable } from '@/components/ui';
import { apiFetch } from '@/lib/api';
import { RULE_LABELS } from '@/lib/format';
import type { FindingPage } from '@/lib/types';

type Search = Promise<Record<string, string | string[] | undefined>>;

const FILTERS = ['status', 'severity', 'ruleCode', 'category'] as const;

export default async function FindingsPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const params = new URLSearchParams();
  for (const key of FILTERS) {
    const v = sp[key];
    if (typeof v === 'string' && v) params.set(key, v);
  }
  const page = Math.max(1, Number(sp.page) || 1);
  params.set('page', String(page));
  params.set('pageSize', '25');
  const data = await apiFetch<FindingPage>(`/findings?${params.toString()}`);
  const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
  const withPage = (p: number) => {
    const q = new URLSearchParams(params);
    q.set('page', String(p));
    return `/findings?${q.toString()}`;
  };
  const value = (k: string) => (typeof sp[k] === 'string' ? (sp[k] as string) : '');

  return (
    <div className="page">
      <header className="page-header">
        <div>
          <h1>Exceções de auditoria</h1>
          <p className="muted">{data.total} resultado(s)</p>
        </div>
      </header>
      {/* Plain GET form: filters work without client JavaScript and are shareable by URL. */}
      <form className="filters card" method="get">
        <select name="status" defaultValue={value('status')} className="input">
          <option value="">Todos os status</option>
          <option value="OPEN">Abertas</option>
          <option value="CONFIRMED">Confirmadas</option>
          <option value="DISMISSED">Descartadas</option>
        </select>
        <select name="severity" defaultValue={value('severity')} className="input">
          <option value="">Todas as severidades</option>
          <option value="CRITICAL">Crítica</option>
          <option value="WARNING">Atenção</option>
          <option value="INFO">Info</option>
        </select>
        <select name="ruleCode" defaultValue={value('ruleCode')} className="input">
          <option value="">Todas as regras</option>
          {Object.entries(RULE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <input name="category" defaultValue={value('category')} placeholder="Categoria (ex.: LIMPEZA)" className="input" />
        <button className="btn">Filtrar</button>
        <Link href="/findings" className="btn btn-ghost">Limpar</Link>
      </form>
      <section className="card">
        <FindingsTable items={data.items} />
        {pages > 1 && (
          <nav className="pager">
            {page > 1 && <Link href={withPage(page - 1)} className="link">← Anterior</Link>}
            <span className="muted">Página {page} de {pages}</span>
            {page < pages && <Link href={withPage(page + 1)} className="link">Próxima →</Link>}
          </nav>
        )}
      </section>
    </div>
  );
}
