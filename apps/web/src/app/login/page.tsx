'use client';

import { useActionState } from 'react';
import { ActionState, login } from '../actions';

export default function LoginPage() {
  const [state, action, pending] = useActionState<ActionState, FormData>(login, { ok: false, message: null });
  return (
    <main className="login">
      <form action={action} className="login-card stack">
        <div>
          <div className="brand brand-lg"><span className="brand-mark">CG</span> Contract Guard</div>
          <p className="muted">Auditoria contratual determinística com IA sob revisão humana.</p>
        </div>
        <label className="field">
          <span>E-mail corporativo</span>
          <input className="input" name="email" type="email" autoComplete="username" required />
        </label>
        <label className="field">
          <span>Senha</span>
          <input className="input" name="password" type="password" autoComplete="current-password" required />
        </label>
        <button className="btn" disabled={pending}>{pending ? 'Entrando…' : 'Entrar'}</button>
        {state.message && <div className="alert alert-error">{state.message}</div>}
        <p className="muted small">Ambiente local: usuários de demonstração estão no README.</p>
      </form>
    </main>
  );
}
