import Link from 'next/link';
import { apiFetch } from '@/lib/api';
import { formatDate, formatMoney } from '@/lib/format';
import type { ContractSummary } from '@/lib/types';

export default async function ContractsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const q = new URLSearchParams();
  if (sp.search) q.set('search', sp.search);
  if (sp.category) q.set('category', sp.category);
  const contracts = await apiFetch<ContractSummary[]>(`/contracts?${q.toString()}`);
  return (
    <div className="page">
      <header className="page-header"><div><h1>Contratos</h1><p className="muted">{contracts.length} contrato(s) na sua Regional</p></div></header>
      <form className="filters card" method="get">
        <input name="search" defaultValue={sp.search ?? ''} placeholder="Código do contrato" className="input" />
        <input name="category" defaultValue={sp.category ?? ''} placeholder="Categoria" className="input" />
        <button className="btn">Buscar</button>
      </form>
      <section className="card">
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th>Contrato</th><th>Categoria</th><th>Início</th><th>Fim original</th><th className="right">Teto inicial</th><th className="right">Consumido</th><th className="right">Exceções</th></tr>
            </thead>
            <tbody>
              {contracts.map((c) => (
                <tr key={c.id}>
                  <td><Link href={`/contracts/${c.id}`} className="link strong">{c.sourceCode}</Link></td>
                  <td>{c.categoryCode}</td>
                  <td>{formatDate(c.startDate)}</td>
                  <td>{formatDate(c.originalEndDate)}</td>
                  <td className="right num">{formatMoney(c.initialCeiling)}</td>
                  <td className="right num">{formatMoney(c.consumed)}</td>
                  <td className="right">{c.openFindings}{c.criticalFindings > 0 && <span className="badge sev-critical ml">{c.criticalFindings} crít.</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
