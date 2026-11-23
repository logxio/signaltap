import type { PriceHistory } from '../../server/binance';
import type { PublicLedger } from '../../server/ledger';

const publicBase = (import.meta.env.VITE_PUBLIC_API_URL || (location.protocol === 'file:' ? import.meta.env.VITE_API_URL || 'http://localhost:8787' : '')).replace(/\/$/, '');

async function read<T>(path: string, base = publicBase) {
  const response = await fetch(`${base}/api/public${path}`, { credentials: 'omit', signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error(`Public data returned ${response.status}.`);
  return await response.json() as T;
}

export const readLedger = () => read<PublicLedger>('/ledger');
export const readHistory = (symbol: string, base?: string) => read<PriceHistory>(`/history/${symbol}`, base);
