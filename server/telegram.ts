import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { coinIn, parseIntent, signalFrom } from './intent';
import type { PublicLedger } from './ledger';
import type { Coin, OpenOrder, Receipt, Signal, TelegramReceipt } from './types';

type Chat = { id: number; type: string; title?: string; username?: string };
type User = { id: number; first_name?: string; username?: string; is_bot?: boolean };
type Button = { text: string; callback_data?: string; url?: string };
type Keyboard = { inline_keyboard: Button[][] };
type Message = {
  message_id: number; chat: Chat; from?: User; sender_chat?: Chat; text?: string; date?: number;
  message_thread_id?: number; is_topic_message?: boolean; migrate_to_chat_id?: number; migrate_from_chat_id?: number;
  reply_to_message?: Pick<Message, 'message_id'>; reply_markup?: Keyboard;
};
type Callback = { id: string; from: User; message?: Message; data?: string };
type Update = { update_id: number; message?: Message; channel_post?: Message; callback_query?: Callback };
type Action = { kind: 'cancel'; coin: Coin; orderId: number } | { kind: 'sell'; coin: Coin };
type Target = {
  receipt: Receipt; message: Message; createdAt: number; expires: number; originalText: string; editing?: Promise<void>;
  cancel?: Extract<Action, { kind: 'cancel' }>; sell?: Extract<Action, { kind: 'sell' }>;
  results: string[];
};
type Config = { token?: string; username?: string; chatId?: string; operatorId?: string; publicUrl?: string; localLedger?: string };
type Result<T> = { ok: true; result: T } | {
  ok: false; error_code: number; parameters?: { retry_after?: number; migrate_to_chat_id?: number };
};

class TelegramError extends Error {
  constructor(method: string, readonly code?: number, readonly retryAfter?: number, readonly migrateTo?: number) {
    super(code ? `Telegram ${method} returned ${code}.` : `Telegram ${method} did not confirm a result.`);
  }
}

export class TelegramApi {
  constructor(private token: string, private request: typeof fetch = fetch) {}

