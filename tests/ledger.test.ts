import test from 'node:test';
import assert from 'node:assert/strict';
import { BINANCE_URL, BinanceClient, SPOT_SYMBOLS, type HistoricalOrder } from '../server/binance';
import { ledgerReader, publicRateLimit, ReceiptArchive } from '../server/ledger';
import type { Request, Response } from 'express';

const order = { orderId: 12, symbol: 'ETHUSDT', side: 'BUY', type: 'LIMIT', price: '2000',
  origQty: '0.01', executedQty: '0', status: 'NEW', time: 1000, cummulativeQuoteQty: '0' } satisfies HistoricalOrder;
const publicFields = ['orderId', 'symbol', 'side', 'type', 'price', 'executedQty', 'status', 'time', 'receiptRef'].sort();

function localArchive() {
  const archive = new ReceiptArchive();
  archive.read({ event: 'execution.started', data: { receiptId: 'private-reference', orders: [{ coin: 'ETH', side: 'BUY', type: 'LIMIT', limitPrice: '2000' }], cancellations: [] } });
  archive.read({ event: 'execution.receipt', data: { id: 'private-reference', timestamp: 1000,
    orders: [{ coin: 'ETH', symbol: 'ETHUSDT', orderId: 12, status: 'NEW', executedQty: '0', clientOrderId: 'private-client-id' }],
    telegram: { messageId: 'private-message-id', url: 'private-link' }, token: 'private-token' } });
  archive.read({ event: 'execution.started', data: { receiptId: 'cancel-reference', orders: [],
    cancellations: [{ coin: 'ETH', symbol: 'ETHUSDT', orderId: 12, side: 'BUY', price: '2000' }] } });
  archive.read({ event: 'execution.receipt', data: { id: 'cancel-reference', timestamp: 1100,
    orders: [{ coin: 'ETH', symbol: 'ETHUSDT', orderId: 12, status: 'CANCELED', executedQty: '0' }] } });
  return archive;
}

test('ledger projects only public fields and joins the latest audit receipt by symbol and order ID', async () => {
  const archive = localArchive();
  const get = ledgerReader({
    allOrders: async symbol => [
      { ...order, symbol, status: symbol === 'ETHUSDT' ? 'CANCELED' : 'NEW', apiKey: 'private-key', secret: 'private-secret' },
      { ...order, symbol, orderId: 13, status: 'private-token' },
    ],
  }, async () => archive.list());
  const ledger = await get();
  assert.equal(ledger.status, 'live');
  assert.equal(ledger.orders.length, SPOT_SYMBOLS.length);
  for (const row of ledger.orders) assert.deepEqual(Object.keys(row).sort(), publicFields);
  assert(ledger.orders.every(row => row.symbol === 'ETHUSDT' ? /^[a-f0-9]{16}$/.test(row.receiptRef!) : row.receiptRef === null));
  assert.equal(ledger.orders.find(row => row.symbol === 'ETHUSDT')?.status, 'CANCELED');
  assert(!JSON.stringify(ledger).includes('private-'));
});

test('ledger coalesces exchange reads and retains audited receipts across upstream outages', async () => {
  const archive = localArchive();
  let calls = 0, clock = 1000;
  const get = ledgerReader({ allOrders: async () => {
    calls++;
    if (clock > 1000) throw new Error('upstream details');
    return [];
  } }, async () => archive.list(), () => clock);
  const [one, two] = await Promise.all([get(), get()]);
  assert.deepEqual(one, two);
  assert.equal(calls, SPOT_SYMBOLS.length);
  assert.equal((await get()).status, 'live');
  assert.equal(calls, SPOT_SYMBOLS.length);
  clock += 20_000;
  const fallback = await get();
  assert.equal(fallback.status, 'audit');
  assert.equal(fallback.asOf, 1000);
  assert.deepEqual(fallback.orders, archive.list());
  assert.equal(calls, 2 * SPOT_SYMBOLS.length);
});

test('an audited cancellation invalidates cached and in-flight open orders', async () => {
  let audited: ReturnType<ReceiptArchive['list']> = [];
  let inFlight: Promise<HistoricalOrder[]> | undefined;
  const get = ledgerReader({ allOrders: async symbol => {
    if (symbol !== order.symbol) return [];
    const snapshot = inFlight;
    inFlight = undefined;
    if (snapshot) return snapshot;
    if (audited.length) throw new Error('ETH history temporarily unavailable');
    return [order];
  } }, async () => audited);
  assert.equal((await get()).orders[0].status, 'NEW');
  let resolveOldSnapshot!: (orders: HistoricalOrder[]) => void;
  inFlight = new Promise(resolve => { resolveOldSnapshot = resolve; });
  get.invalidate([order.symbol]);
  const publicRead = get();
  audited = localArchive().list();
  get.invalidate([order.symbol]);
  resolveOldSnapshot([order]);
  const { orders: [canceled], status } = await publicRead;
  assert.equal(status, 'partial');
  assert.equal(canceled.status, 'CANCELED');
  assert.equal(canceled.time, order.time);
  assert.equal(canceled.receiptRef, audited[0].receiptRef);
});

test('allOrders signs only whitelisted server-side queries', async t => {
  const sent: { url: URL; options: RequestInit }[] = [];
  t.mock.method(globalThis, 'fetch', async (raw: string, options: RequestInit) => {
    const url = new URL(raw);
    sent.push({ url, options });
    return Response.json(url.pathname.endsWith('/time') ? { serverTime: Date.now() } : [order]);
  });
  const binance = new BinanceClient('test-key', 'test-secret');
  await assert.rejects(binance.allOrders('INVALID'));
  assert.equal(sent.length, 0);
  assert.deepEqual(await binance.allOrders('ETHUSDT'), [order]);
  const { url, options } = sent[1];
  assert.equal(url.origin, BINANCE_URL);
  assert.equal(url.pathname, '/api/v3/allOrders');
  assert.equal(url.searchParams.get('symbol'), 'ETHUSDT');
  assert.match(url.searchParams.get('signature')!, /^[a-f0-9]{64}$/);
  assert.deepEqual(options.headers, { 'X-MBX-APIKEY': 'test-key' });
});

test('public ledger limits each address, sends Retry-After and opens a new window', () => {
  let clock = 1000, nextCalls = 0, status = 200;
  const headers = new Map<string, string>();
  const limiter = publicRateLimit(() => clock, 2, 60_000);
  const response = {
    set(name: string, value: string) { headers.set(name, value); return this; },
    status(value: number) { status = value; return this; },
    json() { return this; },
  } as unknown as Response;
  const hit = (ip: string) => limiter({ ip } as Request, response, () => { nextCalls++; });
  hit('one'); hit('one'); hit('one');
  assert.equal(nextCalls, 2);
  assert.equal(status, 429);
  assert.equal(headers.get('Retry-After'), '60');
  assert.equal(headers.get('Cache-Control'), 'no-store');
  hit('two');
  clock += 60_000;
  hit('one');
  assert.equal(nextCalls, 4);
});
