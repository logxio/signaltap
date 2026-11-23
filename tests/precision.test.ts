import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, commonStep, compare, divide, multiply, snap, splitSizeForCap } from '../server/precision';
import { planOrder } from '../server/binance';
import type { Market } from '../server/types';

for (const [value, increment, expected] of [
  ['0.100009', '0.00010000', '0.1'], ['1.001999', '0.001', '1.001'], ['100', '0.1', '100'],
  ['0.00001999', '0.00001', '0.00001'], ['3.4', '1', '3'], ['0.3', '0.1', '0.3'],
  ['1723.12999999', '0.01000000', '1723.12'], ['0.29999999999999999', '0.1', '0.2'], ['1.17', '0.05', '1.15'],
]) test(`snap ${value} to ${increment}`, () => assert.equal(snap(value, increment), expected));
test('exact decimal addition, division and multiplication', () => {
  assert.equal(add('0.1', '0.2'), '0.3');
  assert.equal(multiply('0.05', '0.5'), '0.025');
  assert.equal(divide('300', '0.1'), '3000');
  assert.equal(snap('1500.001', '0.01', 'up'), '1500.01');
  assert.equal(commonStep('0.03', '0.05'), '0.15');
  assert.equal(commonStep('0.01', '0.00000000'), '0.01');
});
test('numeric failures', () => {
  for (const n of [-1, NaN, Infinity]) assert.throws(() => snap(n, '0.1'));
  assert.throws(() => snap('1', '0'));
});
test('reduction splits preserve exact lots, cap and minimum value', () => {
  const chunks = splitSizeForCap('0.29129', '0.0001', '0.0001', '1720', 500, '5');
  assert.deepEqual(chunks, ['0.1456', '0.1456']);
  assert.equal(chunks.reduce((sum, q) => add(sum, q), '0'), '0.2912');
  for (const q of chunks) assert(compare(multiply(q, '1720'), 500) <= 0);
  assert.deepEqual(splitSizeForCap('0.0001', '0.0001', '0.0001', '1720', 500, '5'), []);
  assert.throws(() => splitSizeForCap('1', '1', '1', '10000', 500, '5'));
  assert.throws(() => splitSizeForCap('1000', '0.0001', '0.0001', '1720', 500, '5'));
});
test('buy limits round down and sell limits round up while keeping the same lot', () => {
  const market: Market = { coin: 'ETH', symbol: 'ETHUSDT', mark: '1720', status: 'TRADING', stepSize: '0.00010000',
    minQty: '0.0001', maxQty: '1000', marketStepSize: '0', marketMinQty: '0', marketMaxQty: '123',
    tickSize: '0.01000000', minPrice: '0.01', maxPrice: '1000000', minNotional: '5' };
  const request = { coin: 'ETH', type: 'LIMIT', qty: '0.01009', limitPrice: '1500.0199' } as const;
  assert.equal(planOrder({ ...request, side: 'BUY' }, market).limitPrice, '1500.01');
  const sell = planOrder({ ...request, side: 'SELL' }, market);
  assert.equal(sell.qty, '0.01');
  assert.equal(sell.limitPrice, '1500.02');
  assert.equal(sell.notional, '17.2');
  assert.throws(() => planOrder({ ...request, side: 'SELL', qty: '0.0002' }, market), /minimum order value/);
});
