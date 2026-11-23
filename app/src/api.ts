import type { AccountState, Draft, Market, Receipt, Signal } from '../../server/types';
export interface State {
  pairingCode?: string; marketStatus: string; marketError: string | null; marketAt: number; markets: Market[];
  account: AccountState; accountError: string | null; telegramStatus: string; voiceStatus: string; risk: { maxNotional: number };
  signal: Signal | null; drafts: string[];
}
export type { Draft, Receipt };
const configuredBase = (import.meta.env.VITE_API_URL || (import.meta.env.DEV ? '' : 'http://localhost:8787')).replace(/\/$/, '');
export const apiBase = configuredBase === location.origin ? '' : configuredBase;
let token = '';
export function resumeSession() { token = sessionStorage.getItem('signaltap-session') || ''; }
const auth = () => token ? { Authorization: `Bearer ${token}` } : undefined;
function forgetSession() { token = ''; sessionStorage.removeItem('signaltap-session'); }
export async function api<T>(path: string, body?: unknown, raw = false): Promise<T> {
  const response = await fetch(`${apiBase}/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(body === undefined ? {} : { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }), ...auth() },
    body: body === undefined ? undefined : raw ? body as BodyInit : JSON.stringify(body),
    signal: AbortSignal.timeout(35000),
  });
  const data = await response.json();
  if (!response.ok) { if (response.status === 401) forgetSession(); throw new Error(data.error || `Request returned ${response.status}`); }
  return data;
}
export async function pair(code: string) {
  const result = await api<{ token: string }>('/pair', { code });
  token = result.token;
  sessionStorage.setItem('signaltap-session', token);
}
export async function events(onEvent: (name: string, payload: string) => void, onDisconnect: () => void, signal: AbortSignal) {
  while (!signal.aborted && token) {
    try {
      const response = await fetch(`${apiBase}/api/events`, { headers: auth(), signal, cache: 'no-store' });
      if (response.status === 401) { forgetSession(); break; }
      if (!response.ok || !response.body) throw new Error('Event stream unavailable.');
      const decoder = new TextDecoder();
      const reader = response.body.getReader();
      let buffer = '';
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let end: number;
          while ((end = buffer.indexOf('\n\n')) !== -1) {
            const match = /^event: (\w+)\ndata: (.*)$/s.exec(buffer.slice(0, end));
            buffer = buffer.slice(end + 2);
            if (match) onEvent(match[1], match[2]);
          }
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    } catch {
      if (signal.aborted) return;
    }
    if (!signal.aborted) { onDisconnect(); await new Promise(resolve => setTimeout(resolve, 1500)); }
  }
  if (!signal.aborted) onDisconnect();
}
