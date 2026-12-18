import { NextRequest } from 'next/server';
import { API_URL, sessionToken } from '@/lib/api';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
// Allow-list: this is a streaming relay for two AI endpoints, not an open proxy.
const ALLOWED = [new RegExp(`^contracts/${UUID}/ask$`), new RegExp(`^findings/${UUID}/notification-draft$`)];

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest, { params }: { params: Promise<{ path: string[] }> }) {
  const path = (await params).path.join('/');
  if (!ALLOWED.some((r) => r.test(path))) return new Response('Not found', { status: 404 });
  const token = await sessionToken();
  if (!token) return new Response('Unauthorized', { status: 401 });

  const upstream = await fetch(`${API_URL}/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: await request.text(),
    signal: request.signal, // closing the tab cancels the model call upstream
    cache: 'no-store',
  });
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('content-type') ?? 'text/plain',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    },
  });
}
