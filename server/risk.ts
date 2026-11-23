import { randomBytes } from 'node:crypto';
import { COINS, type Draft, type Intent, type OrderPlan, type Signal } from './types';
export class RiskGuard {
  maxNotional = 500;
  maxLeverage = 5;
  version = 1;
  private drafts = new Map<string, Draft>();
  constructor(private now: () => number = Date.now) {}
  configure(cap: number, leverage: number) {
    if (!Number.isFinite(cap) || cap < 10 || cap > 500 || !Number.isInteger(leverage) || leverage < 1 || leverage > 5) throw new Error('Risk limits: $10–$500 per order, 1–5x leverage.');
    this.maxNotional = cap; this.maxLeverage = leverage; this.version++; this.drafts.clear();
  }
  validate(intent: Intent, orders: OrderPlan[]) {
    if (!['trade', 'close', 'flatten', 'reply'].includes(intent.action)) throw new Error('Unknown action.');
    if (intent.action === 'reply' && (!intent.reply || orders.length)) throw new Error('Invalid reply.');
    if (intent.action !== 'reply' && !orders.length) throw new Error('No position or tradable size available.');
    for (const order of orders) {
      if (!COINS.includes(order.coin)) throw new Error('Asset is outside the allowlist.');
      if (!['long', 'short'].includes(order.side)) throw new Error('Invalid direction.');
      if (!Number.isInteger(order.leverage) || order.leverage < 1 || order.leverage > this.maxLeverage) throw new Error(`Leverage exceeds ${this.maxLeverage}x.`);
      const worstNotional = Math.max(order.mark, Number(order.price)) * Number(order.size);
      if (![order.mark, Number(order.price), Number(order.size), order.notional].every(x => Number.isFinite(x) && x > 0)) throw new Error('Invalid numeric order fields.');
      if (worstNotional > this.maxNotional || order.notional > this.maxNotional) throw new Error(`Order exceeds $${this.maxNotional} cap (including IOC price buffer).`);
      if (intent.action !== 'trade' && !order.reduceOnly) throw new Error('Position actions must be reduce-only.');
    }
  }
  issue(intent: Intent, orders: OrderPlan[], signal?: Signal): Draft {
    this.validate(intent, orders);
    for (const [key, value] of this.drafts) if (value.expiresAt <= this.now()) this.drafts.delete(key);
    if (this.drafts.size >= 100) throw new Error('Too many pending drafts. Confirm or wait two minutes.');
    const draft: Draft = { token: randomBytes(24).toString('hex'), expiresAt: this.now() + 120000, intent: structuredClone(intent), orders: structuredClone(orders), signal: signal && structuredClone(signal), cap: this.maxNotional, maxLeverage: this.maxLeverage, riskVersion: this.version };
    this.drafts.set(draft.token, draft); return structuredClone(draft);
  }
  revoke(token: string) { this.drafts.delete(token); }
  consume(token: string, physicalTapConfirmed: unknown): Draft {
    if (physicalTapConfirmed !== true) throw new Error('Physical tap confirmation is required.');
    const draft = this.drafts.get(token);
    if (!draft) throw new Error('Draft token is invalid or already used.');
    this.drafts.delete(token);
    if (draft.expiresAt <= this.now()) throw new Error('Draft expired. Create a new confirmation.');
    if (draft.riskVersion !== this.version) throw new Error('Risk limits changed. Create a new confirmation.');
    this.validate(draft.intent, draft.orders); return draft;
  }
}