  async call<T>(method: string, body: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(method === 'getUpdates' ? 40_000 : 12_000);
    let result: Result<T>, status: number;
    try {
      const response = await this.request(`https://api.telegram.org/bot${this.token}/${method}`, {
        method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
      status = response.status;
      result = await response.json();
    } catch {
      throw new TelegramError(method);
    }
    if (result.ok === true) return result.result;
    throw new TelegramError(method, result.error_code ?? status, result.parameters?.retry_after, result.parameters?.migrate_to_chat_id);
  }
}

const botConfig = (): Config => ({
  token: process.env.TELEGRAM_BOT_TOKEN, username: process.env.TELEGRAM_BOT_USERNAME,
  chatId: process.env.TELEGRAM_CHAT_ID, operatorId: process.env.TELEGRAM_OPERATOR_ID,
  publicUrl: process.env.TELEGRAM_PUBLIC_URL,
  localLedger: `http://localhost:${process.env.PORT || 8787}/ledger`,
});
const resting = (status: string) => status === 'NEW' || status === 'PARTIALLY_FILLED';
const safeFailure = (error: unknown) => error instanceof TelegramError ? error.message : 'Telegram update could not be processed.';
const chatId = (value: number | string) => String(value);
const trimMessage = (text: string) => text.length <= 4096 ? text : text.slice(0, 4095).replace(/[\uD800-\uDBFF]$/, '') + '…';

export class TelegramAdapter {
  status = 'setup_required';
  private api?: TelegramApi;
  private targetChat?: string;
  private username: string;
  private offset?: number;
  private lastUpdateAt = Date.now();
  private controller?: AbortController;
  private actions = new Map<string, Target>();
  private ledgerUrl: string;

  constructor(
    private onSignal: (signal: Signal) => void,
    private onAction: (action: Action, source: TelegramReceipt) => Promise<Receipt>,
    private audit: (event: string, data: unknown) => void,
    private config: Config = botConfig(),
    request: typeof fetch = fetch,
    private readLedger?: () => Promise<PublicLedger>,
  ) {
    this.targetChat = config.chatId;
    this.username = (config.username ?? '').replace(/^@/, '');
    if (config.token && /^-?\d+$/.test(config.chatId ?? '') && /^\d+$/.test(config.operatorId ?? '') && /^\w+$/.test(this.username)) {
      this.api = new TelegramApi(config.token, request);
    }
    const publicUrl = config.publicUrl ? new URL(config.publicUrl) : undefined;
    if (publicUrl && (publicUrl.protocol !== 'https:' || publicUrl.username || publicUrl.password)) {
      throw new Error('Set TELEGRAM_PUBLIC_URL to an HTTPS origin.');
    }
    this.ledgerUrl = publicUrl ? new URL('/ledger', publicUrl).href : `https://t.me/${this.username}?start=ledger`;
  }

  restoreChat(id: unknown) { if (typeof id === 'string' && /^-\d+$/.test(id)) this.targetChat = id; }

  async start() {
    if (!this.api || this.controller) return;
    this.controller = new AbortController();
    const { signal } = this.controller;
    this.status = 'connecting';
    let failures = 0, verified = false;
    while (!signal.aborted) {
      try {
        if (!verified) {
          const bot = await this.api.call<User>('getMe', {}, signal);
          if (bot.username?.toLowerCase() !== this.username.toLowerCase()) {
            this.status = 'error';
            this.audit('telegram.error', { error: 'Telegram bot username does not match the configuration.' });
            return;
          }
          verified = true;
        }
        await this.pollOnce(signal, () => {
          if (this.status !== 'connected') {
            this.status = 'connected';
            this.audit('telegram.connected', {});
          }
        }, this.status === 'connected' ? 25 : 0);
        failures = 0;
      } catch (error) {
        if (signal.aborted) break;
        this.status = 'error';
        this.audit('telegram.error', { error: safeFailure(error) });
        const retry = error instanceof TelegramError ? (error.retryAfter ?? 0) * 1000 : 0;
        await delay(Math.max(retry, Math.min(60_000, 1000 * 2 ** Math.min(failures++, 6))), undefined, { signal })
          .catch(error => { if (!signal.aborted) throw error; });
      }
    }
  }

  stop() { this.controller?.abort(); }

  async pollOnce(signal?: AbortSignal, onPoll?: () => void, timeout = 25) {
    if (!this.api) return;
    // Telegram may choose a new random update ID after a week without updates.
    if (Date.now() - this.lastUpdateAt >= 6 * 86400000) this.offset = undefined;
    const updates = await this.api.call<Update[]>('getUpdates',
      { offset: this.offset, timeout, allowed_updates: ['message', 'channel_post', 'callback_query'] }, signal);
    onPoll?.();
    for (const update of updates.sort((a, b) => a.update_id - b.update_id)) {
      if (signal?.aborted) break;
      if (this.offset !== undefined && update.update_id < this.offset) continue;
      try { await this.handleUpdate(update); }
      catch (error) { this.audit('telegram.update_error', { updateId: update.update_id, error: safeFailure(error) }); }
      this.offset = update.update_id + 1;
      this.lastUpdateAt = Date.now();
    }
  }

  private migrate(from: string, to: number) {
    if (this.targetChat !== from || from === chatId(to)) return;
    this.targetChat = chatId(to);
    this.audit('telegram.chat_migrated', { configuredChat: this.config.chatId, chatId: this.targetChat });
  }

  private async handleUpdate(update: Update) {
    if (update.callback_query) { await this.handleCallback(update.callback_query); return; }
    const message = update.message ?? update.channel_post;
    if (!message) return;
    const id = chatId(message.chat.id);
    if (message.migrate_to_chat_id) this.migrate(id, message.migrate_to_chat_id);
    if (message.migrate_from_chat_id) this.migrate(chatId(message.migrate_from_chat_id), message.chat.id);
    if ((message.from?.is_bot && !message.sender_chat) || !message.text) return;
    const input = message.text.trim();
    const command = /^\/(\w+)(?:@(\w+))?(?:\s+([\s\S]*))?$/i.exec(input);
    if (command?.[2] && command[2].toLowerCase() !== this.username.toLowerCase()) return;
    const privateChat = message.chat.type === 'private';
    const privateOperator = privateChat && chatId(message.from?.id ?? 0) === this.config.operatorId;
    if (privateChat && command?.[1] === 'start' && command[3] === 'ledger') {
      const ledger = this.config.publicUrl ? undefined : await this.readLedger?.();
      const rows = ledger?.orders.slice(0, 10).map(order =>
        `${order.symbol} · ${order.side} · ${order.status} · #${order.orderId}`) ?? [];
      const localLink = privateOperator ? this.config.localLedger : undefined;
      await this.send(id, { text: ['SignalTap | Binance Spot Testnet ledger',
        ...(this.config.publicUrl ? [this.ledgerUrl] : [ledger?.status ?? 'Unavailable', ...rows, localLink]),
      ].filter(Boolean).join('\n') });
      return;
    }
    if (privateChat ? !privateOperator : id !== this.targetChat) return;
    if (input.startsWith('/') && command?.[1]?.toLowerCase() !== 'signal') return;
    const text = command?.[3]?.trim() ?? (command ? '' : input);
    let coin = coinIn(text);
    if (!coin) return;
    try {
      const intent = parseIntent(text);
      if ('coin' in intent) coin = intent.coin;
    } catch { /* Market commentary can name an asset without forming an order. */ }
    const sender = message.from?.username ?? message.from?.first_name ?? message.sender_chat?.title ?? message.chat.title ?? 'Telegram';
    this.onSignal({
      ...signalFrom(text, sender, message.chat.title ?? (privateOperator ? 'Private chat' : 'Telegram'), 'telegram', String(message.message_id)),
      coin, chatId: id, threadId: message.is_topic_message ? message.message_thread_id : undefined,
      timestamp: message.date ? message.date * 1000 : Date.now(),
    });
  }

  private keyboard(id: string, target: Pick<Target, 'cancel' | 'sell'>): Keyboard {
    return { inline_keyboard: [[
      ...(target.cancel ? [{ text: 'Cancel Order', callback_data: `st:c:${id}` }] : []),
      ...(target.sell ? [{ text: 'Sell 50%', callback_data: `st:s:${id}` }] : []),
      { text: 'Audit Log', url: this.ledgerUrl },
    ]] };
  }

  private text(receipt: Receipt) {
    return [
      'SignalTap | Binance Spot Testnet',
      ...receipt.orders.map(order => [order.symbol, order.status, order.orderId === undefined ? '' : `#${order.orderId}`,
        order.avgFillPrice ? `avg ${order.avgFillPrice} USDT` : '', order.executedQty ? `filled ${order.executedQty}` : '',
        order.error].filter(Boolean).join(' · ')),
      `Result ${receipt.status}`, `Audit ID ${receipt.id}`, receipt.error,
    ].filter(Boolean).join('\n');
  }

  private send(id: string, body: Record<string, unknown>) {
    return this.api!.call<Message>('sendMessage', { chat_id: id, ...body, link_preview_options: { is_disabled: true } });
  }

  async postReceipt(signal: Signal | undefined, text: string | undefined, receipt: Receipt): Promise<TelegramReceipt> {
    if (!this.api || !this.targetChat) return { status: 'setup_required' };
    const token = randomUUID();
    const open = receipt.orders.find(order => order.type === 'LIMIT' && resting(order.status) && order.orderId !== undefined);
    const coin = receipt.orders.find(order => ['FILLED', 'NEW', 'PARTIALLY_FILLED', 'CANCELED'].includes(order.status))?.coin;
    const cancel = open ? { kind: 'cancel' as const, coin: open.coin, orderId: open.orderId! } : undefined;
    const sell = coin ? { kind: 'sell' as const, coin } : undefined;
    for (const [id, target] of this.actions) if (target.expires <= Date.now()) this.actions.delete(id);
    const originalText = [text?.slice(0, 1000), this.text(receipt)].filter(Boolean).join('\n\n');
    const reply_markup = this.keyboard(token, { cancel, sell });
    const body = { text: trimMessage(originalText), reply_markup };
    const source = signal?.source === 'telegram' ? signal : undefined;
    // A basic group and its replacement supergroup have separate message ID spaces.
    const id = source?.chatId === this.config.chatId && this.targetChat !== this.config.chatId
      ? this.targetChat : source?.chatId ?? this.targetChat;
    const replyTo = source?.chatId === id && /^\d+$/.test(source.messageId ?? '') ? Number(source.messageId) : undefined;
    try {
      let message: Message;
      try {
        message = await this.send(id, { ...body,
          ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
          ...(source?.chatId === id && source.threadId ? { message_thread_id: source.threadId } : {}),
        });
      } catch (error) {
        if (!(error instanceof TelegramError) || !error.migrateTo || id !== this.targetChat) throw error;
        this.migrate(id, error.migrateTo);
        message = await this.send(this.targetChat!, body);
      }
      const createdAt = Date.now();
      if (cancel || sell) this.actions.set(token, { receipt, message, originalText, cancel, sell, createdAt, expires: createdAt + 600000, results: [] });
      return { status: 'sent', messageId: String(message.message_id), chatId: chatId(message.chat.id),
        chatTitle: message.chat.title, buttons: message.reply_markup?.inline_keyboard.flatMap(row => row.map(button => button.text)),
        replyToMessageId: message.reply_to_message && String(message.reply_to_message.message_id) };
    } catch (error) {
      return { status: 'error', error: safeFailure(error) };
    }
  }

  private async handleCallback(query: Callback) {
    const match = /^st:([cs]):([\da-f-]{36})$/.exec(query.data ?? '');
    if (!match || !this.api) return;
    const respond = (text: string) => this.api!.call('answerCallbackQuery', { callback_query_id: query.id, text });
    if (chatId(query.from.id) !== this.config.operatorId) {
      await respond('Only the configured operator can use this control.');
      return;
    }
    const target = this.actions.get(match[2]);
    if (!target || target.expires <= Date.now() || query.message?.message_id !== target.message.message_id ||
      query.message.chat.id !== target.message.chat.id) {
      await respond('This control expired or belongs to another receipt.');
      return;
    }
    const key = match[1] === 'c' ? 'cancel' : 'sell';
    const action = target[key];
    if (!action) { await respond('This control has already been used.'); return; }
    // Consume before the first await. A duplicate update or an uncertain exchange response must not place another order.
    target[key] = undefined;
    try { await respond(key === 'cancel' ? 'Canceling order…' : 'Selling 50% of free balance…'); }
    catch (error) { this.audit('telegram.callback_ack_error', { error: safeFailure(error) }); }
    let result: Receipt | undefined;
    try {
      result = await this.onAction(action, {
        status: 'callback', messageId: String(target.message.message_id), chatId: chatId(target.message.chat.id),
      });
      target.results.push(this.text(result).slice(0, 1400));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Execution interrupted.';
      this.audit('telegram.action_error', { receiptId: target.receipt.id, action: action.kind, error: message });
      target.results.push(message);
    }
    await this.editReceipt(match[2], target, action.kind, result?.id);
  }

  async reconcileOrders(orders: OpenOrder[], snapshotStartedAt: number) {
    for (const [id, target] of this.actions) {
      const cancel = target.cancel;
      if (!cancel || target.createdAt >= snapshotStartedAt || target.expires <= Date.now() ||
        orders.some(order => order.coin === cancel.coin && order.orderId === cancel.orderId && resting(order.status))) continue;
      target.cancel = undefined;
      target.results.push(`${cancel.coin} order #${cancel.orderId} is no longer open.`);
      await this.editReceipt(id, target, 'order_closed');
    }
  }

  private async editReceipt(id: string, target: Target, action: Action['kind'] | 'order_closed', executionReceiptId?: string) {
    const edit = (target.editing ?? Promise.resolve()).then(async () => {
      try {
        const updated = await this.api!.call<Message>('editMessageText', {
          chat_id: target.message.chat.id, message_id: target.message.message_id,
          text: trimMessage([target.originalText.slice(0, 1200), ...target.results].join('\n\n')),
          reply_markup: this.keyboard(id, target), link_preview_options: { is_disabled: true },
        });
        this.audit('telegram.receipt_edited', { receiptId: target.receipt.id, action, executionReceiptId,
          messageId: String(updated.message_id), chatId: chatId(updated.chat.id), text: updated.text,
          buttons: updated.reply_markup?.inline_keyboard.flatMap(row => row.map(button => button.text)) });
      } catch (error) {
        this.audit('telegram.edit_error', { receiptId: target.receipt.id, action, error: safeFailure(error) });
      }
    });
    target.editing = edit;
    await edit;
    if (target.editing === edit) target.editing = undefined;
  }
}
