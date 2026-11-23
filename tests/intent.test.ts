import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coinIn, parseIntent, quickDrafts, signalFrom, voiceCommand } from '../server/intent';
const buy = { action: 'trade', coin: 'ETH', side: 'BUY', qty: '0.05', type: 'MARKET', limitPrice: undefined, reply: undefined };
for (const [input, expected] of [
  ['buy 0.05 eth', buy],
  ['buy 0.05 eth and reply In', { ...buy, reply: 'In' }],
  ['Buy 0.05 ETH, and reply In.', { ...buy, reply: 'In.' }],
  ['long 0.05 ETH 1x and reply alex i’m in', { ...buy, reply: "i'm in" }],
  ['short 0.05 ETH', { ...buy, side: 'SELL' }],
  ['sell 0.05 eth', { ...buy, side: 'SELL' }],
  ['limit buy 0.05 eth at 1500 and reply Bid placed', { ...buy, type: 'LIMIT', limitPrice: '1500', reply: 'Bid placed' }],
  ['sell 0.05 eth at $1800', { ...buy, type: 'LIMIT', side: 'SELL', limitPrice: '1800' }],
  ['close 50% eth', { action: 'close', coin: 'ETH', closePercent: '50', reply: undefined }],
  ['cancel eth orders', { action: 'cancel', coin: 'ETH', reply: undefined }],
  ['reply watching 1720', { action: 'reply', reply: 'watching 1720' }],
  ['Flatten All', { action: 'flatten', reply: undefined }],
  ['reply to alex Watching', { action: 'reply', reply: 'Watching' }],
] as const) test(`parse ${input}`, () => assert.deepEqual(parseIntent(input), expected));

for (const input of ['', 'buy everything', 'long 0 ETH', 'long 0.1 DOGE', 'buy 0.1 eth 2x', 'close 101% eth', 'close 0% btc', 'reply', 'short -1 btc', 'long Infinity eth', 'limit buy 1 sol', 'buy 1 sol at 0', 'buy 1 eth and sell 1 btc']) {
  test(`reject ${input}`, () => assert.throws(() => parseIntent(input)));
}
test('use the feed coin for contextual reductions and draft replies', () => {
  assert.deepEqual(parseIntent('close 25%', 'BNB'), { action: 'close', coin: 'BNB', closePercent: '25', reply: undefined });
  assert.equal(coinIn('XRPUSDT watching 1'), 'XRP');
  const signal = signalFrom('Bearish ETH, short the breakout below 1720', 'Alex', 'alpha', 'telegram', '123');
  assert.equal(signal.bias, 'short');
  assert.equal(signal.messageId, '123');
  const drafts = quickDrafts(signal);
  assert.deepEqual(drafts, ['Sell 0.05 ETH and reply In', 'Buy 0.05 ETH', 'Reply Watching 1720']);
  for (const draft of drafts) assert.doesNotThrow(() => parseIntent(draft));
});

test('Whisper homophones and attached tickers keep the same reviewed buy intent', () => {
  assert.deepEqual(parseIntent(voiceCommand('by 0.05ETH and reply in.')), { ...buy, reply: 'in.' });
});
