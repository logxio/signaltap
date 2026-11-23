import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatPrice, formatSize, splitSizeForCap } from '../server/precision';
for (const [n, d, expected] of [[1234.56, 3, '1234.6'], [123456, 5, '123456'], [0.0012345, 0, '0.001235'], [0.012345, 1, '0.01235'], [1723.123, 4, '1723.1'], [61243.5, 5, '61244']] as const) test(`price ${n} / ${d}`, () => assert.equal(formatPrice(n, d), expected));
for (const [n, d, expected] of [[0.100009, 4, '0.1'], [1.001999, 3, '1.001'], [100, 1, '100'], [0.00001999, 5, '0.00001'], [3.4, 0, '3'], [0.3, 1, '0.3']] as const) test(`size ${n} / ${d}`, () => assert.equal(formatSize(n, d), expected));
test('numeric failures', () => { for (const n of [0, -1, NaN, Infinity]) { assert.throws(() => formatPrice(n, 4)); assert.throws(() => formatSize(n, 4)); } assert.throws(() => formatSize(0.000001, 4)); });
test('price property over representative physical scales', () => {
  for (let d = 0; d <= 5; d++) for (const n of [0.00012345, 0.123456, 12.34567, 1234.567, 61243.9, 1234567.8]) {
    if (n < 0.5 * 10 ** -(6 - d)) { assert.throws(() => formatPrice(n, d)); continue; }
    const px = formatPrice(n, d), numeric = Number(px);
    const fraction = px.split('.')[1] || '';
    assert(fraction.length <= 6 - d);
    if (!Number.isInteger(numeric)) assert(px.replace('.', '').replace(/^0+/, '').length <= 5);
  }
});

test('large reductions preserve exact lot totals and the per-order cap', () => {
  for (const [size, price, decimals, cap] of [[1.2345, 3000, 4, 500], [0.02, 61234, 5, 100], [5000, 0.11, 1, 500], [0.05, 1700, 4, 500]]) {
    const chunks = splitSizeForCap(size, price, decimals, cap);
    const lots = chunks.reduce((sum, q) => sum + Math.round(Number(q) * 10 ** decimals), 0);
    assert.equal(lots, Math.round(Number(formatSize(size, decimals)) * 10 ** decimals));
    for (const q of chunks) assert(Number(q) * price <= cap);
  }
});
test('reduction rejects a cap below one lot or excessive order count', () => { assert.throws(() => splitSizeForCap(1, 1000000, 0, 500)); assert.throws(() => splitSizeForCap(1000, 3000, 4, 10)); });
