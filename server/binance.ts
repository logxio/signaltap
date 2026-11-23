import { createHmac, randomUUID } from 'node:crypto';
import { add, commonStep, compare, divide, multiply, snap, splitSizeForCap } from './precision';
import { MAX_ORDER_NOTIONAL_USD } from './risk';
import { COINS, type AccountState, type Balance, type Coin, type Market, type OpenOrder, type OrderInput, type OrderPlan, type OrderResult, type Position } from './types';

export const BINANCE_URL = 'https://testnet.binance.vision';
export const SPOT_SYMBOLS = COINS.map(coin => `${coin}USDT`);
export const isSpotSymbol = (symbol: string) => SPOT_SYMBOLS.includes(symbol);
type Method = 'GET' | 'POST' | 'DELETE';
type Filter = { filterType: string } & Record<string, string | number | boolean>;
type ExchangeOrder = {
  orderId: number; symbol: string; side: OpenOrder['side']; origQty: string; price: string;
  type?: OrderInput['type']; status: string; executedQty: string; cummulativeQuoteQty: string;
};
export type HistoricalOrder = Omit<ExchangeOrder, 'type'> & { type: string; time: number };
export interface PriceHistory { closes: number[]; asOf: number | null; status: 'live' | 'cached' | 'unavailable' }

class BinanceError extends Error {
  constructor(readonly httpStatus: number, readonly code?: number) {
    super(`Binance Spot Testnet returned HTTP ${httpStatus}${code === undefined ? '' : ` (code ${code})`}.`);
  }
}

export function orderStep(market: Market, type: OrderInput['type']) {
  return type === 'MARKET' ? commonStep(market.stepSize, market.marketStepSize) : market.stepSize;
}

export function planOrder(input: OrderInput, market: Market): OrderPlan {
  if (market.status !== 'TRADING') throw new Error(`${market.symbol} is unavailable for trading.`);
  if (input.type !== 'MARKET' && input.type !== 'LIMIT') throw new Error('Choose a market or limit order.');
  if (input.side !== 'BUY' && input.side !== 'SELL') throw new Error('Choose Buy or Sell.');
  const qty = snap(input.qty, orderStep(market, input.type));
  const below = compare(qty, market.minQty) < 0 || compare(qty, 0) <= 0;
  const above = compare(qty, market.maxQty) > 0;
  const marketBound = input.type === 'MARKET' && (compare(qty, market.marketMinQty) < 0 ||
    (compare(market.marketMaxQty, 0) > 0 && compare(qty, market.marketMaxQty) > 0));
  if (below || above || marketBound) throw new Error(`${market.symbol} quantity is outside the exchange lot limits.`);
  const limitPrice = input.type === 'LIMIT' && input.limitPrice !== undefined
    ? snap(input.limitPrice, market.tickSize, input.side === 'BUY' ? 'down' : 'up') : undefined;
  if (input.type === 'LIMIT' && (!limitPrice || compare(limitPrice, 0) <= 0 || compare(limitPrice, market.minPrice) < 0 ||
    (compare(market.maxPrice, 0) > 0 && compare(limitPrice, market.maxPrice) > 0))) {
    throw new Error(`${market.symbol} limit price is outside the exchange price limits.`);
  }
  const value = multiply(qty, limitPrice ?? market.mark);
  if (compare(value, market.minNotional) < 0) throw new Error(`${market.symbol} minimum order value is ${Number(market.minNotional)} USDT.`);
  const riskPrice = limitPrice && compare(limitPrice, market.mark) > 0 ? limitPrice : market.mark;
  return { coin: input.coin, side: input.side, qty, type: input.type, limitPrice, mark: market.mark, notional: multiply(qty, riskPrice) };
}

function emptyBalance(): Balance { return { free: '0', locked: '0' }; }

export class BinanceClient {
  readonly configured: boolean;
  markets: Market[] = [];
  marketAt = 0;
  clockOffsetMs = 0;
  private clockSyncedAt = 0;
  private syncing?: Promise<void>;
  private refreshing?: Promise<Market[]>;
  private histories = new Map<string, { value: PriceHistory; refreshAt: number; pending?: Promise<PriceHistory> }>();

