import 'dotenv/config';
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BinanceClient, BINANCE_URL } from '../server/binance';
import type { Draft, Intent, Receipt } from '../server/types';

const port = Number(process.env.PORT || 8787);
const base = new URL(process.env.BACKEND_URL || `http://127.0.0.1:${port}`);
assert(['localhost', '127.0.0.1'].includes(base.hostname), 'Use a local SignalTap backend for verification.');
const api = new URL('/api/', base);
const report: {
  timestamp: string; endpoint: string; tests: string[]; voice?: { transcript: string; intent: Intent; provider: string };
  market?: Receipt; limit?: Receipt; cancellation?: Receipt; discord?: unknown; failure?: string;
} = { timestamp: new Date().toISOString(), endpoint: BINANCE_URL, tests: [] };
mkdirSync('artifacts', { recursive: true });
const save = () => writeFileSync('artifacts/flow-verification.json', JSON.stringify(report, (key, value) => key === 'url' ? undefined : value, 2) + '\n');
const client = new BinanceClient();
let backend: ChildProcess | undefined;
let token: string | undefined, restingId: number | undefined;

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
async function stage(text: string) {
  const { status, data } = await call<Draft>('drafts', { text, signalId: null }, token);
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
  const draft = await stage('cancel eth orders');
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
async function discordProof(receipt: Receipt, expected: string) {
  assert.equal(receipt.discord.status, 'sent', JSON.stringify(receipt.discord));
  assert.match(receipt.discord.messageId ?? '', /^\d{17,20}$/);
  const channel = process.env.DISCORD_CHANNEL_ID;
  const botToken = process.env.DISCORD_BOT_TOKEN;
  assert(channel && botToken);
  const get = async (path: string) => {
    const r = await fetch(`https://discord.com/api/v10/${path}`, { headers: { Authorization: `Bot ${botToken}` }, signal: AbortSignal.timeout(10_000) });
    assert.equal(r.status, 200, 'Discord receipt readback failed.');
    return r.json();
  };
  const [message, channelInfo] = await Promise.all([get(`channels/${channel}/messages/${receipt.discord.messageId}`), get(`channels/${channel}`)]);
  const guild = await get(`guilds/${channelInfo.guild_id}`);
  assert.equal(message.id, receipt.discord.messageId);
  assert.equal(message.channel_id, channel);
  assert.equal(message.author.bot, true);
  assert.equal(message.content, expected);
  assert.equal(message.message_reference, undefined);
  assert.equal(message.embeds[0]?.title, 'SignalTap | Binance Spot Testnet');
  assert.match(message.embeds[0]?.description, new RegExp(String(receipt.orders[0].orderId)));
  assert.equal(message.components[0]?.type, 1);
  const buttons = message.components[0].components.map((b: { label: string; type: number; disabled?: boolean }) => ({ label: b.label, type: b.type, disabled: Boolean(b.disabled) }));
  assert.deepEqual(buttons, [
    { label: 'Cancel Order', type: 2, disabled: receipt.orders[0].status !== 'NEW' },
    { label: 'Sell 50%', type: 2, disabled: false },
    { label: 'Audit Log', type: 2, disabled: false },
  ]);
  return { server: guild.name, channel: channelInfo.name, messageId: message.id, embed: message.embeds[0].title, buttons };
}

try {
  const health = await call<{ exchange?: string }>('health').catch(() => undefined);
  if (!health) {
    assert.equal(Number(base.port), port, 'Set PORT to the backend port if starting a new backend.');
    backend = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env: { ...process.env, STT_PROVIDER: 'local' }, stdio: 'ignore' });
  } else assert.equal(health.data?.exchange, 'binance-spot', 'The selected port is not running SignalTap.');
  let state;
  for (let i = 0; i < 70; i++) {
    state = (await call<{ marketStatus: string; account: { status: string }; discordStatus: string; voiceStatus: string; infoUrl: string; pairingCode: string }>('state').catch(() => undefined))?.data;
    if (state?.marketStatus === 'connected' && state.account.status === 'connected' && state.discordStatus === 'connected') break;
    await delay(250);
  }
  assert.equal(state?.infoUrl, BINANCE_URL);
  assert.equal(state?.marketStatus, 'connected');
  assert.equal(state?.account.status, 'connected');
  assert.equal(state?.discordStatus, 'connected');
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
  const market = await stage('buy 0.01 eth and reply SignalTap live verification: market buy');
  report.market = await execute(market);
  save();
  assert.equal(report.market.orders[0]?.status, 'FILLED', JSON.stringify(report.market));
  assert(Number.isSafeInteger(report.market.orders[0].orderId) && Number(report.market.orders[0].executedQty) === 0.01);
  assert(Number(report.market.orders[0].avgFillPrice) > 0);
  assert.equal((await call('execute', { draftToken: market.token, physicalTapConfirmed: true }, token)).status, 400);
  report.tests.push('MARKET BUY filled 0.01 ETH; consumed tap token rejected on replay');

  const limit = await stage(`limit buy 0.01 eth at ${price} and reply SignalTap live verification: resting limit buy`);
  report.limit = await execute(limit);
  restingId = ['NEW', 'PARTIALLY_FILLED'].includes(report.limit.orders[0]?.status) ? report.limit.orders[0].orderId : undefined;
  save();
  assert.equal(report.limit.orders[0]?.status, 'NEW', JSON.stringify(report.limit));
  assert(Number.isSafeInteger(restingId));
  await cancelResting();
  assert.equal(report.cancellation?.orders[0]?.status, 'CANCELED');
  report.tests.push(`LIMIT BUY rested at ${price} USDT and its DELETE returned CANCELED`);
  report.discord = [
    await discordProof(report.market, 'SignalTap live verification: market buy'),
    await discordProof(report.limit, 'SignalTap live verification: resting limit buy'),
  ];
  report.tests.push('Discord REST readback verified direct rich embeds, zero source reference, and all three interactive buttons');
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
else console.log(`Market #${report.market?.orders[0].orderId} FILLED · limit #${report.limit?.orders[0].orderId} CANCELED · Discord #${report.market?.discord.messageId}`);
