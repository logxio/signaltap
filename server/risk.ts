import { randomBytes } from 'node:crypto';
import { compare, multiply } from './precision';
import { COINS, type Draft, type ExecutionPlan, type Intent, type OpenOrder, type OrderPlan, type Signal } from './types';

export const MAX_ORDER_NOTIONAL_USD = 500;
export class RiskGuard {
  private limit = MAX_ORDER_NOTIONAL_USD;
  private version = 1;
  private drafts = new Map<string, { draft: Draft; session: string }>();
  constructor(private now: () => number = Date.now) {}
  get maxNotional() { return this.limit; }
  configure(cap: number) {
    if (!Number.isInteger(cap) || cap < 10 || cap > MAX_ORDER_NOTIONAL_USD) throw new Error('Set a whole-dollar cap from $10 to $500.');
    this.limit = cap;
    this.version++;
    this.drafts.clear();
  }
  validate(intent: Intent, orders: OrderPlan[], cancellations: OpenOrder[] = []) {
    if ('coin' in intent && !COINS.includes(intent.coin)) throw new Error('Asset is outside the allowlist.');
    if (intent.action === 'reply') {
      if (!intent.reply || orders.length || cancellations.length) throw new Error('Invalid reply.');
      return;
    }
    if (intent.action === 'cancel') {
      if (orders.length || !cancellations.length || cancellations.some(o => o.coin !== intent.coin ||
        !Number.isSafeInteger(o.orderId) || o.orderId < 0 || (intent.orderId !== undefined && o.orderId !== intent.orderId))) {
        throw new Error('No matching open orders to cancel.');
      }
      return;
    }
    if (!orders.length || cancellations.length || (intent.action === 'trade' && orders.length !== 1)) throw new Error('No tradable balance.');
    for (const order of orders) {
      if (!COINS.includes(order.coin) || ('coin' in intent && order.coin !== intent.coin)) throw new Error('Asset is outside the allowlist.');
      if (order.side !== 'BUY' && order.side !== 'SELL') throw new Error('Invalid order side.');
      if (order.type !== 'MARKET' && order.type !== 'LIMIT') throw new Error('Invalid order type.');
      if (order.type === 'LIMIT' && (!order.limitPrice || compare(order.limitPrice, 0) <= 0)) throw new Error('Invalid limit price.');
      if (compare(order.qty, 0) <= 0 || compare(order.mark, 0) <= 0 || compare(order.notional, 0) <= 0) throw new Error('Invalid order values.');
      if ([order.notional, multiply(order.qty, order.mark), multiply(order.qty, order.limitPrice ?? order.mark)]
        .some(value => compare(value, this.limit) > 0)) throw new Error(`Order exceeds the $${this.limit} cap.`);
      if (intent.action !== 'trade' && (order.side !== 'SELL' || order.type !== 'MARKET')) throw new Error('Balance reductions use a spot market sell.');
    }
  }
  prepare(intent: Intent, orders: OrderPlan[], cancellations: OpenOrder[], signal?: Signal): ExecutionPlan {
    this.validate(intent, orders, cancellations);
    return { intent, orders, cancellations, signal, cap: this.limit, riskVersion: this.version };
  }
  issue(intent: Intent, orders: OrderPlan[], cancellations: OpenOrder[], session: string, signal?: Signal): Draft {
    const plan = this.prepare(intent, orders, cancellations, signal);
    for (const [key, value] of this.drafts) if (value.draft.expiresAt <= this.now()) this.drafts.delete(key);
    if (this.drafts.size >= 100) throw new Error('Too many pending drafts. Wait two minutes or cancel a draft.');
    const draft: Draft = { token: randomBytes(24).toString('hex'), expiresAt: this.now() + 120000, ...plan };
    this.drafts.set(draft.token, { draft: structuredClone(draft), session });
    return draft;
  }
  revoke(token: string, session: string) {
    if (this.drafts.get(token)?.session === session) this.drafts.delete(token);
  }
  consume(token: string, physicalTapConfirmed: unknown, session: string): Draft {
    if (physicalTapConfirmed !== true) throw new Error('Physical tap confirmation is required.');
    const entry = this.drafts.get(token);
    if (!entry || entry.session !== session) throw new Error('Draft token is invalid or already used.');
    this.drafts.delete(token);
    const { draft } = entry;
    if (draft.expiresAt <= this.now()) throw new Error('Draft expired. Create a new confirmation.');
    this.revalidate(draft);
    return draft;
  }
  revalidate(draft: ExecutionPlan) {
    if (draft.riskVersion !== this.version) throw new Error('Risk limits changed. Create a new confirmation.');
    this.validate(draft.intent, draft.orders, draft.cancellations);
  }
}
