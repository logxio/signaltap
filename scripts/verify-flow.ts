import 'dotenv/config';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BinanceClient, BINANCE_URL } from '../server/binance';
import type { Draft, Intent, Receipt, Signal } from '../server/types';

const port = Number(process.env.PORT || 8787);
const base = new URL(process.env.BACKEND_URL || `http://127.0.0.1:${port}`);
assert(['localhost', '127.0.0.1'].includes(base.hostname), 'Use a local SignalTap backend for verification.');
const api = new URL('/api/', base);
const report: {
  timestamp: string; endpoint: string; tests: string[]; voice?: { transcript: string; intent: Intent; provider: string };
  market?: Receipt; limit?: Receipt; cancellation?: Receipt; telegramEdit?: unknown; signal?: { messageId?: string; coin: string }; failure?: string;
} = { timestamp: new Date().toISOString(), endpoint: BINANCE_URL, tests: [] };
mkdirSync('artifacts', { recursive: true });
const save = () => writeFileSync('artifacts/flow-verification.json', JSON.stringify(report, (key, value) =>
  ['chatId', 'clientOrderId'].includes(key) ? undefined : value, 2) + '\n');
const client = new BinanceClient();
let backend: ChildProcess | undefined;
let token: string | undefined, restingId: number | undefined, source: Signal | undefined;

async function call<T>(path: string, body?: unknown, authorization?: string, headers: Record<string, string> = {}) {
  const raw = Buffer.isBuffer(body);
  const response = await fetch(new URL(path, api), {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(body === undefined ? {} : { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }),
      ...(authorization ? { Authorization: `Bearer ${authorization}` } : {}), ...headers },
    body: body === undefined ? undefined : raw ? new Uint8Array(body) : JSON.stringify(body),
    signal: AbortSignal.timeout(35_000),
  });
  return { status: response.status, data: await response.json() as T };
}
async function stage(text: string, signalId: string | null = null) {
  const { status, data } = await call<Draft>('drafts', { text, signalId }, token);
  assert.equal(status, 200, JSON.stringify(data));
  return data;
}
async function execute(draft: Draft) {
  const { status, data } = await call<Receipt>('execute', { draftToken: draft.token, physicalTapConfirmed: true }, token);
  assert.equal(status, 200, JSON.stringify(data));
  return data;
}
async function cancelResting() {
  if (restingId === undefined) return;
  if (!(await client.account()).openOrders.some(order => order.coin === 'ETH' && order.orderId === restingId)) { restingId = undefined; return; }
  const draft = await stage('cancel eth orders', source?.id);
  if (draft.cancellations.length !== 1 || draft.cancellations[0].orderId !== restingId) {
    // Never cancel another user's resting order in the verification account.
    const cleanup = await client.cancelOrder('ETH', restingId);
    assert.equal(cleanup.status, 'CANCELED');
    throw new Error('Other ETH orders are open. The verifier canceled only the order it created.');
  }
  report.cancellation = await execute(draft);
  save();
  assert.equal(report.cancellation.orders[0]?.orderId, restingId);
  assert.equal(report.cancellation.orders[0]?.status, 'CANCELED', JSON.stringify(report.cancellation));
  restingId = undefined;
}
function verifyTelegram(receipt: Receipt, buttons: string[], source?: Signal) {
  assert.equal(receipt.telegram.status, 'sent', JSON.stringify(receipt.telegram));
  assert.match(receipt.telegram.messageId ?? '', /^\d+$/);
  assert.equal(receipt.telegram.chatId, source?.chatId ?? process.env.TELEGRAM_CHAT_ID);
  assert.equal(receipt.telegram.replyToMessageId, source?.messageId);
  assert.deepEqual(receipt.telegram.buttons, buttons);
}
type AuditRow = { event: string; data: unknown };
const auditRows = async () => (await call<AuditRow[]>('logs', undefined, token)).data;
async function waitFor<T>(milliseconds: number, probe: () => Promise<T | undefined>) {
  const end = Date.now() + milliseconds;
  do {
    const result = await probe();
    if (result) return result;
    await delay(500);
  } while (Date.now() < end);
}
function fixtureInitData(user: number) {
  const fields = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: user }) });
  const key = createHmac('sha256', 'WebAppData').update(process.env.TELEGRAM_BOT_TOKEN!).digest();
  const check = [...fields].map(([name, value]) => `${name}=${value}`).join('\n');
  fields.set('hash', createHmac('sha256', key).update(check).digest('hex'));
  return fields.toString();
}

