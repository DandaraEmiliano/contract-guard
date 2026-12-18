export default function Loading() {
  return (
    <div className="page" aria-busy="true">
      <div className="skeleton-title" />
      <div className="kpis">{Array.from({ length: 4 }, (_, i) => <div key={i} className="kpi skeleton" />)}</div>
      <div className="card"><div className="skeleton-line" /><div className="skeleton-line" /><div className="skeleton-line short" /></div>
    </div>
  );
}
