import Link from 'next/link';
import { logout } from '../actions';
import { getSessionUser } from '@/lib/api';

const ROLE_LABEL = { AUDITOR: 'Auditor(a)', LEGAL_REVIEWER: 'Revisor(a) jurídico', VIEWER: 'Leitura' } as const;

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();
  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark">CG</span> Contract Guard</div>
        <nav className="nav">
          <Link href="/">Visão geral</Link>
          <Link href="/findings">Exceções</Link>
          <Link href="/contracts">Contratos</Link>
        </nav>
        <div className="sidebar-foot">
          <div className="user">
            <strong>{user.displayName}</strong>
            <span className="muted small">{ROLE_LABEL[user.role]} · Regional {user.regionalCode}</span>
          </div>
          <form action={logout}><button className="btn btn-ghost btn-sm">Sair</button></form>
        </div>
      </aside>
      <main className="content">{children}</main>
    </div>
  );
}
