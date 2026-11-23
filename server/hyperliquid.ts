import { ExchangeClient, HttpTransport, InfoClient } from '@nktkas/hyperliquid';
import { ApiRequestError } from '@nktkas/hyperliquid/api/exchange';
import { privateKeyToAccount } from 'viem/accounts';
import { COINS, type AccountState, type Coin, type Intent, type Market, type OrderPlan, type OrderResult, type Position } from './types';
import { formatPrice, formatSize, splitSizeForCap } from './precision';
export const INFO_URL = 'https://api.hyperliquid-testnet.xyz/info';
export class HyperliquidClient {
  private transport = new HttpTransport({ isTestnet: true });
  readonly info = new InfoClient({ transport: this.transport });
  readonly exchange?: ExchangeClient;
  readonly address?: `0x${string}`;
  markets: Market[] = [];
  marketAt = 0;
  constructor() {
    const key = process.env.HL_PRIVATE_KEY;
    if (key) {
      if (!/^0x[0-9a-f]{64}$/i.test(key)) throw new Error('HL_PRIVATE_KEY must be a 32-byte hex key.');
      const wallet = privateKeyToAccount(key as `0x${string}`);
      this.address = (process.env.HL_ACCOUNT_ADDRESS || wallet.address) as `0x${string}`;
      this.exchange = new ExchangeClient({ transport: this.transport, wallet });
    } else if (process.env.HL_ACCOUNT_ADDRESS) this.address = process.env.HL_ACCOUNT_ADDRESS as `0x${string}`;
  }
  async refreshMarkets() {
    const [mids, [meta, contexts]] = await Promise.all([this.info.allMids(), this.info.metaAndAssetCtxs()]);
    this.markets = meta.universe.flatMap((item, asset) => {
      if (!COINS.includes(item.name as Coin)) return [];
      const mark = Number(contexts[asset]?.markPx);
      if (!(mark > 0)) throw new Error(`Missing live mark for ${item.name}.`);
      return [{ coin: item.name as Coin, asset, mark, mid: Number(mids[item.name]) || undefined, szDecimals: item.szDecimals, maxLeverage: item.maxLeverage, onlyIsolated: item.onlyIsolated ?? false }];
    });
    this.marketAt = Date.now(); return this.markets;
  }
  async account(): Promise<AccountState> {
    if (!this.address) return { status: 'setup_required', address: null, equity: null, positions: [] as Position[], openOrders: [] };
    const [state, openOrders] = await Promise.all([this.info.clearinghouseState({ user: this.address }), this.info.openOrders({ user: this.address })]);
    return { status: this.exchange ? 'connected' : 'read_only', address: this.address, equity: Number(state.marginSummary.accountValue),
      positions: state.assetPositions.filter(p => Number(p.position.szi) !== 0).map(({ position: p }) => ({ coin: p.coin, size: Number(p.szi), entry: Number(p.entryPx), liquidation: p.liquidationPx === null ? null : Number(p.liquidationPx), pnl: Number(p.unrealizedPnl), leverage: p.leverage.value })), openOrders };
  }
  async plan(intent: Intent, cap = 500): Promise<OrderPlan[]> {
    if (intent.action === 'reply') return [];
    if (Date.now() - this.marketAt > 5000) await this.refreshMarkets();
    const make = (coin: Coin, side: 'long' | 'short', size: number, leverage: number, reduceOnly: boolean): OrderPlan => {
      const m = this.markets.find(m => m.coin === coin);
      if (!m) throw new Error(`No live market for ${coin}.`);
      if (leverage > m.maxLeverage) throw new Error(`Asset leverage limit is ${m.maxLeverage}x.`);
      const s = formatSize(size, m.szDecimals), price = formatPrice(m.mark * (side === 'long' ? 1.01 : 0.99), m.szDecimals);
      return { coin, asset: m.asset, side, size: s, price, mark: m.mark, leverage, reduceOnly, notional: Number(s) * Math.max(m.mark, Number(price)) };
    };
    if (intent.action === 'trade') {
      if (!intent.coin || !intent.side || !intent.size || !intent.leverage) throw new Error('Trade is incomplete.');
      return [make(intent.coin, intent.side, intent.size, intent.leverage, false)];
    }
    const account = await this.account();
    const positions = account.positions.filter(p => intent.action === 'flatten' || p.coin === intent.coin);
    if (!positions.length) throw new Error('No open position to close.');
    return positions.flatMap(p => {
      const market = this.markets.find(m => m.coin === p.coin);
      if (!market) throw new Error(`${p.coin} is outside the asset allowlist.`);
      const side = p.size > 0 ? 'short' : 'long';
      const price = Number(formatPrice(market.mark * (side === 'long' ? 1.01 : 0.99), market.szDecimals));
      const size = Math.abs(p.size) * (intent.action === 'flatten' ? 1 : (intent.closePercent || 50) / 100);
      return splitSizeForCap(size, Math.max(market.mark, price), market.szDecimals, cap).map(chunk => make(p.coin as Coin, side, Number(chunk), p.leverage, true));
    });
  }
  async execute(plan: OrderPlan): Promise<OrderResult> {
    if (!this.exchange) return { coin: plan.coin, status: 'rejected', error: 'Wallet setup required. Run npm run gen-wallet and fund it on Hyperliquid Testnet.', raw: null };
    const account = await this.account();
    if (!plan.reduceOnly && !(Number(account.equity) > 0)) return { coin: plan.coin, status: 'rejected', error: 'Testnet balance is zero. Claim test USDC at app.hyperliquid-testnet.xyz/drip.', raw: { equity: account.equity } };
    if (plan.reduceOnly) {
      const p = account.positions.find(p => p.coin === plan.coin);
      if (!p || (p.size > 0 ? 'short' : 'long') !== plan.side || Number(plan.size) > Math.abs(p.size) + 1e-10) throw new Error('Position changed. Create a new close confirmation.');
    } else {
      const m = this.markets.find(m => m.coin === plan.coin)!;
      await this.exchange.updateLeverage({ asset: plan.asset, leverage: plan.leverage, isCross: !m.onlyIsolated });
    }
    let raw;
    try { raw = await this.exchange.order({ orders: [{ a: plan.asset, b: plan.side === 'long', p: plan.price, s: plan.size, r: plan.reduceOnly, t: { limit: { tif: 'Ioc' } } }], grouping: 'na' }); } catch (error) {
      if (error instanceof ApiRequestError) return { coin: plan.coin, status: 'rejected', error: error.message, raw: error.response };
      throw error;
    }
    const status = raw.response.data.statuses[0];
    if (typeof status === 'object' && 'filled' in status) return { coin: plan.coin, status: 'filled', orderId: status.filled.oid, averagePrice: status.filled.avgPx, filledSize: status.filled.totalSz, raw };
    if (typeof status === 'object' && 'resting' in status) return { coin: plan.coin, status: 'resting', orderId: status.resting.oid, raw };
    return { coin: plan.coin, status: 'rejected', error: String(status), raw };
  }
  async cancel(coin: Coin, orderId: number) {
    if (!this.exchange || !this.address) throw new Error('Wallet setup required.');
    const market = this.markets.find(m => m.coin === coin);
    if (!market) throw new Error('Unknown asset.');
    const orders = await this.info.openOrders({ user: this.address });
    if (!orders.some(o => o.oid === orderId && o.coin === coin)) throw new Error('Order is no longer open on this account.');
    return this.exchange.cancel({ cancels: [{ a: market.asset, o: orderId }] });
  }
}