  constructor(
    private key = process.env.BINANCE_TESTNET_API_KEY,
    private secret = process.env.BINANCE_TESTNET_API_SECRET,
    private transport: typeof fetch = fetch,
  ) {
    this.configured = Boolean(key && secret);
  }

  private async request<T>(method: Method, path: string, params: Record<string, string> = {}, signed = false): Promise<T> {
    if (signed && !this.configured) throw new Error('Set the Binance Spot Testnet API key and secret.');
    for (let attempt = 0; ; attempt++) {
      const query = new URLSearchParams(params);
      if (signed) {
        await this.syncClock();
        query.set('recvWindow', '10000');
        query.set('timestamp', String(Date.now() + this.clockOffsetMs));
        query.set('signature', createHmac('sha256', this.secret!).update(query.toString()).digest('hex'));
      }
      const response = await this.transport(`${BINANCE_URL}/api/v3/${path}?${query}`, {
        method, redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: signed ? { 'X-MBX-APIKEY': this.key! } : {},
      });
      const payload = await response.json().catch(() => null);
      if (response.ok && payload !== null) return payload as T;
      if (signed && payload?.code === -1021 && attempt === 0) { this.clockSyncedAt = 0; continue; }
      throw new BinanceError(response.status, typeof payload?.code === 'number' ? payload.code : undefined);
    }
  }

  private syncClock() {
    if (this.syncing) return this.syncing;
    if (Date.now() - this.clockSyncedAt < 60_000) return;
    const start = Date.now();
    this.syncing = this.request<{ serverTime: number }>('GET', 'time').then(({ serverTime }) => {
      if (!Number.isSafeInteger(serverTime)) throw new Error('Binance server time is unavailable.');
      const end = Date.now();
      this.clockOffsetMs = Math.round(serverTime - (start + end) / 2);
      this.clockSyncedAt = end;
    }).finally(() => { this.syncing = undefined; });
    return this.syncing;
  }

  refreshMarkets(): Promise<Market[]> {
    this.refreshing ??= this.fetchMarkets().finally(() => { this.refreshing = undefined; });
    return this.refreshing;
  }

  priceHistory(symbol: string): Promise<PriceHistory> {
    if (!isSpotSymbol(symbol)) return Promise.reject(new Error('Choose a tracked symbol.'));
    let entry = this.histories.get(symbol);
    if (!entry) {
      entry = { value: { closes: [], asOf: null, status: 'unavailable' }, refreshAt: 0 };
      this.histories.set(symbol, entry);
    }
    const cache = entry;
    if (cache.pending) return cache.pending;
    if (Date.now() < cache.refreshAt) return Promise.resolve(cache.value);
    cache.pending = this.request<unknown[]>('GET', 'klines', { symbol, interval: '1h', limit: '24' }).then(rows => {
      const closes = rows.map(row => Array.isArray(row) ? Number(row[4]) : NaN);
      if (closes.length !== 24 || closes.some(close => !Number.isFinite(close) || close <= 0)) throw new Error('Hourly closes are unavailable.');
      cache.value = { closes, asOf: Date.now(), status: 'live' };
      cache.refreshAt = Date.now() + 30_000;
      return cache.value;
    }).catch(() => {
      cache.value = { ...cache.value, status: cache.value.closes.length ? 'cached' : 'unavailable' };
      cache.refreshAt = Date.now() + 10_000;
      return cache.value;
    }).finally(() => { cache.pending = undefined; });
    return cache.pending;
  }

  allOrders(symbol: string): Promise<HistoricalOrder[]> {
    if (!isSpotSymbol(symbol)) return Promise.reject(new Error('Choose a tracked symbol.'));
    return this.request<HistoricalOrder[]>('GET', 'allOrders', { symbol, limit: '100' }, true);
  }

