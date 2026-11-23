export const COINS = ['ETH', 'BTC', 'SOL', 'HYPE', 'ARB'] as const;
export type Coin = typeof COINS[number];
export interface Intent { action: 'trade' | 'close' | 'flatten' | 'reply'; coin?: Coin; side?: 'long' | 'short'; size?: number; leverage?: number; closePercent?: number; reply?: string }
export interface Signal { id: string; source: 'discord' | 'developer'; author: string; channel: string; text: string; coin: Coin; bias: 'long' | 'short' | 'watch'; timestamp: number; messageId?: string }
export interface Market { coin: Coin; asset: number; mark: number; mid?: number; szDecimals: number; maxLeverage: number; onlyIsolated: boolean }
export interface Position { coin: string; size: number; entry: number; liquidation: number | null; pnl: number; leverage: number }
export interface OrderPlan { coin: Coin; asset: number; side: 'long' | 'short'; size: string; price: string; mark: number; leverage: number; reduceOnly: boolean; notional: number }
export interface Draft { token: string; expiresAt: number; intent: Intent; orders: OrderPlan[]; signal?: Signal; cap: number; maxLeverage: number; riskVersion: number }
export interface OrderResult { coin: Coin; status: 'filled' | 'resting' | 'rejected' | 'unknown'; orderId?: number; averagePrice?: string; filledSize?: string; error?: string; raw: unknown }
export interface Receipt { id: string; timestamp: number; status: 'complete' | 'partial' | 'rejected'; orders: OrderResult[]; discord: { status: string; messageId?: string; url?: string; error?: string }; error?: string }

export interface AccountState { status: string; address: string | null; equity: number | null; positions: Position[]; openOrders: unknown[] }
