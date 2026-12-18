'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type Phase = 'idle' | 'waiting' | 'streaming' | 'done' | 'error';

export interface StreamState {
  phase: Phase;
  text: string;
  error: string | null;
  elapsedMs: number;
}

/**
 * Reads an SSE response from the Next relay. Each AI panel owns its own state,
 * so a slow or failed model never blocks the deterministic data on the page.
 */
export function useAiStream(endpoint: string) {
  const [state, setState] = useState<StreamState>({ phase: 'idle', text: '', error: null, elapsedMs: 0 });
  const controller = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopTimer = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };

  const start = useCallback(
    async (body: unknown = {}) => {
      controller.current?.abort();
      const ctrl = new AbortController();
      controller.current = ctrl;
      const started = Date.now();
      setState({ phase: 'waiting', text: '', error: null, elapsedMs: 0 });
      stopTimer();
      timer.current = setInterval(() => setState((s) => ({ ...s, elapsedMs: Date.now() - started })), 250);
      try {
        const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
        if (!res.ok || !res.body) throw new Error(res.status === 403 ? 'Seu perfil não pode usar o assistente.' : `Falha ao iniciar (${res.status}).`);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const blocks = buffer.split('\n\n');
          buffer = blocks.pop() ?? '';
          for (const block of blocks) {
            const event = /^event: (.+)$/m.exec(block)?.[1];
            const data = JSON.parse(/^data: (.+)$/m.exec(block)?.[1] ?? '{}') as { text?: string; message?: string };
            if (event === 'token') setState((s) => ({ ...s, phase: 'streaming', text: s.text + (data.text ?? '') }));
            if (event === 'done') setState((s) => ({ ...s, phase: 'done' }));
            if (event === 'error') setState((s) => ({ ...s, phase: 'error', error: data.message ?? 'Falha no assistente.' }));
          }
        }
        setState((s) => (s.phase === 'streaming' || s.phase === 'waiting' ? { ...s, phase: 'done' } : s));
      } catch (error) {
        if (ctrl.signal.aborted) return;
        setState((s) => ({ ...s, phase: 'error', error: (error as Error).message || 'Conexão interrompida.' }));
      } finally {
        stopTimer();
      }
    },
    [endpoint],
  );

  useEffect(() => () => {
    controller.current?.abort();
    stopTimer();
  }, []);

  return { state, start, cancel: () => controller.current?.abort() };
}

export function StreamOutput({ state, placeholder }: { state: StreamState; placeholder: string }) {
  if (state.phase === 'idle') return <p className="muted">{placeholder}</p>;
  return (
    <div className="stream" aria-live="polite" aria-busy={state.phase === 'waiting' || state.phase === 'streaming'}>
      {state.phase === 'waiting' && (
        <div className="skeleton-block">
          <span className="spinner" /> Gerando com IA… {(state.elapsedMs / 1000).toFixed(1)} s
          <div className="skeleton-line" />
          <div className="skeleton-line short" />
        </div>
      )}
      {state.text && <pre className="stream-text">{state.text}{state.phase === 'streaming' && <span className="caret" />}</pre>}
      {state.phase === 'error' && <div className="alert alert-error">{state.error}</div>}
    </div>
  );
}