  private async fetchMarkets() {
    const symbols = JSON.stringify(SPOT_SYMBOLS);
    const [exchange, prices] = await Promise.all([
      this.request<{ symbols: { symbol: string; status: string; filters: Filter[] }[] }>('GET', 'exchangeInfo', { symbols }),
      this.request<{ symbol: string; price: string }[]>('GET', 'ticker/price', { symbols }),
    ]);
    const markets = COINS.map(coin => {
      const symbol = `${coin}USDT`;
      const meta = exchange.symbols.find(row => row.symbol === symbol);
      const mark = prices.find(row => row.symbol === symbol)?.price;
      const lot = meta?.filters.find(f => f.filterType === 'LOT_SIZE');
      const marketLot = meta?.filters.find(f => f.filterType === 'MARKET_LOT_SIZE');
      const price = meta?.filters.find(f => f.filterType === 'PRICE_FILTER');
      const notional = meta?.filters.find(f => f.filterType === 'NOTIONAL' || f.filterType === 'MIN_NOTIONAL');
      const range = meta?.filters.find(f => f.filterType === 'PERCENT_PRICE_BY_SIDE' || f.filterType === 'PERCENT_PRICE');
      if (!meta || !mark || !lot || !price || !notional || compare(mark, 0) <= 0) throw new Error(`Missing live price or filters for ${symbol}.`);
      return {
        coin, symbol, mark, status: meta.status,
        stepSize: String(lot.stepSize), minQty: String(lot.minQty), maxQty: String(lot.maxQty),
        marketStepSize: String(marketLot?.stepSize ?? 0), marketMinQty: String(marketLot?.minQty ?? 0), marketMaxQty: String(marketLot?.maxQty ?? 0),
        tickSize: String(price.tickSize), minPrice: String(price.minPrice), maxPrice: String(price.maxPrice), minNotional: String(notional.minNotional),
        bidRange: range && { down: String(range.bidMultiplierDown ?? range.multiplierDown), up: String(range.bidMultiplierUp ?? range.multiplierUp), avgPriceMins: Number(range.avgPriceMins) },
      };
    });
    this.markets = markets;
    this.marketAt = Date.now();
    return markets;
  }

  market(coin: Coin): Market {
    const market = this.markets.find(row => row.coin === coin);
    if (!market) throw new Error('Choose a tracked Binance Spot Testnet market with a live price.');
    return market;
  }

  async account(): Promise<AccountState> {
    if (!this.configured) return { status: 'setup_required', equity: null, usdt: emptyBalance(), positions: [], openOrders: [] };
    const [account, orders, markets] = await Promise.all([
      this.request<{ balances: ({ asset: string } & Balance)[] }>('GET', 'account', {}, true),
      this.request<ExchangeOrder[]>('GET', 'openOrders', {}, true),
      this.refreshing ?? (this.markets.length && Date.now() - this.marketAt < 5000 ? this.markets : this.refreshMarkets()),
    ]);
    const balances = new Map(account.balances.map(({ asset, free, locked }) => [asset, { free, locked }]));
    const usdt = balances.get('USDT') ?? emptyBalance();
    let equity = add(usdt.free, usdt.locked);
    const positions: Position[] = [];
    for (const { coin, mark } of markets) {
      const balance = balances.get(coin) ?? emptyBalance();
      const qty = add(balance.free, balance.locked);
      if (qty === '0') continue;
      const value = multiply(qty, mark);
      equity = add(equity, value);
      positions.push({ coin, qty, ...balance, mark, valueUsd: Number(value) });
    }
    const openOrders = orders.flatMap(order => {
      const coin = markets.find(m => m.symbol === order.symbol)?.coin;
      return coin ? [{ orderId: order.orderId, symbol: order.symbol, coin, side: order.side, qty: order.origQty, price: order.price, status: order.status }] : [];
    });
    return { status: 'connected', equity: Number(equity), usdt, positions, openOrders };
  }

  private orderResult(coin: Coin, order: ExchangeOrder): OrderResult {
    const filled = compare(order.executedQty, 0) > 0;
    return { coin, symbol: order.symbol, status: order.status, orderId: order.orderId, executedQty: order.executedQty, type: order.type,
      avgFillPrice: filled && compare(order.cummulativeQuoteQty, 0) > 0 ? divide(order.cummulativeQuoteQty, order.executedQty) : undefined };
  }

