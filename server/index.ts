import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { randomInt } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { HyperliquidClient, INFO_URL } from './hyperliquid';
import { RiskGuard } from './risk';
import { parseIntent, quickDrafts, signalFrom } from './intent';
import { DiscordAdapter } from './discord';
import { transcribe } from './voice';
import type { Draft, Receipt, Signal } from './types';
const app = express();
app.use(cors({ origin: '*', methods: ['GET', 'POST', 'OPTIONS'], allowedHeaders: ['Content-Type', 'Authorization'] }));
app.use(express.json({ limit: '16kb' }));
const risk = new RiskGuard(), hl = new HyperliquidClient();
let pairingCode = String(randomInt(100000, 1000000)), pairExpires = Date.now() + 600000;
const sessions = new Map<string, number>();
const signals: Signal[] = [], receipts: Receipt[] = [];
const logs: { id: number; timestamp: number; event: string; data: unknown }[] = [];
const clients = new Set<express.Response>();
mkdirSync('artifacts', { recursive: true });
function publish(event: string, data: unknown) { for (const client of clients) client.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }
function audit(event: string, data: unknown) {
  const row = { id: (logs.at(-1)?.id ?? 0) + 1, timestamp: Date.now(), event, data };
  logs.push(row); if (logs.length > 2000) logs.shift();
  appendFileSync('artifacts/audit.ndjson', JSON.stringify(row) + '\n'); publish('audit', row);
}
function acceptSignal(signal: Signal) { signals.unshift(signal); signals.splice(50); audit('signal.received', signal); publish('signal', signal); }
let executing = false;
async function execute(draft: Draft): Promise<Receipt> {
  if (executing) throw new Error('An execution is already in progress.');
  executing = true;
  const receipt: Receipt = { id: crypto.randomUUID(), timestamp: Date.now(), status: 'complete', orders: [], discord: { status: 'pending' } };
  try {
    if (draft.orders.length) {
      await hl.refreshMarkets();
      const refreshed = draft.orders.map(o => ({ ...o, mark: hl.markets.find(m => m.coin === o.coin)?.mark || NaN }));
      risk.validate(draft.intent, refreshed);
    }
    audit('execution.started', { receiptId: receipt.id, draft });
    for (const order of draft.orders) {
      try {
        const result = await hl.execute(order); receipt.orders.push(result);
        if (result.status === 'rejected' || result.status === 'unknown') break;
      } catch (error) {
        receipt.orders.push({ coin: order.coin, status: 'unknown', error: `${String(error)}. Query account orders before retrying.`, raw: null }); break;
      }
    }
    const successful = receipt.orders.filter(o => o.status === 'filled' || o.status === 'resting').length;
    const failed = receipt.orders.some(o => o.status === 'rejected' || o.status === 'unknown');
    receipt.status = failed ? successful ? 'partial' : 'rejected' : 'complete';
    // Only send the requested affirmative reply when every requested order succeeded.
    receipt.discord = await discord.receipt(draft.signal, failed ? undefined : draft.intent.reply, receipt);
    if ((draft.intent.reply || draft.signal?.messageId) && receipt.discord.status !== 'sent') receipt.status = successful ? 'partial' : 'rejected';
    audit('execution.receipt', receipt); receipts.unshift(receipt); receipts.splice(50); publish('receipt', receipt); return receipt;
  } finally { executing = false; }
}
const discord = new DiscordAdapter(acceptSignal, async (action, coin, orderId) => {
  if (action === 'cancel') { const result = await hl.cancel(coin, orderId); audit('order.cancel', { coin, orderId, result }); return result; }
  const intent = parseIntent(`close 50% ${coin}`);
  const draft = risk.issue(intent, await hl.plan(intent, risk.maxNotional));
  return execute(risk.consume(draft.token, true));
}, audit);
let marketError: string | null = null, accountError: string | null = null;
let account: Awaited<ReturnType<typeof hl.account>> = { status: hl.address ? 'connecting' : 'setup_required', address: hl.address || null, equity: null, positions: [], openOrders: [] };
function state() {
  if (Date.now() >= pairExpires) { pairingCode = String(randomInt(100000, 1000000)); pairExpires = Date.now() + 600000; }
  return { pairingCode, pairExpires, infoUrl: INFO_URL, network: 'testnet', marketStatus: marketError ? 'error' : hl.marketAt ? 'connected' : 'connecting', marketError, marketAt: hl.marketAt, markets: hl.markets, account, accountError, discordStatus: discord.status, voiceStatus: process.env.STT_ENDPOINT && process.env.STT_API_KEY ? 'configured' : 'setup_required', risk: { maxNotional: risk.maxNotional, maxLeverage: risk.maxLeverage }, signal: signals[0] ?? null, drafts: quickDrafts(signals[0], hl.markets.find(m => m.coin === (signals[0]?.coin || 'ETH'))?.mark, risk.maxLeverage), receipts };
}
let refreshing = false, consecutiveFailures = 0;
async function refresh() {
  if (refreshing) return; refreshing = true;
  try {
    const results = await Promise.allSettled([hl.refreshMarkets(), hl.account()]);
    if (results[0].status === 'fulfilled') marketError = null;
    else { marketError = String(results[0].reason); audit('market.error', { error: marketError }); }
    if (results[1].status === 'fulfilled') { account = results[1].value; accountError = null; }
    else { accountError = String(results[1].reason); audit('account.error', { error: accountError }); }
    consecutiveFailures = marketError || accountError ? consecutiveFailures + 1 : 0;
    publish('state', state());
  } finally { refreshing = false; }
}
app.get('/api/health', (_req, res) => res.json({ status: 'ok', network: 'testnet' }));
app.get('/api/state', (_req, res) => res.json(state()));
app.get('/api/logs', (_req, res) => res.json(logs));
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream'); res.setHeader('Cache-Control', 'no-cache'); res.setHeader('Connection', 'keep-alive'); res.flushHeaders();
  clients.add(res); res.write(`event: state\ndata: ${JSON.stringify(state())}\n\n`);
  const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15000);
  req.on('close', () => { clearInterval(heartbeat); clients.delete(res); });
});
app.post('/api/pair', (req, res) => {
  if (String(req.body.code) !== pairingCode || Date.now() >= pairExpires) { res.status(401).json({ error: 'Pairing code expired or incorrect.' }); return; }
  const token = crypto.randomUUID(); sessions.set(token, Date.now() + 86400000);
  res.json({ token });
});
app.use('/api', (req, res, next) => {
  const token = req.headers.authorization?.replace(/^Bearer /, '');
  if (!token || (sessions.get(token) ?? 0) <= Date.now()) { res.status(401).json({ error: 'Pair using the six-digit code before changing state.' }); return; }
  next();
});
app.post('/api/risk', (req, res) => { risk.configure(req.body.maxNotional, req.body.maxLeverage); audit('risk.updated', req.body); publish('state', state()); res.json(state().risk); });
app.post('/api/signals', (req, res) => { if (typeof req.body.text !== 'string' || !req.body.text.trim()) throw new Error('Signal text required.'); const signal = signalFrom(req.body.text, 'Developer', 'injection', 'developer'); acceptSignal(signal); res.json(signal); });
app.post('/api/drafts', async (req, res) => {
  const signal = signals.find(s => s.id === req.body.signalId) ?? signals[0];
  const intent = parseIntent(String(req.body.text ?? ''), signal?.coin);
  const draft = risk.issue(intent, await hl.plan(intent, risk.maxNotional), signal); audit('draft.created', draft); res.json(draft);
});
app.post('/api/drafts/cancel', (req, res) => { risk.revoke(String(req.body.draftToken)); audit('draft.cancelled', { draftToken: req.body.draftToken }); res.json({ cancelled: true }); });
app.post('/api/execute', async (req, res) => { const draft = risk.consume(String(req.body.draftToken), req.body.physicalTapConfirmed); res.json(await execute(draft)); });
app.post('/api/voice/transcribe', express.raw({ type: ['application/octet-stream', 'audio/pcm'], limit: '1mb' }), async (req, res) => {
  if (!Buffer.isBuffer(req.body)) throw new Error('Send raw 16kHz s16le PCM.');
  const text = await transcribe(req.body); const intent = parseIntent(text, signals[0]?.coin); audit('voice.transcribed', { text, intent }); res.json({ text, intent });
});
app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => { audit('request.error', { error: error.message }); res.status(400).json({ error: error.message }); });
const port = Number(process.env.PORT || 8787);
app.listen(port, '127.0.0.1', () => { console.log(`SignalTap backend http://127.0.0.1:${port} · Testnet · pair ${pairingCode}`); audit('server.started', { port, network: 'testnet' }); void tick(); void discord.start(); });
async function tick() { await refresh(); setTimeout(() => void tick(), Math.min(60000, 5000 * 2 ** Math.min(consecutiveFailures, 4))); }
