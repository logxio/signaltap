import { randomUUID } from 'node:crypto';
import { planOrder, type BinanceClient } from './binance';
import { add, compare, multiply } from './precision';
import type { RiskGuard } from './risk';
import type { AccountState, ExecutionPlan, Intent, OrderPlan, Receipt, Signal, TelegramReceipt } from './types';

function checkFunds(orders: OrderPlan[], live: AccountState) {
  if (live.status !== 'connected') throw new Error('Connect the Binance Spot Testnet account.');
  const sells = new Map<string, string>();
  let buyCost = '0';
  for (const order of orders) {
    if (order.side === 'SELL') sells.set(order.coin, add(sells.get(order.coin) ?? '0', order.qty));
    else buyCost = add(buyCost, multiply(order.qty, order.limitPrice ?? order.mark));
  }
  if (compare(buyCost, live.usdt.free) > 0) throw new Error('Free USDT is below the order value.');
  for (const [coin, qty] of sells) {
    if (compare(qty, live.positions.find(p => p.coin === coin)?.free ?? '0') > 0) throw new Error(`Free ${coin} is below the reviewed sell quantity.`);
  }
}

const open = (status: string) => status === 'NEW' || status === 'PARTIALLY_FILLED';

export class Execution {
  busy = false;

  constructor(
    private binance: BinanceClient,
    private risk: RiskGuard,
    private audit: (event: string, data: unknown) => void,
    private postReceipt: (signal: Signal | undefined, text: string | undefined, receipt: Receipt) => Promise<TelegramReceipt>,
    private onChange: () => void,
  ) {}

  private async plan(intent: Intent) {
    let orders: OrderPlan[] = [];
    let cancellations: AccountState['openOrders'] = [];
    if (intent.action === 'trade') {
      await this.binance.refreshMarkets();
      orders = [planOrder(intent, this.binance.market(intent.coin))];
    } else if (intent.action === 'cancel') {
      cancellations = (await this.binance.account()).openOrders.filter(o => open(o.status) && o.coin === intent.coin &&
        (intent.orderId === undefined || o.orderId === intent.orderId));
    } else if (intent.action === 'close' || intent.action === 'flatten') {
      await this.binance.refreshMarkets();
      orders = (await this.binance.account()).positions
        .filter(p => intent.action === 'flatten' || p.coin === intent.coin)
        .flatMap(p => this.binance.planReduction(p.coin, p.free, intent.action === 'close' ? intent.closePercent : '100', this.risk.maxNotional));
    }
    return { orders, cancellations };
  }

  async draft(intent: Intent, session: string, signal?: Signal) {
    const { orders, cancellations } = await this.plan(intent);
    return this.risk.issue(intent, orders, cancellations, session, signal);
  }

  async telegram(intent: Intent, source: TelegramReceipt) {
    const { orders, cancellations } = await this.plan(intent);
    return this.run(this.risk.prepare(intent, orders, cancellations), source);
  }

  async run(draft: ExecutionPlan, callback?: TelegramReceipt): Promise<Receipt> {
    if (this.busy) throw new Error('An execution is already in progress.');
    this.busy = true;
    const receipt: Receipt = {
      id: randomUUID(), timestamp: Date.now(), status: 'complete', orders: [], telegram: callback ?? { status: 'pending' },
    };
    try {
      try {
        this.risk.revalidate(draft);
        if (draft.orders.length) {
          await this.binance.refreshMarkets();
          const orders = draft.orders.map(order => planOrder(order, this.binance.market(order.coin)));
          if (orders.some((o, i) => o.qty !== draft.orders[i].qty || o.limitPrice !== draft.orders[i].limitPrice)) {
            throw new Error('Exchange filters changed. Review a new draft.');
          }
          checkFunds(orders, await this.binance.account());
          this.risk.revalidate({ ...draft, orders });
        }
        this.audit('execution.started', {
          receiptId: receipt.id, intent: draft.intent, orders: draft.orders, cancellations: draft.cancellations,
          approval: callback ? 'telegram_operator' : 'companion_tap',
        });
        for (const order of draft.orders) {
          const result = await this.binance.placeOrder(order, draft.cap);
          receipt.orders.push({ ...result, type: order.type });
          if (result.status !== 'FILLED' && !(order.type === 'LIMIT' && open(result.status))) break;
        }
        for (const target of draft.cancellations) {
          const result = await this.binance.cancelOrder(target.coin, target.orderId);
          receipt.orders.push(result);
          if (result.status !== 'CANCELED') break;
        }
      } catch (error) { receipt.error = error instanceof Error ? error.message : 'Execution interrupted.'; }
      const successful = (status: string) => ['FILLED', 'NEW', 'CANCELED'].includes(status);
      const failed = Boolean(receipt.error) || receipt.orders.length !== draft.orders.length + draft.cancellations.length ||
        receipt.orders.some(o => !successful(o.status));
      const hasOrderOutcome = receipt.orders.some(o => successful(o.status) || Number(o.executedQty) > 0);
      receipt.status = failed ? hasOrderOutcome ? 'partial' : 'rejected' : 'complete';
      if (!callback) {
        receipt.telegram = await this.postReceipt(draft.signal, failed ? undefined : draft.intent.reply, receipt);
        if (receipt.telegram.status !== 'sent') receipt.status = hasOrderOutcome ? 'partial' : 'rejected';
      }
      this.audit('execution.receipt', receipt);
      return receipt;
    } finally {
      this.busy = false;
      if (draft.orders.length || draft.cancellations.length) this.onChange();
    }
  }
}
