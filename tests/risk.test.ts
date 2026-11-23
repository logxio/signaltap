import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RiskGuard } from '../server/risk';
import type { Intent, OpenOrder, OrderPlan } from '../server/types';
const intent: Intent = { action: 'trade', coin: 'ETH', side: 'BUY', qty: '0.1', type: 'MARKET' };
const order: OrderPlan = { coin: 'ETH', side: 'BUY', qty: '0.1', type: 'MARKET', mark: '3000', notional: '300' };
test('physical confirmation and one-time session-bound token', () => {
  const guard = new RiskGuard(), draft = guard.issue(intent, [order], [], 'session');
  for (const invalid of [false, undefined, 'true', 1, null]) assert.throws(() => guard.consume(draft.token, invalid, 'session'), /Physical tap/);
  assert.throws(() => guard.consume(draft.token, true, 'other'), /invalid/);
  assert.equal(guard.consume(draft.token, true, 'session').orders[0].coin, 'ETH');
  assert.throws(() => guard.consume(draft.token, true, 'session'), /already used/);
});
test('expiry boundary is 120 seconds', () => {
  let now = 100;
  const guard = new RiskGuard(() => now), draft = guard.issue(intent, [order], [], 'session');
  now += 120000;
  assert.throws(() => guard.consume(draft.token, true, 'session'), /expired/);
});
for (const [name, patch] of Object.entries({
  notional: { notional: '500.00001' }, limit: { type: 'LIMIT', limitPrice: '5000.0001' },
  symbol: { coin: 'DOGE' }, zero: { qty: '0' }, nan: { mark: 'NaN' }, infinity: { notional: 'Infinity' },
})) test(`reject ${name}`, () => assert.throws(() => new RiskGuard().issue(intent, [{ ...order, ...patch } as OrderPlan], [], 'session')));
test('changed caps invalidate existing drafts', () => {
  const guard = new RiskGuard(), draft = guard.issue(intent, [order], [], 'session');
  guard.configure(400);
  assert.throws(() => guard.consume(draft.token, true, 'session'));
});
test('defensive clone prevents draft mutation bypass', () => {
  const guard = new RiskGuard(), draft = guard.issue(intent, [{ ...order }], [], 'session');
  draft.orders[0].qty = '1000';
  assert.equal(guard.consume(draft.token, true, 'session').orders[0].qty, '0.1');
});
test('balance reductions require a market sell', () => {
  assert.throws(() => new RiskGuard().issue({ action: 'close', coin: 'ETH', closePercent: '50' }, [order], [], 'session'), /market sell/);
});
test('reply and cancel still require the tap', () => {
  const guard = new RiskGuard(), reply = guard.issue({ action: 'reply', reply: 'In' }, [], [], 'session');
  assert.throws(() => guard.consume(reply.token, false, 'session'));
  assert.equal(guard.consume(reply.token, true, 'session').intent.reply, 'In');
  const open: OpenOrder = { symbol: 'ETHUSDT', coin: 'ETH', orderId: 42, price: '1500', qty: '0.01', status: 'NEW', side: 'BUY' };
  const cancel = guard.issue({ action: 'cancel', coin: 'ETH' }, [], [open], 'session');
  assert.throws(() => guard.consume(cancel.token, false, 'session'));
  assert.equal(guard.consume(cancel.token, true, 'session').cancellations[0].orderId, 42);
});
test('hard configuration bounds', () => {
  const guard = new RiskGuard();
  for (const cap of [501, 0, NaN, 10.1]) assert.throws(() => guard.configure(cap));
});
test('revocation belongs to the draft session', () => {
  const guard = new RiskGuard(), first = guard.issue(intent, [order], [], 'session');
  guard.revoke(first.token, 'other');
  assert.equal(guard.consume(first.token, true, 'session').orders.length, 1);
  const draft = guard.issue(intent, [order], [], 'session');
  guard.revoke(draft.token, 'session');
  assert.throws(() => guard.consume(draft.token, true, 'session'), /invalid/);
});
