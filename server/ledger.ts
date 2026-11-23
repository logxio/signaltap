import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Request, Response } from 'express';
import { isSpotSymbol, SPOT_SYMBOLS, type BinanceClient, type HistoricalOrder } from './binance';
import { compare, divide } from './precision';
import type { OpenOrder, OrderPlan, Receipt } from './types';

export type LedgerOrder = Pick<HistoricalOrder, 'orderId' | 'symbol' | 'side' | 'type' | 'price' | 'executedQty' | 'status' | 'time'> & {
  receiptRef: string | null;
};
export interface PublicLedger {
  network: 'Binance Spot Testnet';
  status: 'live' | 'partial' | 'audit' | 'unavailable';
  asOf: number | null;
  orders: LedgerOrder[];
}

interface AuditRow { event: string; data: unknown }
interface Started { receiptId: string; orders: OrderPlan[]; cancellations: OpenOrder[] }
const identity = ({ symbol, orderId }: Pick<LedgerOrder, 'symbol' | 'orderId'>) => `${symbol}:${orderId}`;
const validDecimal = (value: unknown): value is string => typeof value === 'string' && /^\d{1,24}(?:\.\d{1,24})?$/.test(value);
const knownType = /^(?:LIMIT|MARKET|STOP_LOSS|STOP_LOSS_LIMIT|TAKE_PROFIT|TAKE_PROFIT_LIMIT|LIMIT_MAKER)$/;
const knownStatus = /^(?:NEW|PENDING_NEW|PARTIALLY_FILLED|FILLED|CANCELED|PENDING_CANCEL|REJECTED|EXPIRED|EXPIRED_IN_MATCH)$/;

function project(order: LedgerOrder): LedgerOrder | undefined {
  const { orderId, symbol, side, type, price, executedQty, status, time, receiptRef } = order;
  if (!Number.isSafeInteger(orderId) || orderId < 0 || typeof symbol !== 'string' || !isSpotSymbol(symbol) ||
      (side !== 'BUY' && side !== 'SELL') || typeof type !== 'string' || !knownType.test(type) ||
      !validDecimal(price) || !validDecimal(executedQty) || typeof status !== 'string' || !knownStatus.test(status) ||
      !Number.isSafeInteger(time) || time <= 0 || time > 8.64e15) return;
  return { orderId, symbol, side, type, price, executedQty, status, time, receiptRef };
}

function exchangeOrder(order: HistoricalOrder, symbol: string): LedgerOrder | undefined {
  if (order?.symbol !== symbol) return;
  const price = order.type === 'MARKET' && validDecimal(order.executedQty) && validDecimal(order.cummulativeQuoteQty) &&
    compare(order.executedQty, 0) > 0 && compare(order.cummulativeQuoteQty, 0) > 0
    ? divide(order.cummulativeQuoteQty, order.executedQty) : order.price;
  return project({ ...order, price, receiptRef: null });
}

export class ReceiptArchive {
  private started = new Map<string, Started>();
  private orders = new Map<string, LedgerOrder>();

  read(row: AuditRow) {
    if (!row?.data || typeof row.data !== 'object') return;
    if (row.event === 'execution.started') {
      const start = row.data as Started;
      if (typeof start.receiptId === 'string' && Array.isArray(start.orders) && Array.isArray(start.cancellations)) {
        this.started.set(start.receiptId, start);
        if (this.started.size > 128) this.started.delete(this.started.keys().next().value!);
      }
    }
    if (row.event !== 'execution.receipt') return;
    const receipt = row.data as Receipt;
    if (typeof receipt.id !== 'string' || !Array.isArray(receipt.orders)) return;
    const start = this.started.get(receipt.id);
    this.started.delete(receipt.id);
    const ref = createHash('sha256').update(receipt.id).digest('hex').slice(0, 16);
    receipt.orders.forEach((order, index) => {
      if (!order || order.orderId === undefined || order.error || order.executedQty === undefined) return;
      const key = identity({ orderId: order.orderId, symbol: order.symbol });
      const prior = this.orders.get(key);
      const cancellation = start?.cancellations.find(target => target?.symbol === order.symbol && target.orderId === order.orderId);
      const plan = start?.orders[index];
      const placed = plan?.coin === order.coin ? plan : undefined;
      const side = cancellation?.side ?? placed?.side ?? prior?.side;
      const type = (cancellation ? prior?.type : placed?.type) ?? prior?.type;
      if (!side || !type) return;
      const row = project({
        orderId: order.orderId, symbol: order.symbol, side, type,
        price: order.avgFillPrice ?? cancellation?.price ?? placed?.limitPrice ?? prior?.price ?? '0',
        executedQty: order.executedQty, status: order.status, time: prior?.time ?? receipt.timestamp, receiptRef: ref,
      });
      if (!row) return;
      this.orders.delete(key);
      this.orders.set(key, row);
      if (this.orders.size > 500) this.orders.delete(this.orders.keys().next().value!);
    });
  }

