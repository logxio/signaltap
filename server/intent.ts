import { compare } from './precision';
import { COINS, type Coin, type Intent, type Signal } from './types';

export function coinIn(text: string): Coin | undefined {
  return COINS.find(coin => new RegExp(`\\b${coin}(?:USDT)?\\b`, 'i').test(text));
}
function requireCoin(text?: string): Coin {
  const coin = text?.toUpperCase().replace(/USDT$/, '') as Coin;
  if (!COINS.includes(coin)) throw new Error('Choose ETH, BTC, SOL, BNB or XRP.');
  return coin;
}
export function voiceCommand(transcript: string) {
  return transcript.replace(/^by(?=\s+\d)/i, 'Buy')
    .replace(/^((?:buy|sell|long|short)\s+\d+(?:\.\d+)?)(?=[A-Z])/i, '$1 ');
}
export function parseIntent(input: string, contextCoin?: Coin): Intent {
  const text = input.trim().replace(/[’‘]/g, "'");
  if (!text || text.length > 1000) throw new Error('Enter a command up to 1000 characters.');
  const replyAt = /\b(?:and\s+)?reply\b/i.exec(text);
  let reply: string | undefined;
  if (replyAt) {
    reply = text.slice(replyAt.index + replyAt[0].length).trim().replace(/^to\s+\S+\s+/i, '').replace(/^["']|["']$/g, '');
    reply = reply.replace(/^[a-z][\w.-]*,?\s+(?=i(?:'m\b|\s+(?:am|will)\b))/i, '');
    if (!reply) throw new Error('Reply text is empty.');
  }
  const command = text.slice(0, replyAt?.index ?? text.length).trim().replace(/[,.]$/, '').trimEnd();
  if (!command && reply) return { action: 'reply', reply };
  if (/^(?:flatten\s+all|close\s+all(?:\s+positions)?)$/i.test(command)) return { action: 'flatten', reply };
  const close = /^(?:close|reduce|sell)\s+(\d+(?:\.\d+)?)\s*(?:%|percent)\s*([a-z]+)?$/i.exec(command);
  if (close) {
    if (compare(close[1], 0) <= 0 || compare(close[1], 100) > 0) throw new Error('Close percentage must be above 0 and at most 100.');
    return { action: 'close', coin: requireCoin(close[2] || contextCoin), closePercent: close[1], reply };
  }
  const cancel = /^cancel\s+([a-z]+)\s+orders?$/i.exec(command);
  if (cancel) return { action: 'cancel', coin: requireCoin(cancel[1]), reply };
  const trade = /^(?:(limit)\s+)?(long|short|buy|sell)\s+(\d+(?:\.\d+)?)\s+([a-z]+)(?:\s+at\s+\$?(\d+(?:\.\d+)?))?(?:\s*(\d+)\s*x)?$/i.exec(command);
  if (!trade) throw new Error('Try Buy 0.05 ETH, Limit Buy 0.05 ETH at 1500, or Reply Watching 1720.');
  const [, limit, verb, qty, asset, limitPrice, multiple] = trade;
  if (multiple && multiple !== '1') throw new Error('Spot orders use 1x.');
  if (limit && !limitPrice) throw new Error('Enter a limit price.');
  if (compare(qty, 0) <= 0 || (limitPrice && compare(limitPrice, 0) <= 0)) throw new Error('Quantity and price must be positive.');
  return { action: 'trade', side: /long|buy/i.test(verb) ? 'BUY' : 'SELL', coin: requireCoin(asset), qty, type: limitPrice ? 'LIMIT' : 'MARKET', limitPrice, reply };
}
export function signalFrom(text: string, author: string, channel: string, source: Signal['source'], messageId?: string): Signal {
  const coin = coinIn(text) ?? 'ETH';
  return { id: crypto.randomUUID(), source, author, channel, text: text.slice(0, 2000), coin,
    bias: /\b(short|sell|bearish)\b/i.test(text) ? 'short' : /\b(long|buy|bullish)\b/i.test(text) ? 'long' : 'watch', timestamp: Date.now(), messageId };
}
export function quickDrafts(signal?: Signal, mark?: string): string[] {
  const coin = signal?.coin ?? 'ETH';
  const qty = { ETH: '0.05', BTC: '0.001', SOL: '0.2', BNB: '0.05', XRP: '30' }[coin];
  const target = /\b(?:watching|target|above|below)\s*\$?(\d+(?:\.\d+)?)/i.exec(signal?.text || '')?.[1] ?? (mark ? String(Number(mark)) : '');
  const first = signal?.bias === 'short' ? 'Sell' : 'Buy';
  let explicit: string | undefined;
  if (signal?.source === 'telegram' && signal.text.length <= 1000) {
    try { if (parseIntent(signal.text).action === 'trade') explicit = signal.text; }
    catch { /* Market commentary uses the suggested drafts below. */ }
  }
  return [explicit ?? `${first} ${qty} ${coin} and reply In`, `${first === 'Buy' ? 'Sell' : 'Buy'} ${qty} ${coin}`, `Reply Watching${target ? ` ${target}` : ''}`];
}
