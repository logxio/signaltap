import type { Draft, Market, Position, Receipt, Signal } from '../../server/types';
export interface State {
  pairingCode: string; pairExpires: number; network: string; marketStatus: string; marketError: string | null; marketAt: number; markets: Market[];
  account: { status: string; address: string | null; equity: number | null; positions: Position[]; openOrders: unknown[] };
  accountError: string | null; discordStatus: string; voiceStatus: string; risk: { maxNotional: number; maxLeverage: number }; signal: Signal | null; drafts: string[]; receipts: Receipt[];
}
export type { Draft, Receipt };
export const apiBase = (import.meta.env.VITE_API_URL || (import.meta.env.DEV ? '' : 'http://localhost:8787')).replace(/\/$/, '');
let token = sessionStorage.getItem('signaltap-session') || '';
export async function api<T>(path: string, body?: unknown, raw = false): Promise<T> {
  const response = await fetch(`${apiBase}/api${path}`, { method: body === undefined ? 'GET' : 'POST',
    headers: { ...(body === undefined ? {} : { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : raw ? body as BodyInit : JSON.stringify(body), signal: AbortSignal.timeout(25000) });
  const data = await response.json(); if (!response.ok) { if (response.status === 401) token = ''; throw new Error(data.error || `Request returned ${response.status}`); } return data;
}
export async function pair(code: string) { const result = await api<{ token: string }>('/pair', { code }); token = result.token; sessionStorage.setItem('signaltap-session', token); }