try {
  const health = await call<{ exchange?: string }>('health').catch(() => undefined);
  if (!health) {
    assert.equal(Number(base.port), port, 'Set PORT to the backend port if starting a new backend.');
    backend = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env: { ...process.env, STT_PROVIDER: 'local' }, stdio: 'ignore' });
  } else assert.equal(health.data?.exchange, 'binance-spot', 'The selected port is not running SignalTap.');
  let state;
  for (let i = 0; i < 70; i++) {
    state = (await call<{ marketStatus: string; account: { status: string }; telegramStatus: string; voiceStatus: string; infoUrl: string; pairingCode: string }>('state').catch(() => undefined))?.data;
    if (state?.marketStatus === 'connected' && state.account.status === 'connected' && state.telegramStatus === 'connected') break;
    await delay(250);
  }
  assert.equal(state?.infoUrl, BINANCE_URL);
  assert.equal(state?.marketStatus, 'connected');
  assert.equal(state?.account.status, 'connected');
  assert.equal(state?.telegramStatus, 'connected');
  assert.equal(state?.voiceStatus, 'configured');
  assert(state.pairingCode, 'Use a local companion origin to bootstrap pairing.');

  const preflight = (origin: string) => fetch(new URL('drafts', api), { method: 'OPTIONS', headers: {
    Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type',
  } });
  assert.equal((await preflight('https://example.com')).status, 403);
  assert.equal((await preflight(`http://localhost:${process.env.VITE_DEV_PORT || 5173}`)).status, 204);
  assert.equal((await call('state', undefined, undefined, { Origin: 'https://example.com' })).status, 403);
  assert.equal((await call('drafts', { text: 'reply In' })).status, 401);
  assert.equal((await call('logs')).status, 401);
  const pairing = await call<{ token: string }>('pair', { code: state.pairingCode });
  assert.equal(pairing.status, 200);
  token = pairing.data.token;
  const other = (await call<{ token: string }>('pair', { code: state.pairingCode })).data.token;
  const operator = Number(process.env.TELEGRAM_OPERATOR_ID);
  assert.equal((await call('mini/pair', { code: state.pairingCode, initData: fixtureInitData(operator + 1) })).status, 401);
  assert.equal((await call('mini/pair', { code: state.pairingCode, initData: 'unsigned' })).status, 401);
  assert.equal((await call('mini/pair', { code: state.pairingCode })).status, 200);
  const miniPair = await call<{ token: string }>('mini/pair', { code: state.pairingCode, initData: fixtureInitData(operator) });
  assert.equal(miniPair.status, 200);
  const miniToken = miniPair.data.token;
  assert.equal((await call('mini/logs', undefined, token)).status, 401);
  assert.equal((await call('logs', undefined, miniToken)).status, 401);
  assert.deepEqual((await call('mini/pairs', undefined, miniToken)).data, { symbols: ['ETHUSDT', 'BTCUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT'] });
  assert.equal((await call('mini/risk', { maxNotional: 501 }, miniToken)).status, 400);
  const stream = await fetch(new URL('mini/events', api), { headers: { Authorization: `Bearer ${miniToken}` }, signal: AbortSignal.timeout(10000) });
  const reader = stream.body!.getReader();
  assert.match(Buffer.from((await reader.read()).value!).toString(), /connected/);
  assert.deepEqual((await call('mini/risk', { maxNotional: 499 }, miniToken)).data, { maxNotional: 499, ceiling: 500 });
  assert.match(Buffer.from((await reader.read()).value!).toString(), /risk.updated/);
  await reader.cancel();
  assert.deepEqual((await call('mini/risk', { maxNotional: 500 }, miniToken)).data, { maxNotional: 500, ceiling: 500 });
  assert.equal((await call('mini/ledger')).status, 200);
  report.tests.push('Mini App signed operator fixture, local development pairing, scoped bearer, pair allowlist, cap and live audit stream');
  const probe = await stage('buy 0.01 eth');
  assert.equal((await call('execute', { draftToken: probe.token, physicalTapConfirmed: false }, token)).status, 400);
  assert.equal((await call('execute', { draftToken: probe.token, physicalTapConfirmed: true }, other)).status, 400);
  assert.equal((await call('drafts/cancel', { draftToken: probe.token }, token)).status, 200);
  assert.equal((await call('execute', { draftToken: probe.token, physicalTapConfirmed: true }, token)).status, 400);
  for (const text of ['buy 100 eth', 'buy 1 doge', 'long 0.01 eth 2x', 'buy 0.00001 eth']) {
    assert.equal((await call('drafts', { text }, token)).status, 400, text);
  }
  report.tests.push('companion origin, pairing, session ownership, physical tap, revoked token, $500 cap, coin allowlist, Spot 1x and minimum lot');

  const clip = mkdtempSync(join(tmpdir(), 'signaltap-voice-'));
  try {
    const aiff = join(clip, 'intent.aiff'), pcm = join(clip, 'intent.pcm');
    if (!process.env.SPOT_VOICE_PCM) {
      execFileSync('say', ['-v', 'Daniel', '-r', '155', '-o', aiff, 'Buy zero point zero five E T H and reply In.'], { stdio: 'ignore' });
      execFileSync('ffmpeg', ['-v', 'error', '-i', aiff, '-ac', '1', '-ar', '16000', '-f', 's16le', pcm], { stdio: 'ignore' });
    }
    const writes = async () => (await call<{ event: string }[]>('logs', undefined, token)).data.filter(row => row.event === 'execution.started').length;
    const priorWrites = await writes();
    const voice = await call<{ text: string; intent: Intent; provider: string }>('voice/transcribe', readFileSync(process.env.SPOT_VOICE_PCM || pcm), token);
    assert.equal(voice.status, 200, JSON.stringify(voice.data));
    const { intent, text, provider } = voice.data;
    assert.equal(provider, 'local', 'Run the backend with STT_PROVIDER=local.');
    assert(intent.action === 'trade' && intent.coin === 'ETH' && intent.side === 'BUY' && intent.type === 'MARKET' && intent.qty === '0.05', text);
    assert.match(intent.reply ?? '', /^in\.?$/i);
    report.voice = { transcript: text, intent, provider: 'whisper.cpp (local)' };
    assert(!('token' in voice.data));
    assert.equal(await writes(), priorWrites);
    report.tests.push('offline PCM transcription produces a Spot intent without an execution token');
  } finally { rmSync(clip, { recursive: true, force: true }); }
  save();

  await client.refreshMarkets();
  const price = await client.restingBuyPrice('ETH');
  assert(!(await client.account()).openOrders.some(order => order.coin === 'ETH'), 'Start with zero open ETH orders to verify cancel ETH orders safely.');
  source = await waitFor(Number(process.env.WAIT_TELEGRAM_SIGNAL_MS || 0), async () => {
    const signals = (await auditRows()).filter(row => row.event === 'signal.received').map(row => row.data as Signal);
    return signals.findLast(signal => signal.source === 'telegram' && signal.chatId === process.env.TELEGRAM_CHAT_ID &&
      signal.coin === 'ETH' && /^buy 0\.01 eth$/i.test(signal.text) && Date.now() - signal.timestamp < 900_000);
  });
  if (source) {
    report.signal = { messageId: source.messageId, coin: source.coin };
    report.tests.push('Telegram getUpdates captured the original group signal for the Glance Feed');
  }
  const market = await stage('buy 0.01 eth and reply SignalTap live verification: market buy', source?.id);
  report.market = await execute(market);
  save();
  assert.equal(report.market.orders[0]?.status, 'FILLED', JSON.stringify(report.market));
  assert(Number.isSafeInteger(report.market.orders[0].orderId) && Number(report.market.orders[0].executedQty) === 0.01);
  assert(Number(report.market.orders[0].avgFillPrice) > 0);
  verifyTelegram(report.market, ['Sell 50%', 'Audit Log'], source);
  assert.equal((await call('execute', { draftToken: market.token, physicalTapConfirmed: true }, token)).status, 400);
  report.tests.push('MARKET BUY filled 0.01 ETH; consumed tap token rejected on replay');

  const limit = await stage(`limit buy 0.01 eth at ${price} and reply SignalTap live verification: resting limit buy`, source?.id);
  report.limit = await execute(limit);
  restingId = ['NEW', 'PARTIALLY_FILLED'].includes(report.limit.orders[0]?.status) ? report.limit.orders[0].orderId : undefined;
  save();
  assert.equal(report.limit.orders[0]?.status, 'NEW', JSON.stringify(report.limit));
  assert(Number.isSafeInteger(restingId));
  verifyTelegram(report.limit, ['Cancel Order', 'Sell 50%', 'Audit Log'], source);
  const waitCancel = Number(process.env.WAIT_TELEGRAM_CANCEL_MS || 0);
  if (waitCancel) console.log(`Telegram message #${report.limit.telegram.messageId} · order #${restingId} NEW. Waiting for the operator's Cancel Order button.`);
  const cancellation = await waitFor(waitCancel, async () => {
    const logs = await auditRows();
    const receipt = logs.filter(row => row.event === 'execution.receipt').map(row => row.data as Receipt)
      .find(row => row.telegram?.messageId === report.limit!.telegram.messageId && row.orders.some(o => o.orderId === restingId && o.status === 'CANCELED'));
    if (!receipt) return;
    const edit = logs.filter(row => row.event === 'telegram.receipt_edited').map(row => row.data as {
      executionReceiptId: string; messageId: string; text: string; buttons: string[];
    }).find(row => row.executionReceiptId === receipt.id);
    if (edit) return { receipt, edit };
  });
  if (cancellation) {
    report.cancellation = cancellation.receipt;
    report.telegramEdit = cancellation.edit;
    restingId = undefined;
    assert.equal(cancellation.edit.messageId, report.limit.telegram.messageId);
    assert.match(cancellation.edit.text, /CANCELED/);
    assert.deepEqual(cancellation.edit.buttons, ['Sell 50%', 'Audit Log']);
    report.tests.push('Real Telegram operator callback canceled the exact resting order and edited the original receipt');
  } else {
    await cancelResting();
    if (report.cancellation) verifyTelegram(report.cancellation, ['Sell 50%', 'Audit Log'], source);
    report.tests.push('Companion tap canceled the exact resting order and Telegram returned a cancellation receipt');
  }
  assert.equal(report.cancellation?.orders[0]?.status, 'CANCELED');
  assert.equal(report.cancellation.orders[0].orderId, report.limit.orders[0].orderId);
  report.tests.push(`LIMIT BUY rested at ${price} USDT and its DELETE returned CANCELED`);
  report.tests.push('Telegram Bot API response confirmed receipt message IDs and inline keyboard labels');
} catch (error) {
  report.failure = error instanceof Error ? error.message : 'Verification interrupted.';
  process.exitCode = 1;
} finally {
  try { await cancelResting(); }
  catch (error) {
    report.failure = [report.failure, `Cleanup for order ${restingId}: ${String(error)}`].filter(Boolean).join('\n');
    process.exitCode = 1;
  }
  backend?.kill();
  save();
}
if (report.failure) console.error(report.failure);
else console.log(`Market #${report.market?.orders[0].orderId} FILLED · limit #${report.limit?.orders[0].orderId} CANCELED · Telegram #${report.market?.telegram.messageId}, #${report.limit?.telegram.messageId}, #${report.cancellation?.telegram.messageId}`);
