import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { randomInt, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { BinanceClient, BINANCE_URL, isSpotSymbol, planOrder } from './binance';
import { ledgerReader, publicRateLimit, ReceiptArchive } from './ledger';
import { RiskGuard } from './risk';
import { parseIntent, quickDrafts, signalFrom, voiceCommand } from './intent';
import { DiscordAdapter } from './discord';
import { transcribe, voiceProviderKind, voiceStatus } from './voice';
import { add, compare, multiply } from './precision';
import type { AccountState, DiscordRequest, Draft, Intent, OrderPlan, OrderResult, Receipt, Signal } from './types';

const port = Number(process.env.PORT || 8787);
const publicDemo = process.env.PUBLIC_DEMO === '1';
const webPort = Number(process.env.VITE_DEV_PORT || 5173);
const app = express();
const binance = new BinanceClient();
const auditPath = 'artifacts/audit.ndjson';
const archive = new ReceiptArchive();
const archiveReady = archive.load(auditPath).catch(() => {
  console.error('The local receipt archive could not be read.');
});
const ledger = ledgerReader(binance, async () => { await archiveReady; return archive.list(); });
const publicCors = cors({ origin: '*', methods: ['GET', 'HEAD', 'OPTIONS'] });
app.use('/api/public', publicCors);
app.get('/api/public/ledger', publicRateLimit(), async (_req, res) => {
  try { res.json(await ledger()); }
  catch { res.status(503).json({ error: 'The public ledger is unavailable.' }); }
});
app.get('/api/public/history/:symbol', publicRateLimit(), async (req, res) => {
  const { symbol } = req.params;
  if (typeof symbol !== 'string' || !isSpotSymbol(symbol)) { res.status(404).json({ error: 'Choose a tracked symbol.' }); return; }
  res.json(await binance.priceHistory(symbol));
});
const dist = resolve('dist');
app.get(/^\/ledger\/$/, (_req, res) => res.redirect(308, '/ledger'));
app.get('/ledger', (_req, res, next) => res.sendFile('index.html', { root: dist }, error => { if (error) next(error); }));
app.use(express.static(dist));
if (publicDemo) app.use((_req, res) => { res.sendStatus(404); });

const localOrigins = new Set([port, webPort].flatMap(port => [`http://localhost:${port}`, `http://127.0.0.1:${port}`]));
const allowedOrigin = (origin?: string) => !origin || localOrigins.has(origin) || origin === process.env.COMPANION_ORIGIN;
app.use((req, res, next) => {
  if (!allowedOrigin(req.headers.origin)) { res.status(403).json({ error: 'Companion origin is not allowed.' }); return; }
  next();
});
app.use(cors({ origin: true, methods: ['GET', 'POST', 'OPTIONS'], allowedHeaders: ['Content-Type', 'Authorization'] }));
app.use(express.json({ limit: '16kb' }));

const risk = new RiskGuard();
let pairingCode = String(randomInt(100000, 1000000)), pairExpires = Date.now() + 600000;
const sessions = new Map<string, number>();
const requests = new Map<string, DiscordRequest & { intent: Intent }>();
const signals: Signal[] = [];
const logs: { id: number; timestamp: number; event: string; data: unknown }[] = [];
const clients = new Set<express.Response>();
if (!publicDemo) mkdirSync('artifacts', { recursive: true });
function publish(event: string, data: unknown) {
  for (const client of clients) client.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
function audit(event: string, data: unknown) {
  const row = { id: (logs.at(-1)?.id ?? 0) + 1, timestamp: Date.now(), event, data };
  logs.push(row);
  if (logs.length > 2000) logs.shift();
  appendFileSync(auditPath, JSON.stringify(row) + '\n');
  void archiveReady.then(() => archive.read(row));
  publish('audit', row);
}
function acceptSignal(signal: Signal) {
  signals.unshift(signal);
  signals.splice(50);
  audit('signal.received', signal);
  publish('state', state());
}
const discord = new DiscordAdapter(acceptSignal, (action, coin, orderId) => {
  for (const [id, request] of requests) if (request.expiresAt <= Date.now()) requests.delete(id);
  const id = randomUUID(), expiresAt = Date.now() + 600000;
  const intent: Intent = action === 'cancel' ? { action: 'cancel', coin, orderId } : { action: 'close', coin, closePercent: '50' };
  const label = action === 'cancel' ? `Discord · Cancel ${coin} #${orderId}` : `Discord · Sell 50% ${coin}`;
  requests.set(id, { id, expiresAt, label, intent });
  publish('state', state());
  return id;
}, audit);

let marketError: string | null = null, accountError: string | null = null;
let account: AccountState = { status: binance.configured ? 'connecting' : 'setup_required', equity: null, usdt: { free: '0', locked: '0' }, positions: [], openOrders: [] };
function state(local = false) {
  if (Date.now() >= pairExpires) {
    pairingCode = String(randomInt(100000, 1000000));
    pairExpires = Date.now() + 600000;
    console.log(`SignalTap pairing code ${pairingCode}`);
  }
  return {
    ...(local ? { pairingCode } : {}), infoUrl: BINANCE_URL, network: 'testnet',
    marketStatus: marketError ? 'error' : binance.marketAt ? 'connected' : 'connecting',
    marketError, marketAt: binance.marketAt, markets: binance.markets, account, accountError,
    discordStatus: discord.status, voiceStatus: voiceStatus(), risk: { maxNotional: risk.maxNotional },
    signal: signals[0] ?? null, drafts: quickDrafts(signals[0], binance.markets.find(m => m.coin === (signals[0]?.coin ?? 'ETH'))?.mark),
    discordRequests: [...requests.values()].filter(r => r.expiresAt > Date.now()).map(({ id, label, expiresAt }) => ({ id, label, expiresAt })),
  };
}

let refreshing: Promise<void> | undefined, consecutiveFailures = 0;
function refresh() {
  refreshing ??= (async () => {
    const results = await Promise.allSettled([binance.refreshMarkets(), binance.account()]);
    marketError = results[0].status === 'fulfilled' ? null : String(results[0].reason);
    if (marketError) audit('market.error', { error: marketError });
    if (results[1].status === 'fulfilled') { account = results[1].value; accountError = null; }
    else { accountError = String(results[1].reason); audit('account.error', { error: accountError }); }
    consecutiveFailures = marketError || accountError ? consecutiveFailures + 1 : 0;
    publish('state', state());
  })().finally(() => { refreshing = undefined; });
  return refreshing;
}

async function createDraft(intent: Intent, session: string, signal?: Signal) {
  let orders: OrderPlan[] = [];
  let cancellations: AccountState['openOrders'] = [];
  if (intent.action === 'trade') {
    await binance.refreshMarkets();
    orders = [planOrder(intent, binance.market(intent.coin))];
  } else if (intent.action === 'cancel') {
    cancellations = (await binance.account()).openOrders.filter(o => o.coin === intent.coin && (intent.orderId === undefined || o.orderId === intent.orderId));
  } else if (intent.action === 'close' || intent.action === 'flatten') {
    await binance.refreshMarkets();
    orders = (await binance.account()).positions
      .filter(p => intent.action === 'flatten' || p.coin === intent.coin)
      .flatMap(p => binance.planReduction(p.coin, p.free, intent.action === 'close' ? intent.closePercent : '100', risk.maxNotional));
  }
  return risk.issue(intent, orders, cancellations, session, signal);
}
function checkFunds(orders: OrderPlan[], live: AccountState) {
  if (live.status !== 'connected') throw new Error('Connect the Binance Spot Testnet account.');
  const sells = new Map<string, string>();
  let buyCost = '0';
  for (const order of orders) {
    if (order.side === 'SELL') sells.set(order.coin, add(sells.get(order.coin) ?? '0', order.qty));
    else buyCost = add(buyCost, multiply(order.qty, order.limitPrice ?? order.mark));
  }
  if (compare(buyCost, live.usdt.free) > 0) throw new Error('Free USDT is below the order value.');
  for (const [coin, qty] of sells) {
    if (compare(qty, live.positions.find(p => p.coin === coin)?.free ?? '0') > 0) throw new Error(`Free ${coin} is below the reviewed sell quantity.`);
  }
}
let executing = false;
async function execute(draft: Draft): Promise<Receipt> {
  if (executing) throw new Error('An execution is already in progress.');
  executing = true;
  const receipt: Receipt = { id: randomUUID(), timestamp: Date.now(), status: 'complete', orders: [], discord: { status: 'pending' } };
  try {
    try {
      if (draft.orders.length) {
        await binance.refreshMarkets();
        const orders = draft.orders.map(order => planOrder(order, binance.market(order.coin)));
        if (orders.some((o, i) => o.qty !== draft.orders[i].qty || o.limitPrice !== draft.orders[i].limitPrice)) throw new Error('Exchange filters changed. Review a new draft.');
        checkFunds(orders, await binance.account());
        risk.revalidate({ ...draft, orders });
      }
      audit('execution.started', { receiptId: receipt.id, intent: draft.intent, orders: draft.orders, cancellations: draft.cancellations });
      for (const order of draft.orders) {
        const result = await binance.placeOrder(order, draft.cap);
        receipt.orders.push(result);
        if (result.status !== 'FILLED' && !(order.type === 'LIMIT' && ['NEW', 'PARTIALLY_FILLED'].includes(result.status))) break;
      }
      for (const target of draft.cancellations) {
        const result = await binance.cancelOrder(target.coin, target.orderId);
        receipt.orders.push(result);
        if (result.status !== 'CANCELED') break;
      }
    } catch (error) { receipt.error = error instanceof Error ? error.message : 'Execution interrupted.'; }
    const successful = (o: OrderResult) => ['FILLED', 'NEW', 'CANCELED'].includes(o.status);
    const failed = Boolean(receipt.error) || receipt.orders.length !== draft.orders.length + draft.cancellations.length || receipt.orders.some(o => !successful(o));
    const hasOrderOutcome = receipt.orders.some(o => successful(o) || Number(o.executedQty) > 0);
    receipt.status = failed ? hasOrderOutcome ? 'partial' : 'rejected' : 'complete';
    receipt.discord = await discord.postReceipt(draft.signal, failed ? undefined : draft.intent.reply, receipt);
    if (receipt.discord.status !== 'sent') receipt.status = hasOrderOutcome ? 'partial' : 'rejected';
    audit('execution.receipt', receipt);
    return receipt;
  } finally {
    executing = false;
    if (draft.orders.length || draft.cancellations.length) void refresh();
  }
}

function sessionFor(req: express.Request) {
  const token = req.headers.authorization?.replace(/^Bearer /, '');
  return token && (sessions.get(token) ?? 0) > Date.now() ? token : undefined;
}
function localCompanion(req: express.Request) {
  return localOrigins.has(`http://${req.headers.host}`) &&
    (!req.headers.origin || localOrigins.has(req.headers.origin)) && req.headers['sec-fetch-site'] !== 'cross-site';
}
app.get('/api/health', (_req, res) => res.json({ status: 'ok', network: 'testnet', exchange: 'binance-spot' }));
app.get('/api/state', (req, res) => {
  const local = localCompanion(req);
  if (!local && !sessionFor(req)) { res.status(401).json({ error: 'Pair the companion to read account state.' }); return; }
  res.json(state(local));
});
const pairAttempts = new Map<string, { count: number; expires: number }>();
app.post('/api/pair', (req, res) => {
  const address = req.ip ?? 'loopback';
  let attempts = pairAttempts.get(address);
  if (!attempts || attempts.expires <= Date.now()) {
    attempts = { count: 0, expires: Date.now() + 60_000 };
    pairAttempts.set(address, attempts);
  }
  if (attempts.count >= 10) { res.status(429).json({ error: 'Wait one minute before pairing again.' }); return; }
  if (String(req.body.code) !== pairingCode || Date.now() >= pairExpires) {
    attempts.count++;
    res.status(401).json({ error: 'Pairing code expired or incorrect.' }); return;
  }
  const token = randomUUID(), now = Date.now();
  for (const [id, expires] of sessions) if (expires <= now) sessions.delete(id);
  sessions.set(token, now + 86400000);
  res.json({ token });
});
app.use('/api', (req, res, next) => {
  const session = sessionFor(req);
  if (!session) { res.status(401).json({ error: 'Pair using the six-digit code.' }); return; }
  res.locals.session = session;
  next();
});
app.get('/api/logs', (_req, res) => res.json(logs));
app.get('/api/events', (_req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.flushHeaders();
  clients.add(res);
  res.write(`event: state\ndata: ${JSON.stringify(state())}\n\n`);
  const heartbeat = setInterval(() => {
    if ((sessions.get(res.locals.session) ?? 0) <= Date.now()) res.end();
    else res.write(': heartbeat\n\n');
  }, 15000);
  res.on('close', () => { clearInterval(heartbeat); clients.delete(res); });
});
app.post('/api/risk', (req, res) => {
  if (executing) throw new Error('Wait for the current execution before changing the cap.');
  risk.configure(req.body.maxNotional);
  audit('risk.updated', state().risk);
  publish('state', state());
  res.json(state().risk);
});
app.post('/api/signals', (req, res) => {
  if (typeof req.body.text !== 'string' || !req.body.text.trim()) throw new Error('Enter a signal.');
  const signal = signalFrom(req.body.text, 'Developer', 'injection', 'developer');
  acceptSignal(signal);
  res.json(signal);
});
app.post('/api/drafts', async (req, res) => {
  const { requestId, signalId, text } = req.body;
  const signal = signalId === null ? undefined : signalId === undefined ? signals[0] : signals.find(s => s.id === signalId);
  const request = requestId === undefined ? undefined : requests.get(requestId);
  if (requestId !== undefined && (!request || request.expiresAt <= Date.now())) throw new Error('Discord request expired.');
  const intent = request?.intent ?? parseIntent(String(text ?? ''), signal?.coin);
  const draft = await createDraft(intent, res.locals.session, request ? undefined : signal);
  if (request && !requests.delete(request.id)) {
    risk.revoke(draft.token, res.locals.session);
    throw new Error('Discord request is already under review.');
  }
  audit('draft.created', { intent, orders: draft.orders, cancellations: draft.cancellations, expiresAt: draft.expiresAt });
  if (request) publish('state', state());
  res.json(draft);
});
app.post('/api/drafts/cancel', (req, res) => {
  risk.revoke(String(req.body.draftToken), res.locals.session);
  audit('draft.cancelled', {});
  res.json({ cancelled: true });
});
app.post('/api/execute', async (req, res) => {
  if (executing) throw new Error('An execution is already in progress.');
  const draft = risk.consume(String(req.body.draftToken), req.body.physicalTapConfirmed, res.locals.session);
  res.json(await execute(draft));
});
app.post('/api/voice/transcribe', express.raw({ type: ['application/octet-stream', 'audio/pcm'], limit: '1mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body)) throw new Error('Send raw 16kHz s16le PCM.');
  const text = await transcribe(req.body);
  const command = voiceCommand(text);
  const intent = parseIntent(command, signals[0]?.coin);
  const provider = voiceProviderKind();
  audit('voice.transcribed', { text, intent, provider });
  res.json({ text, command, intent, provider });
});
app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  audit('request.error', { error: error.message });
  res.status(400).json({ error: error.message });
});
app.listen(port, publicDemo ? '0.0.0.0' : '127.0.0.1', () => {
  if (publicDemo) { console.log(`SignalTap browser demo and ledger on port ${port}`); return; }
  console.log(`SignalTap backend http://127.0.0.1:${port} · Binance Spot Testnet · pair ${pairingCode}`);
  audit('server.started', { port, network: 'testnet' });
  void tick();
  void discord.start();
});
async function tick() {
  await refresh();
  setTimeout(() => void tick(), Math.min(60000, 5000 * 2 ** Math.min(consecutiveFailures, 4)));
}
