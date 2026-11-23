import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIntent, quickDrafts, signalFrom } from '../server/intent';
for (const [input, expected] of [
  ["long 0.1 eth 3x and reply alex i'm in", { action: 'trade', coin: 'ETH', side: 'long', size: 0.1, leverage: 3, reply: "i'm in" }],
  ['Long 0.1 ETH3X, and reply Alex, I am in.', { action: 'trade', coin: 'ETH', side: 'long', size: 0.1, leverage: 3, reply: 'I am in.' }],
  ['Long 0.1 ETH3X.', { action: 'trade', coin: 'ETH', side: 'long', size: 0.1, leverage: 3, reply: undefined }],
  ['short 0.01 btc 2x', { action: 'trade', coin: 'BTC', side: 'short', size: 0.01, leverage: 2, reply: undefined }],
  ['close 50% eth', { action: 'close', coin: 'ETH', closePercent: 50, reply: undefined }],
  ['reply watching 3200', { action: 'reply', reply: 'watching 3200' }],
  ['Flatten All', { action: 'flatten', reply: undefined }],
  ['BUY 2 SOL', { action: 'trade', coin: 'SOL', side: 'long', size: 2, leverage: 2, reply: undefined }],
  ['long 1 hype 2x and reply "In"', { action: 'trade', coin: 'HYPE', side: 'long', size: 1, leverage: 2, reply: 'In' }],
  ['reply to alex Watching', { action: 'reply', reply: 'Watching' }],
] as const) test(`parse ${input}`, () => assert.deepEqual(parseIntent(input), expected));
for (const input of ['', 'buy everything', 'long 0 ETH 2x', 'long 0.1 DOGE 2x', 'close 101% eth', 'close 0% btc', 'reply', 'long 0.1 eth 2x immediately', 'short -1 btc 2x', 'long Infinity eth 3x', 'long 1 ETH 2x and short 1 BTC 2x']) test(`reject ${input}`, () => assert.throws(() => parseIntent(input)));
test('context close and contextual drafts', () => {
  assert.equal(parseIntent('close 25%', 'ARB').coin, 'ARB');
  const signal = signalFrom('Bearish ETH, short the breakout', 'Alex', 'alpha', 'discord', '123');
  assert.equal(signal.bias, 'short'); assert.equal(signal.source, 'discord');
  const drafts = quickDrafts(signal); assert.equal(drafts.length, 3);
  for (const draft of drafts) assert.doesNotThrow(() => parseIntent(draft));
});

test('draft replies carry a signal target and obey tightened leverage', () => { const signal = signalFrom('ETH watching 3200', 'Alex', 'alpha', 'discord'); const drafts = quickDrafts(signal, 3000, 1); assert.equal(drafts[2], 'Reply Watching 3200'); assert.equal(parseIntent(drafts[0]).leverage, 1); });
