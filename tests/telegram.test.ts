import assert from 'node:assert/strict';
import test from 'node:test';
import { BinanceClient, SPOT_SYMBOLS } from '../server/binance';
import { Execution } from '../server/execution';
import { quickDrafts } from '../server/intent';
import { RiskGuard } from '../server/risk';
import { TelegramAdapter, TelegramApi } from '../server/telegram';
import type { Receipt, Signal, TelegramReceipt } from '../server/types';

const config = { token: 'dummy-bot-secret', username: 'signal_bot', chatId: '-123', operatorId: '321', publicUrl: 'https://example.test/' };
const group = { id: -123, type: 'group', title: 'Alpha' };
const operator = { id: 321, first_name: 'Operator' };
const marketReceipt: Receipt = {
  id: 'market', timestamp: 1, status: 'complete',
  orders: [{ coin: 'ETH', type: 'MARKET', symbol: 'ETHUSDT', status: 'FILLED', orderId: 43, executedQty: '0.01' }], telegram: { status: 'pending' },
};
const limitReceipt: Receipt = {
  ...marketReceipt, id: 'limit', orders: [{ ...marketReceipt.orders[0], type: 'LIMIT', status: 'NEW', orderId: 48 }],
};
type Payload = {
  chat_id?: string | number; offset?: number; message_id?: number; message_thread_id?: number; text?: string;
  reply_parameters?: { message_id: number; allow_sending_without_reply: boolean };
  reply_markup?: { inline_keyboard: { text: string; callback_data?: string; url?: string }[][] };
};
function transport() {
  const calls: { method: string; data: Payload }[] = [];
  const updates: unknown[] = [];
  let error: { code: number; to?: number } | undefined;
  const request: typeof fetch = async (input, options) => {
    const method = new URL(String(input)).pathname.split('/').at(-1)!;
    const data = JSON.parse(String(options?.body)) as Payload;
    calls.push({ method, data });
    if (method === 'getUpdates') return Response.json({ ok: true, result: updates.splice(0) });
    if (method === 'sendMessage' && error) {
      const { code, to } = error;
      error = undefined;
      return Response.json({ ok: false, error_code: code, parameters: { migrate_to_chat_id: to } });
    }
    return Response.json({
      ok: true, result: { ...data, message_id: data.message_id ?? 20 + calls.length, chat: { ...group, id: Number(data.chat_id) },
        reply_to_message: data.reply_parameters && { message_id: data.reply_parameters.message_id } },
    });
  };
  return { calls, updates, request, migrateOnSend: (to: number) => { error = { code: 400, to }; } };
}
function harness() {
  const bot = transport(), signals: Signal[] = [], audits: { event: string; data: unknown }[] = [];
  const audit = (event: string, data: unknown) => audits.push({ event, data });
  return { bot, signals, audits, audit };
}
const received = (update_id: number, text: string, extra = {}) => ({
  update_id, message: { message_id: update_id, chat: group, from: operator, date: 10, text, ...extra },
});
test('polling deduplicates by update offset and accepts group, channel and operator private signals', async () => {
  const { bot, signals, audit } = harness();
  const adapter = new TelegramAdapter(signal => signals.push(signal), async () => limitReceipt, audit, config, bot.request);
  bot.updates.push(
    received(7, '/signal@signal_bot buy 0.01 ETH'),
    received(8, '/signal@other_bot buy 0.01 ETH'),
    received(9, 'buy 2 XRP', { chat: { id: 321, type: 'private' } }),
    received(10, 'buy 1 BNB', { chat: { id: 111, type: 'private' }, from: { id: 111 } }),
    received(11, 'buy 1 ETH', { chat: { id: -888, type: 'group' } }),
    received(12, 'buy 1 BTC', { from: { ...operator, is_bot: true } }),
    { update_id: 13, channel_post: { message_id: 1, chat: { ...group, type: 'channel' }, text: 'SOL bearish' } },
    received(14, 'watching untracked assets'),
    received(15, 'buy 0.01 BTCUSDT and reply ETH'),
  );
  await adapter.pollOnce();
  bot.updates.push(received(15, 'buy 1 ETH'), received(16, 'watching BNB'));
  await adapter.pollOnce();
  assert.equal(bot.calls[1].data.offset, 16);
  assert.deepEqual(signals.map(({ coin, bias }) => [coin, bias]), [['ETH', 'long'], ['XRP', 'long'], ['SOL', 'short'], ['BTC', 'long'], ['BNB', 'watch']]);
  assert.equal(quickDrafts(signals[0])[0], 'buy 0.01 ETH');
  assert.equal(signals[0].timestamp, 10_000);
});
test('group migration changes the accepted chat and receipt destination and keeps topic reply anchors', async () => {
  const { bot, signals, audit, audits } = harness();
  const adapter = new TelegramAdapter(signal => signals.push(signal), async () => limitReceipt, audit, config, bot.request);
  bot.updates.push(
    received(1, '', { migrate_to_chat_id: -1000000000123 }),
    received(2, 'buy 0.01 ETH'),
    received(3, '/signal buy 0.01 ETH', { chat: { ...group, id: -1000000000123, type: 'supergroup' }, is_topic_message: true, message_thread_id: 11 }),
  );
  await adapter.pollOnce();
  assert.deepEqual(signals.map(signal => signal.chatId), ['-1000000000123']);
  const sent = await adapter.postReceipt(signals[0], 'In', limitReceipt);
  assert.equal(sent.replyToMessageId, '3');
  assert.equal(bot.calls[1].data.message_thread_id, 11);
  assert.deepEqual(bot.calls[1].data.reply_parameters, { message_id: 3, allow_sending_without_reply: true });
  assert.deepEqual(audits[0], { event: 'telegram.chat_migrated', data: { configuredChat: '-123', chatId: '-1000000000123' } });
});
test('migration from the new group and Telegram migration errors both preserve routing', async () => {
  const { bot, signals, audit } = harness();
  const adapter = new TelegramAdapter(signal => signals.push(signal), async () => limitReceipt, audit, config, bot.request);
  bot.migrateOnSend(-1000000000123);
  const sent = await adapter.postReceipt(undefined, undefined, limitReceipt);
  assert.equal(sent.chatId, '-1000000000123');
  assert.deepEqual(bot.calls.map(call => call.data.chat_id), ['-123', '-1000000000123']);
  const restarted = new TelegramAdapter(signal => signals.push(signal), async () => limitReceipt, audit, config, bot.request);
  bot.updates.push(
    received(10, '', { chat: { ...group, id: -1000000000123, type: 'supergroup' }, migrate_from_chat_id: -123 }),
    received(11, 'sell 0.01 ETH', { chat: { ...group, id: -1000000000123, type: 'supergroup' } }),
  );
  await restarted.pollOnce();
  assert.equal(signals[0].chatId, '-1000000000123');
});
test('Telegram receipt keyboards offer cancellation for resting limit orders only', async () => {
  const { bot, audit } = harness();
  const adapter = new TelegramAdapter(() => {}, async () => limitReceipt, audit, config, bot.request);
  const market = await adapter.postReceipt(undefined, undefined, marketReceipt);
  const limit = await adapter.postReceipt(undefined, undefined, limitReceipt);
  const canceled = await adapter.postReceipt(undefined, undefined, {
    ...limitReceipt, orders: [{ ...limitReceipt.orders[0], status: 'CANCELED' }],
  });
  assert.deepEqual(market.buttons, ['Sell 50%', 'Audit Log']);
  assert.deepEqual(limit.buttons, ['Cancel Order', 'Sell 50%', 'Audit Log']);
  assert.deepEqual(canceled.buttons, ['Sell 50%', 'Audit Log']);
  assert.equal(bot.calls[0].data.reply_markup?.inline_keyboard[0][1].url, 'https://example.test/ledger');
  assert.match(bot.calls[0].data.text!, /ETHUSDT · FILLED · #43/);
  assert(bot.calls[1].data.reply_markup!.inline_keyboard[0][0].callback_data!.length < 64);
});
test('operator callback executes a signed Binance DELETE and sells half of free ETH once', async () => {
  const { bot, audit, audits } = harness();
  const requests: { method?: string; path: string; query: URLSearchParams }[] = [];
  let orderStatus = 'NEW';
  const ethLimit = { orderId: 48, symbol: 'ETHUSDT', side: 'BUY', origQty: '0.01', price: '1500',
    status: 'NEW', executedQty: '0', cummulativeQuoteQty: '0', type: 'LIMIT' };
  const filters = [
    { filterType: 'LOT_SIZE', stepSize: '0.0001', minQty: '0.0001', maxQty: '10' },
    { filterType: 'PRICE_FILTER', tickSize: '0.01', minPrice: '0.01', maxPrice: '1000000' },
    { filterType: 'MIN_NOTIONAL', minNotional: '5' },
  ];
  const exchange: typeof fetch = async (input, init) => {
    const url = new URL(String(input)), path = url.pathname.split('/').at(-1)!;
    requests.push({ method: init?.method, path, query: url.searchParams });
    if (path === 'time') return Response.json({ serverTime: Date.now() });
    if (path === 'exchangeInfo') return Response.json({ symbols: SPOT_SYMBOLS.map(symbol => ({ symbol, status: 'TRADING', filters })) });
    if (path === 'price') return Response.json(SPOT_SYMBOLS.map(symbol => ({ symbol, price: '2000' })));
    assert.match(url.searchParams.get('signature') ?? '', /^[a-f0-9]{64}$/);
    if (path === 'account') return Response.json({ balances: [{ asset: 'ETH', free: '0.06', locked: '0.04' }] });
    if (path === 'openOrders') return Response.json(orderStatus === 'NEW' ? [ethLimit] : []);
    if (init?.method === 'DELETE') {
      orderStatus = 'CANCELED';
      return Response.json({ ...ethLimit, status: orderStatus });
    }
    return Response.json({ ...ethLimit, orderId: 49, side: 'SELL', status: 'FILLED', type: 'MARKET', executedQty: '0.03' });
  };
  const source = (_signal: Signal | undefined, _text: string | undefined, _receipt: Receipt) => Promise.resolve<TelegramReceipt>({ status: 'sent' });
  const execution = new Execution(new BinanceClient('fake-key', 'fake-secret', exchange), new RiskGuard(), audit, source, () => {});
  const adapter = new TelegramAdapter(() => {}, (action, receipt) => execution.telegram(action.kind === 'cancel'
    ? { action: 'cancel', coin: action.coin, orderId: action.orderId }
    : { action: 'close', coin: action.coin, closePercent: '50' }, receipt), audit, config, bot.request);
  const sent = await adapter.postReceipt(undefined, undefined, limitReceipt);
  const [cancel, sell] = bot.calls[0].data.reply_markup!.inline_keyboard[0];
  const callback = (update_id: number, data: string | undefined, id = 321, messageId = Number(sent.messageId)) => ({
    update_id, callback_query: { id: String(update_id), from: { id }, data, message: { chat: group, message_id: messageId } },
  });
  bot.updates.push(callback(1, cancel.callback_data, 13), callback(2, cancel.callback_data, 321, 999));
  await adapter.pollOnce();
  assert.equal(requests.length, 0);
  assert.match(bot.calls[2].data.text!, /Only the configured operator/);
  bot.updates.push(callback(3, cancel.callback_data), callback(4, cancel.callback_data), callback(5, sell.callback_data), callback(6, sell.callback_data));
  await adapter.pollOnce();
  const writes = requests.filter(row => row.path === 'order');
  assert.deepEqual(writes.map(row => [row.method, row.query.get('symbol')]), [['DELETE', 'ETHUSDT'], ['POST', 'ETHUSDT']]);
  assert.equal(writes[0].query.get('orderId'), '48');
  assert.equal(writes[1].query.get('side'), 'SELL');
  assert.equal(writes[1].query.get('type'), 'MARKET');
  assert.equal(writes[1].query.get('quantity'), '0.03');
  const edits = bot.calls.filter(call => call.method === 'editMessageText');
  assert.match(edits[0].data.text!, /ETHUSDT · CANCELED · #48/);
  assert.deepEqual(edits[0].data.reply_markup!.inline_keyboard[0].map(button => button.text), ['Sell 50%', 'Audit Log']);
  assert.match(edits[1].data.text!, /ETHUSDT · FILLED · #49/);
  assert.deepEqual(edits[1].data.reply_markup!.inline_keyboard[0].map(button => button.text), ['Audit Log']);
  assert.equal(edits[0].data.message_id, Number(sent.messageId));
  assert.equal(audits.filter(row => row.event === 'execution.receipt').length, 2);
});
test('Telegram network failures never expose the URL or token in errors', async () => {
  const api = new TelegramApi(config.token, async input => { throw new Error(String(input)); });
  await assert.rejects(api.call('getMe'), { message: 'Telegram getMe did not confirm a result.' });
});
test('Telegram removes the cancel button after a fresh exchange snapshot closes the order', async () => {
  const { bot, audit } = harness();
  const adapter = new TelegramAdapter(() => {}, async () => limitReceipt, audit, config, bot.request);
  await adapter.postReceipt(undefined, undefined, limitReceipt);
  await adapter.reconcileOrders([], Date.now() - 100);
  assert.equal(bot.calls.length, 1);
  await adapter.reconcileOrders([], Date.now() + 100);
  assert.match(bot.calls[1].data.text!, /#48 is no longer open/);
  assert.deepEqual(bot.calls[1].data.reply_markup?.inline_keyboard[0].map(button => button.text), ['Sell 50%', 'Audit Log']);
});
test('the local Audit Log deep link returns public receipts without admitting private signals', async () => {
  const { bot, signals, audit } = harness();
  const adapter = new TelegramAdapter(signal => signals.push(signal), async () => limitReceipt, audit,
    { ...config, publicUrl: undefined }, bot.request, async () => ({
      status: 'live', network: 'Binance Spot Testnet', asOf: 1,
      orders: [{ orderId: 99, symbol: 'ETHUSDT', side: 'BUY', type: 'MARKET', price: '1720',
        executedQty: '0.01', status: 'FILLED', receiptRef: null, time: 1 }],
    }));
  const privateChat = { chat: { id: 66, type: 'private' }, from: { id: 66 } };
  bot.updates.push(received(1, '/start ledger', privateChat), received(2, 'buy 1 ETH', privateChat));
  await adapter.pollOnce();
  assert.deepEqual(signals, []);
  assert.equal(bot.calls[1].data.chat_id, '66');
  assert.match(bot.calls[1].data.text!, /ETHUSDT · BUY · FILLED · #99/);
});
