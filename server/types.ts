export const COINS = ['ETH', 'BTC', 'SOL', 'BNB', 'XRP'] as const;
export type Coin = typeof COINS[number];
export type Side = 'BUY' | 'SELL';
export type OrderType = 'MARKET' | 'LIMIT';
export type Intent =
  | { action: 'trade'; coin: Coin; side: Side; qty: string; type: OrderType; limitPrice?: string; reply?: string }
  | { action: 'close'; coin: Coin; closePercent: string; reply?: string }
  | { action: 'cancel'; coin: Coin; orderId?: number; reply?: string }
  | { action: 'flatten'; reply?: string }
  | { action: 'reply'; reply?: string };
export interface Signal { id: string; source: 'discord' | 'developer'; author: string; channel: string; text: string; coin: Coin; bias: 'long' | 'short' | 'watch'; timestamp: number; messageId?: string }
export interface Market {
  coin: Coin; symbol: string; mark: string; status: string;
  stepSize: string; minQty: string; maxQty: string;
  marketStepSize: string; marketMinQty: string; marketMaxQty: string;
  tickSize: string; minPrice: string; maxPrice: string; minNotional: string;
  bidRange?: { down: string; up: string; avgPriceMins: number };
}
export interface Balance { free: string; locked: string }
export interface Position extends Balance { coin: Coin; qty: string; mark: string; valueUsd: number }
export interface OpenOrder { orderId: number; symbol: string; coin: Coin; side: Side; qty: string; price: string; status: string }
export interface AccountState { status: string; equity: number | null; usdt: Balance; positions: Position[]; openOrders: OpenOrder[] }
export interface OrderInput { coin: Coin; side: Side; qty: string | number; type: OrderType; limitPrice?: string | number }
export interface OrderPlan extends OrderInput { qty: string; limitPrice?: string; mark: string; notional: string }
export interface Draft { token: string; expiresAt: number; intent: Intent; orders: OrderPlan[]; cancellations: OpenOrder[]; signal?: Signal; cap: number; riskVersion: number }
export interface OrderResult { coin: Coin; symbol: string; status: string; orderId?: number; executedQty?: string; avgFillPrice?: string; error?: string; clientOrderId?: string }
export interface Receipt { id: string; timestamp: number; status: 'complete' | 'partial' | 'rejected'; orders: OrderResult[]; discord: { status: string; messageId?: string; url?: string; error?: string }; error?: string }
export interface DiscordRequest { id: string; label: string; expiresAt: number }