  async placeOrder(input: OrderInput, cap = MAX_ORDER_NOTIONAL_USD): Promise<OrderResult> {
    if (!this.markets.length || Date.now() - this.marketAt >= 5000) await this.refreshMarkets();
    const market = this.market(input.coin);
    const order = planOrder(input, market);
    if (compare(order.notional, Math.min(cap, MAX_ORDER_NOTIONAL_USD)) > 0) throw new Error(`Order exceeds the $${Math.min(cap, MAX_ORDER_NOTIONAL_USD)} cap.`);
    if ('mark' in input && (order.qty !== input.qty || order.limitPrice !== input.limitPrice)) throw new Error('Exchange filters changed. Review a new draft.');
    const clientOrderId = `st-${randomUUID().replaceAll('-', '')}`;
    try {
      const result = await this.request<ExchangeOrder>('POST', 'order', {
        symbol: market.symbol, side: order.side, type: order.type, quantity: order.qty,
        newClientOrderId: clientOrderId, newOrderRespType: 'FULL',
        ...(order.limitPrice ? { timeInForce: 'GTC', price: order.limitPrice } : {}),
      }, true);
      return this.orderResult(input.coin, result);
    } catch (error) {
      return this.writeFailure(input.coin, market.symbol, error, { clientOrderId });
    }
  }

  async cancelOrder(coin: Coin, orderId: number): Promise<OrderResult> {
    if (!COINS.includes(coin) || !Number.isSafeInteger(orderId) || orderId < 0) throw new Error('Choose a tracked order.');
    const symbol = `${coin}USDT`;
    try {
      return this.orderResult(coin, await this.request<ExchangeOrder>('DELETE', 'order', { symbol, orderId: String(orderId) }, true));
    } catch (error) {
      return this.writeFailure(coin, symbol, error, { orderId });
    }
  }

  async sellHalf(coin: Coin, cap = MAX_ORDER_NOTIONAL_USD): Promise<OrderResult[]> {
    await this.refreshMarkets();
    const free = (await this.account()).positions.find(p => p.coin === coin)?.free ?? '0';
    const plans = this.planReduction(coin, free, '50', Math.min(cap, MAX_ORDER_NOTIONAL_USD));
    if (!plans.length) throw new Error('Half the free balance is below the exchange minimum.');
    const results: OrderResult[] = [];
    for (const plan of plans) {
      const result = await this.placeOrder(plan, Math.min(cap, MAX_ORDER_NOTIONAL_USD));
      results.push(result);
      if (result.status !== 'FILLED') break;
    }
    return results;
  }

  planReduction(coin: Coin, free: string, percent: string, cap: number) {
    const market = this.market(coin);
    const step = orderStep(market, 'MARKET');
    const qty = multiply(free, multiply(percent, '0.01'));
    const minQty = compare(market.minQty, market.marketMinQty) >= 0 ? market.minQty : market.marketMinQty;
    return splitSizeForCap(qty, step, minQty, market.mark, cap, market.minNotional)
      .map(qty => planOrder({ coin, side: 'SELL', type: 'MARKET', qty }, market));
  }

  async restingBuyPrice(coin: Coin) {
    const market = this.market(coin);
    const { symbol, bidRange } = market;
    const [book, average] = await Promise.all([
      this.request<{ askPrice: string }>('GET', 'ticker/bookTicker', { symbol }),
      bidRange?.avgPriceMins ? this.request<{ price: string }>('GET', 'avgPrice', { symbol }) : undefined,
    ]);
    const reference = average?.price ?? market.mark;
    const low = bidRange ? multiply(reference, bidRange.down) : market.minPrice;
    const high = bidRange ? multiply(reference, bidRange.up) : market.maxPrice;
    const desired = multiply(market.mark, '0.85');
    const inside = compare(desired, low) < 0 ? snap(low, market.tickSize, 'up') : snap(desired, market.tickSize);
    if (compare(inside, low) < 0 || compare(inside, high) > 0 || compare(inside, book.askPrice) >= 0) throw new Error('No resting buy price inside the live Binance price band.');
    return inside;
  }

  private writeFailure(coin: Coin, symbol: string, error: unknown, reference: { orderId?: number; clientOrderId?: string }): OrderResult {
    const rejected = error instanceof BinanceError && error.httpStatus >= 400 && error.httpStatus < 500 &&
      error.code !== undefined && ![-1006, -1007].includes(error.code);
    return { coin, symbol, ...reference, status: rejected ? 'REJECTED' : 'UNKNOWN',
      error: rejected ? error.message : 'Binance did not confirm the result. Look up the order before retrying.' };
  }
}
