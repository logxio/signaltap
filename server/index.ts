import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { randomInt, randomUUID } from 'node:crypto';
import { appendFileSync, createReadStream, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { BinanceClient, BINANCE_URL, isSpotSymbol, SPOT_SYMBOLS } from './binance';
import { ledgerReader, publicRateLimit, ReceiptArchive } from './ledger';
import { MAX_ORDER_NOTIONAL_USD, RiskGuard } from './risk';
import { parseIntent, quickDrafts, signalFrom, voiceCommand } from './intent';
import { TelegramAdapter } from './telegram';
import { telegramWebAppUser } from './mini-app';
import { Execution } from './execution';
import { transcribe, voiceProviderKind, voiceStatus } from './voice';
import type { AccountState, Receipt, Signal } from './types';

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
app.use('/api/mini/ledger', publicCors);
app.get(['/api/public/ledger', '/api/mini/ledger'], publicRateLimit(), async (_req, res) => {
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
const miniOrigin = process.env.TELEGRAM_PUBLIC_URL ? new URL(process.env.TELEGRAM_PUBLIC_URL).origin : undefined;
const allowedOrigin = (origin?: string) => !origin || localOrigins.has(origin) || origin === process.env.COMPANION_ORIGIN || origin === miniOrigin;
app.use((req, res, next) => {
  if (!allowedOrigin(req.headers.origin)) { res.status(403).json({ error: 'Companion origin is not allowed.' }); return; }
  next();
});
app.use(cors({ origin: true, methods: ['GET', 'POST', 'OPTIONS'], allowedHeaders: ['Content-Type', 'Authorization'] }));
app.use(express.json({ limit: '16kb' }));

const risk = new RiskGuard();
let pairingCode = String(randomInt(100000, 1000000)), pairExpires = Date.now() + 600000;
const sessions = new Map<string, { expires: number; scope: 'companion' | 'mini' }>();
const signals: Signal[] = [];
const logs: { id: number; timestamp: number; event: string; data: unknown }[] = [];
const clients = new Map<express.Response, boolean>();
if (!publicDemo) mkdirSync('artifacts', { recursive: true });
function publish(event: string, data: unknown) {
  for (const [client, mini] of clients) if (!mini || event === 'audit') client.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
function audit(event: string, data: unknown) {
  const row = { id: (logs.at(-1)?.id ?? 0) + 1, timestamp: Date.now(), event, data };
  logs.push(row);
  if (logs.length > 2000) logs.shift();
  appendFileSync(auditPath, JSON.stringify(row) + '\n');
  void archiveReady.then(() => {
    archive.read(row);
    if (event === 'execution.receipt') {
      const orders = (data as Receipt).orders.filter(order => order.orderId !== undefined && !order.error);
      ledger.invalidate(orders.map(order => order.symbol));
    }
  });
  publish('audit', row);
}
function acceptSignal(signal: Signal) {
  signals.unshift(signal);
  signals.splice(50);
  audit('signal.received', signal);
  publish('state', state());
}
const telegram: TelegramAdapter = new TelegramAdapter(acceptSignal, (action, source) => execution.telegram(action.kind === 'cancel'
  ? { action: 'cancel', coin: action.coin, orderId: action.orderId }
  : { action: 'close', coin: action.coin, closePercent: '50' }, source), audit, undefined, undefined, ledger);
const execution: Execution = new Execution(binance, risk, audit, (signal, text, receipt) => telegram.postReceipt(signal, text, receipt), () => void refresh());

async function startTelegram() {
  // Use the last recorded migration for the configured chat after a restart.
  const input = createReadStream(auditPath, { encoding: 'utf8' });
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (!line.includes('"telegram.chat_migrated"')) continue;
    try {
      const row = JSON.parse(line);
      if (row.event === 'telegram.chat_migrated' && row.data?.configuredChat === process.env.TELEGRAM_CHAT_ID) {
        telegram.restoreChat(row.data?.chatId);
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  await telegram.start();
}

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
    telegramStatus: telegram.status, voiceStatus: voiceStatus(), risk: { maxNotional: risk.maxNotional },
    signal: signals[0] ?? null, drafts: quickDrafts(signals[0], binance.markets.find(m => m.coin === (signals[0]?.coin ?? 'ETH'))?.mark),
  };
}

let refreshing: Promise<void> | undefined, consecutiveFailures = 0;
function refresh() {
  refreshing ??= (async () => {
    const snapshotStartedAt = Date.now();
    const results = await Promise.allSettled([binance.refreshMarkets(), binance.account()]);
    marketError = results[0].status === 'fulfilled' ? null : String(results[0].reason);
    if (marketError) audit('market.error', { error: marketError });
    if (results[1].status === 'fulfilled') {
      account = results[1].value;
      accountError = null;
      if (account.status === 'connected' && !execution.busy) void telegram.reconcileOrders(account.openOrders, snapshotStartedAt);
    }
    else { accountError = String(results[1].reason); audit('account.error', { error: accountError }); }
    consecutiveFailures = marketError || accountError ? consecutiveFailures + 1 : 0;
    publish('state', state());
  })().finally(() => { refreshing = undefined; });
  return refreshing;
}

function sessionFor(req: express.Request, scope: 'companion' | 'mini' = 'companion') {
  const token = req.headers.authorization?.match(/^Bearer ([^ ]+)$/)?.[1];
  const session = token ? sessions.get(token) : undefined;
  return session?.scope === scope && session.expires > Date.now() ? token : undefined;
}
function localCompanion(req: express.Request) {
  return localOrigins.has(`http://${req.headers.host}`) &&
    !req.headers['cf-connecting-ip'] && (!req.headers.origin || localOrigins.has(req.headers.origin)) &&
    req.headers['sec-fetch-site'] !== 'cross-site';
}
app.get('/api/health', (_req, res) => res.json({ status: 'ok', network: 'testnet', exchange: 'binance-spot' }));
app.get('/api/state', (req, res) => {
  const local = localCompanion(req);
  if (!local && !sessionFor(req)) { res.status(401).json({ error: 'Pair the companion to read account state.' }); return; }
  res.set('Cache-Control', 'no-store').json(state(local));
});
const pairAttempts = new Map<string, { count: number; expires: number }>();
function pair(req: express.Request, res: express.Response, scope: 'companion' | 'mini') {
  const address = req.ip ?? 'loopback';
  let attempts = pairAttempts.get(address);
  if (!attempts || attempts.expires <= Date.now()) {
    attempts = { count: 0, expires: Date.now() + 60_000 };
    pairAttempts.set(address, attempts);
  }
  if (attempts.count >= 10) { res.status(429).json({ error: 'Wait one minute before pairing again.' }); return; }
  const code = req.body?.code;
  const initData = req.body?.initData;
  if (scope === 'mini' && (initData !== undefined || !localCompanion(req) || miniOrigin || process.env.NODE_ENV === 'production')) {
    const user = telegramWebAppUser(initData, process.env.TELEGRAM_BOT_TOKEN);
    if (user === undefined || String(user) !== process.env.TELEGRAM_OPERATOR_ID) {
      attempts.count++;
      res.status(401).json({ error: 'Open SignalTap in Telegram with the configured operator account.' }); return;
    }
  }
  if (String(code) !== pairingCode || Date.now() >= pairExpires) {
    attempts.count++;
    res.status(401).json({ error: 'Pairing code expired or incorrect.' }); return;
  }
  const token = randomUUID(), now = Date.now();
  for (const [id, session] of sessions) if (session.expires <= now) sessions.delete(id);
  sessions.set(token, { scope, expires: now + (scope === 'mini' ? 3600000 : 86400000) });
  res.set('Cache-Control', 'no-store').json({ token });
}
app.post('/api/pair', (req, res) => pair(req, res, 'companion'));
app.post('/api/mini/pair', (req, res) => pair(req, res, 'mini'));
app.use('/api', (req, res, next) => {
  const scope = req.path.startsWith('/mini/') ? 'mini' : 'companion';
  const session = sessionFor(req, scope);
  if (!session) { res.status(401).json({ error: 'Pair using the six-digit code.' }); return; }
  res.locals.session = session;
  res.set('Cache-Control', 'no-store');
  next();
});
app.get(['/api/logs', '/api/mini/logs'], (_req, res) => res.json(logs));
app.get('/api/mini/pairs', (_req, res) => res.json({ symbols: SPOT_SYMBOLS }));
app.get('/api/mini/risk', (_req, res) => res.json({ maxNotional: risk.maxNotional, ceiling: MAX_ORDER_NOTIONAL_USD }));
app.get(['/api/events', '/api/mini/events'], (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const mini = req.path.startsWith('/api/mini/');
  clients.set(res, mini);
  if (!mini) res.write(`event: state\ndata: ${JSON.stringify(state())}\n\n`);
  else res.write(': connected\n\n');
  const heartbeat = setInterval(() => {
    if ((sessions.get(res.locals.session)?.expires ?? 0) <= Date.now()) res.end();
    else res.write(': heartbeat\n\n');
  }, 15000);
  res.on('close', () => { clearInterval(heartbeat); clients.delete(res); });
});
app.post(['/api/risk', '/api/mini/risk'], (req, res) => {
  if (execution.busy) throw new Error('Wait for the current execution before changing the cap.');
  risk.configure(req.body.maxNotional);
  audit('risk.updated', state().risk);
  publish('state', state());
  res.json({ maxNotional: risk.maxNotional, ceiling: MAX_ORDER_NOTIONAL_USD });
});
app.post('/api/signals', (req, res) => {
  if (typeof req.body.text !== 'string' || !req.body.text.trim()) throw new Error('Enter a signal.');
  const signal = signalFrom(req.body.text, 'Developer', 'injection', 'developer');
  acceptSignal(signal);
  res.json(signal);
});
app.post('/api/drafts', async (req, res) => {
  const { signalId, text } = req.body;
  const signal = signalId === null ? undefined : signalId === undefined ? signals[0] : signals.find(s => s.id === signalId);
  const intent = parseIntent(String(text ?? ''), signal?.coin);
  const draft = await execution.draft(intent, res.locals.session, signal);
  audit('draft.created', { intent, orders: draft.orders, cancellations: draft.cancellations, expiresAt: draft.expiresAt });
  res.json(draft);
});
app.post('/api/drafts/cancel', (req, res) => {
  risk.revoke(String(req.body.draftToken), res.locals.session);
  audit('draft.cancelled', {});
  res.json({ cancelled: true });
});
app.post('/api/execute', async (req, res) => {
  if (execution.busy) throw new Error('An execution is already in progress.');
  const draft = risk.consume(String(req.body.draftToken), req.body.physicalTapConfirmed, res.locals.session);
  res.json(await execution.run(draft));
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
  void startTelegram().catch(() => {
    telegram.status = 'error';
    audit('telegram.start_error', { error: 'Telegram could not restore the chat configuration.' });
  });
});
async function tick() {
  await refresh();
  setTimeout(() => void tick(), Math.min(60000, 5000 * 2 ** Math.min(consecutiveFailures, 4)));
}
