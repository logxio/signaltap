import 'dotenv/config';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { BinanceClient, BINANCE_URL } from '../server/binance';
import { parseIntent } from '../server/intent';
import type { PublicLedger } from '../server/ledger';
import type { Draft, Receipt, Signal } from '../server/types';

const text = process.argv[2]?.trim();
assert(text, 'Pass the Telegram signal text after /signal@signaltap_g2_bot.');
const intent = parseIntent(text);
assert(intent.action === 'trade' && intent.coin === 'ETH' && intent.side === 'BUY' &&
  intent.type === 'LIMIT' && intent.qty === '0.01', 'Use a 0.01 ETH limit buy for this verification.');
const chat = process.env.TELEGRAM_CHAT_ID;
assert(chat, 'Configure the Telegram signal group.');
const local = `http://127.0.0.1:${process.env.PORT || 8788}`;
const site = new URL(process.env.TELEGRAM_PUBLIC_URL || 'https://signaltap.yansu.me').origin;
const client = new BinanceClient();
const output = 'artifacts/live-e2e-verification.json';
const report = {
  startedAt: new Date().toISOString(), exchange: BINANCE_URL, ledger: new URL('/api/public/ledger', site).href,
  status: 'awaiting_signal',
  signal: undefined as { messageId: string; source: 'telegram' } | undefined,
  order: undefined as { orderId: number; initialStatus: string; symbol: string; price: string; quantity: string } | undefined,
  telegram: undefined as { messageId: string; replyToMessageId: string; initialButtons: string[]; editedButtons?: string[] } | undefined,
  cancellation: undefined as { approvedBy: string; exchangeStatus: string; executedQty: string; editedMessageId: string } | undefined,
  publicLedger: undefined as { initialStatus: string; finalStatus?: string; exchangeReadStatus?: string; httpStatus: number } | undefined,
  cleanupStatus: undefined as string | undefined,
  finishedAt: undefined as string | undefined,
};