  async load(path: string) {
    const input = createReadStream(path, { encoding: 'utf8' });
    try {
      for await (const line of createInterface({ input, crlfDelay: Infinity })) {
        try { this.read(JSON.parse(line)); }
        catch (error) { if (!(error instanceof SyntaxError)) throw error; }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  list() { return [...this.orders.values()]; }
}

export function ledgerReader(binance: Pick<BinanceClient, 'allOrders'>, archive: () => Promise<LedgerOrder[]>, now = Date.now) {
  const exchange = new Map<string, LedgerOrder[]>();
  let refreshAt = 0;
  let asOf: number | null = null;
  let liveCount = 0;
  let revision = 0;
  let pending: Promise<void> | undefined;

  async function refresh() {
    const startedRevision = revision;
    const results = await Promise.allSettled(SPOT_SYMBOLS.map(async symbol => {
      const orders = (await binance.allOrders(symbol)).flatMap(order => exchangeOrder(order, symbol) ?? []);
      return { symbol, orders };
    }));
    // A write can complete while an older allOrders snapshot is in flight.
    if (startedRevision !== revision) return;
    for (const result of results) {
      if (result.status === 'fulfilled') exchange.set(result.value.symbol, result.value.orders);
    }
    liveCount = results.filter(result => result.status === 'fulfilled').length;
    if (liveCount > 0) asOf = now();
    refreshAt = now() + (liveCount ? 20_000 : 10_000);
  }

  const read = async (): Promise<PublicLedger> => {
    while (now() >= refreshAt) {
      pending ??= refresh().finally(() => { pending = undefined; });
      await pending;
    }
    const audited = new Map((await archive()).map(order => [identity(order), order]));
    const merged = new Map(audited);
    for (const orders of exchange.values()) {
      for (const order of orders) {
        const key = identity(order);
        const local = audited.get(key);
        merged.set(key, { ...order, receiptRef: local?.receiptRef ?? null });
      }
    }
    return {
      network: 'Binance Spot Testnet',
      status: liveCount === SPOT_SYMBOLS.length ? 'live' : liveCount ? 'partial' : merged.size ? 'audit' : 'unavailable',
      asOf,
      orders: [...merged.values()].sort((a, b) => b.time - a.time || b.orderId - a.orderId).slice(0, 100),
    };
  };
  return Object.assign(read, {
    invalidate(symbols: string[]) {
      if (symbols.length === 0) return;
      for (const symbol of symbols) exchange.delete(symbol);
      refreshAt = 0;
      revision++;
    },
  });
}

export function publicRateLimit(now = Date.now, limit = 30, period = 60_000) {
  let resetAt = 0;
  const counts = new Map<string, number>();
  return (req: Request, res: Response, next: () => void) => {
    const time = now();
    if (time >= resetAt) { resetAt = time + period; counts.clear(); }
    const address = req.ip ?? 'unknown';
    const count = counts.get(address) ?? 0;
    res.set('Cache-Control', 'no-store');
    if (count >= limit || (count === 0 && counts.size >= 4096)) {
      res.set('Retry-After', String(Math.ceil((resetAt - time) / 1000)));
      res.status(429).json({ error: 'Ledger request limit reached.' });
      return;
    }
    counts.set(address, count + 1);
    next();
  };
}
