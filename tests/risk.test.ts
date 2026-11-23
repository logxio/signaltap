import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RiskGuard } from '../server/risk';
import type { Intent, OrderPlan } from '../server/types';
const intent: Intent = { action: 'trade', coin: 'ETH', size: 0.1, side: 'long', leverage: 3 };
const order: OrderPlan = { coin: 'ETH', asset: 2, size: '0.1', price: '3030', mark: 3000, side: 'long', leverage: 3, notional: 303, reduceOnly: false };
test('physical confirmation and exactly once token', () => {
  const guard = new RiskGuard(); const draft = guard.issue(intent, [order]);
  for (const invalid of [false, undefined, 'true', 1, null]) assert.throws(() => guard.consume(draft.token, invalid), /Physical tap/);
  assert.equal(guard.consume(draft.token, true).orders[0].coin, 'ETH');
  assert.throws(() => guard.consume(draft.token, true), /already used/);
});
test('expiry boundary is 120 seconds', () => {
  let now = 100; const guard = new RiskGuard(() => now); const draft = guard.issue(intent, [order]); now += 120000;
  assert.throws(() => guard.consume(draft.token, true), /expired/);
});
for (const [name, patch] of Object.entries({ notional: { notional: 501 }, slippage: { price: '6000' }, leverage: { leverage: 6 }, nonInteger: { leverage: 1.5 }, symbol: { coin: 'DOGE' }, zero: { size: '0' }, nan: { mark: NaN }, infinity: { notional: Infinity } })) test(`reject ${name}`, () => assert.throws(() => new RiskGuard().issue(intent, [{ ...order, ...patch } as OrderPlan])));
test('changed limits invalidate existing drafts', () => { const g = new RiskGuard(), d = g.issue(intent, [order]); g.configure(400, 4); assert.throws(() => g.consume(d.token, true)); });
test('defensive clone prevents draft mutation bypass', () => { const g = new RiskGuard(), d = g.issue(intent, [order]); d.orders[0].size = '1000'; assert.equal(g.consume(d.token, true).orders[0].size, '0.1'); });
test('position actions must be reduce-only', () => assert.throws(() => new RiskGuard().issue({ action: 'close', coin: 'ETH', closePercent: 50 }, [order]), /reduce-only/));
test('reply needs physical confirmation too', () => { const g = new RiskGuard(), d = g.issue({ action: 'reply', reply: 'In' }, []); assert.throws(() => g.consume(d.token, false)); assert.equal(g.consume(d.token, true).intent.reply, 'In'); });
test('hard configuration bounds', () => { const g = new RiskGuard(); for (const [cap, lev] of [[501, 5], [0, 5], [500, 6], [NaN, 2], [100, 0]]) assert.throws(() => g.configure(cap, lev)); });

test('cancelled tokens cannot execute', () => { const g = new RiskGuard(), d = g.issue(intent, [order]); g.revoke(d.token); assert.throws(() => g.consume(d.token, true), /invalid/); });