let session = '';
let restingId: number | undefined;
function save() { writeFileSync(output, JSON.stringify(report, null, 2) + '\n'); }
async function api<T>(path: string, body?: unknown) {
  const response = await fetch(`${local}/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(session ? { Authorization: `Bearer ${session}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(35_000),
  });
  assert(response.ok, `Local ${path} HTTP ${response.status}`);
  return await response.json() as T;
}
async function waitFor<T>(label: string, seconds: number, read: () => Promise<T | undefined>) {
  const deadline = Date.now() + 1000 * seconds;
  do {
    const result = await read();
    if (result !== undefined) return result;
    await delay(1000);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${label}.`);
}
type Audit = { event: string; data: unknown };
const logs = () => api<Audit[]>('logs');
function events<T>(rows: Audit[], event: string) {
  return rows.filter(row => row.event === event).map(row => row.data as T);
}
async function publicOrder(orderId: number, status: string) {
  const response = await fetch(report.ledger, { cache: 'no-store', signal: AbortSignal.timeout(12_000) });
  assert(response.ok, `Public ledger HTTP ${response.status}`);
  const ledger = await response.json() as PublicLedger;
  if (ledger.status === 'live' && ledger.orders.some(order => order.symbol === 'ETHUSDT' && order.orderId === orderId &&
      order.status === status && order.receiptRef)) return response.status;
}

try {
  const state = await api<{ pairingCode: string; telegramStatus: string }>('state');
  assert.equal(state.telegramStatus, 'connected');
  assert.match(state.pairingCode, /^\d{6}$/);
  session = (await api<{ token: string }>('pair', { code: state.pairingCode })).token;
  console.log('Waiting for the exact Telegram group signal.');
  const signal = await waitFor('the Telegram signal', 600, async () => {
    const rows = await logs();
    const replied = new Set(events<Receipt>(rows, 'execution.receipt').filter(receipt => receipt.telegram.chatId === chat)
      .map(receipt => receipt.telegram.replyToMessageId));
    return events<Signal>(rows, 'signal.received').findLast(row => row.source === 'telegram' && row.chatId === chat &&
      row.text === text && row.messageId && Date.now() - row.timestamp < 600_000 && !replied.has(row.messageId));
  });
  const messageId = signal.messageId!;
  report.signal = { messageId, source: 'telegram' };
  report.status = 'placing_limit';
  save();

  const draft = await api<Draft>('drafts', { text: signal.text, signalId: signal.id });
  assert.equal(draft.orders.length, 1);
  assert.equal(draft.cancellations.length, 0);
  assert.equal(draft.orders[0].qty, intent.qty);
  const receipt = await api<Receipt>('execute', { draftToken: draft.token, physicalTapConfirmed: true });
  const [order] = receipt.orders;
  if (order && ['NEW', 'PARTIALLY_FILLED'].includes(order.status)) restingId = order.orderId;
  assert.equal(receipt.orders.length, 1);
  assert.equal(order?.status, 'NEW');
  assert(Number.isSafeInteger(order.orderId));
  const orderId = order.orderId!;
  report.order = { orderId, initialStatus: order.status, symbol: order.symbol, price: draft.orders[0].limitPrice!, quantity: intent.qty };
  const telegram = receipt.telegram;
  assert.equal(telegram.status, 'sent');
  assert.equal(telegram.chatId, chat);
  assert.equal(telegram.replyToMessageId, messageId);
  assert(telegram.messageId && telegram.buttons && telegram.buttons.includes('Cancel Order'));
  const telegramReport: NonNullable<typeof report.telegram> = {
    messageId: telegram.messageId, replyToMessageId: messageId, initialButtons: telegram.buttons,
  };
  report.telegram = telegramReport;
  report.status = 'awaiting_operator_cancel';
  save();
  console.log(`Telegram message #${telegram.messageId} · ETHUSDT order #${orderId} NEW · use Cancel Order.`);
  // A fast operator can cancel before the first public read. The initial status comes from the signed POST response.
  const initialHttp = await publicOrder(orderId, 'NEW');
  if (initialHttp) report.publicLedger = { initialStatus: 'NEW', httpStatus: initialHttp };

  const result = await waitFor('the Telegram callback and message edit', 610, async () => {
    const rows = await logs();
    const cancellation = events<Receipt>(rows, 'execution.receipt').find(row => row.telegram.status === 'callback' &&
      row.telegram.messageId === telegram.messageId && row.orders.some(result => result.orderId === orderId && result.status === 'CANCELED'));
    if (!cancellation) return;
    restingId = undefined;
    const start = events<{ receiptId: string; approval: string }>(rows, 'execution.started').find(row => row.receiptId === cancellation.id);
    const edited = events<{ messageId: string; executionReceiptId: string; text: string; buttons: string[] }>(rows, 'telegram.receipt_edited')
      .find(row => row.executionReceiptId === cancellation.id);
    if (start && edited) return { start, edited };
  });
  assert.equal(result.start.approval, 'telegram_operator');
  assert.equal(result.edited.messageId, telegram.messageId);
  assert.match(result.edited.text, new RegExp(`CANCELED[^\n]*#${orderId}`));
  assert(!result.edited.buttons.includes('Cancel Order'));
  telegramReport.editedButtons = result.edited.buttons;
  const exchange = (await client.allOrders('ETHUSDT')).find(row => row.orderId === orderId);
  assert.equal(exchange?.status, 'CANCELED');
  assert.equal(Number(exchange?.executedQty), 0);
  report.cancellation = { approvedBy: result.start.approval, exchangeStatus: exchange.status, executedQty: exchange.executedQty,
    editedMessageId: result.edited.messageId };
  const finalHttp = await waitFor('the public CANCELED row', 35, () => publicOrder(orderId, 'CANCELED'));
  report.publicLedger = { initialStatus: initialHttp ? 'NEW' : 'not_observed', finalStatus: 'CANCELED', exchangeReadStatus: 'live', httpStatus: finalHttp };
  report.status = 'passed';
  console.log(`Confirmed order #${orderId} CANCELED and Telegram message #${telegram.messageId} edited.`);
} catch (error) {
  console.error(`${report.status}: ${error instanceof Error ? error.message.split('\n')[0] : 'Verification interrupted.'}`);
  process.exitCode = 1;
} finally {
  try {
    if (restingId !== undefined) {
      const exchange = (await client.allOrders('ETHUSDT')).find(order => order.orderId === restingId);
      report.cleanupStatus = exchange && ['NEW', 'PARTIALLY_FILLED'].includes(exchange.status)
        ? (await client.cancelOrder('ETH', restingId)).status : exchange?.status;
      console.log(`Cleanup for order #${restingId}: ${report.cleanupStatus ?? 'unknown'}.`);
    }
  } finally {
    report.finishedAt = new Date().toISOString();
    save();
  }
}
