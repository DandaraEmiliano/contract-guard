'use server';

import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { API_URL, ApiError, SESSION_COOKIE, apiFetch } from '@/lib/api';

export interface ActionState {
  ok: boolean;
  message: string | null;
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const body = error.body as { message?: string | string[]; issues?: { message: string }[] } | string;
    if (typeof body === 'object' && body) {
      if (body.issues?.length) return body.issues.map((i) => i.message).join('; ');
      if (body.message) return Array.isArray(body.message) ? body.message.join('; ') : body.message;
    }
    if (error.status === 403) return 'Seu perfil não tem permissão para esta ação.';
    if (error.status === 409) return 'Este item já foi decidido ou mudou desde que você abriu a tela.';
  }
  throw error;
}

export async function login(_: ActionState, form: FormData): Promise<ActionState> {
  const res = await fetch(`${API_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
    cache: 'no-store',
  });
  if (!res.ok) return { ok: false, message: res.status === 401 ? 'E-mail ou senha inválidos.' : 'Não foi possível entrar agora.' };
  const { accessToken } = (await res.json()) as { accessToken: string };
  (await cookies()).set(SESSION_COOKIE, accessToken, {
    httpOnly: true,
    sameSite: 'strict',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: 60 * 60,
  });
  redirect('/');
}

export async function logout(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
  redirect('/login');
}

export async function decideFinding(findingId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const decision = form.get('decision');
  const comment = String(form.get('comment') ?? '').trim() || undefined;
  const body = decision === 'DISMISS' ? { decision, reasonCode: form.get('reasonCode'), comment } : { decision: 'CONFIRM', comment };
  try {
    await apiFetch(`/findings/${findingId}/decision`, { method: 'POST', body: JSON.stringify(body) });
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
  revalidatePath(`/findings/${findingId}`);
  return { ok: true, message: decision === 'DISMISS' ? 'Exceção descartada com feedback registrado.' : 'Exceção confirmada.' };
}

export async function reviewExtraction(extractionId: string, contractId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const decision = form.get('decision');
  const comment = String(form.get('comment') ?? '').trim() || undefined;
  const approvedIndexes = form.getAll('approved').map((v) => Number(v));
  const resolutions = approvedIndexes.flatMap((index) => {
    const value = form.get(`resolution-${index}`);
    return typeof value === 'string' && value ? [{ index, masterEventId: value === 'new' ? null : value }] : [];
  });
  const body = decision === 'APPROVE' ? { decision, approvedIndexes, resolutions, comment } : { decision: 'REJECT', comment };
  try {
    await apiFetch(`/extractions/${extractionId}/review`, { method: 'POST', body: JSON.stringify(body) });
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
  revalidatePath(`/contracts/${contractId}`);
  return { ok: true, message: decision === 'APPROVE' ? 'Eventos aprovados e auditoria reprocessada.' : 'Extração rejeitada.' };
}

export async function runExtraction(contractId: string): Promise<void> {
  await apiFetch(`/contracts/${contractId}/extractions`, { method: 'POST' });
  revalidatePath(`/contracts/${contractId}`);
}

export async function runAudit(contractId: string): Promise<void> {
  await apiFetch(`/contracts/${contractId}/audit-runs`, { method: 'POST' });
  revalidatePath(`/contracts/${contractId}`);
}
