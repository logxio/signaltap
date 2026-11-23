import { COINS, type Coin, type Intent, type Signal } from './types';
export function coinIn(text: string): Coin | undefined { return COINS.find(c => new RegExp(`\\b${c}\\b`, 'i').test(text)); }
export function parseIntent(input: string, contextCoin?: Coin): Intent {
  const text = input.trim().replace(/[’‘]/g, "'");
  if (!text || text.length > 1000) throw new Error('Enter a command up to 1000 characters.');
  const replyAt = /\b(?:and\s+)?reply\b/i.exec(text);
  let reply: string | undefined;
  let command = text;
  if (replyAt) {
    reply = text.slice(replyAt.index + replyAt[0].length).trim().replace(/^to\s+\S+\s+/i, '').replace(/^["']|["']$/g, '');
    // A named addressee is outside the message when followed by an explicit first-person response.
    reply = reply.replace(/^[a-z][\w.-]*,?\s+(?=i(?:'m\b|\s+(?:am|will)\b))/i, '');
    if (!reply) throw new Error('Reply text is empty.');
    command = text.slice(0, replyAt.index).trim().replace(/,$/, '').trimEnd();
    if (!command) return { action: 'reply', reply };
  }
  command = command.replace(/\.$/, '');
  if (/^(?:flatten\s+all|close\s+all(?:\s+positions)?)$/i.test(command)) return { action: 'flatten', reply };
  const close = /^(?:close|reduce)\s+(\d+(?:\.\d+)?)\s*%\s*([a-z]+)?$/i.exec(command);
  if (close) {
    const coin = close[2]?.toUpperCase() as Coin | undefined ?? contextCoin;
    const closePercent = Number(close[1]);
    if (!coin || !COINS.includes(coin)) throw new Error('Choose ETH, BTC, SOL, HYPE or ARB.');
    if (closePercent <= 0 || closePercent > 100) throw new Error('Close percentage must be between 0 and 100.');
    return { action: 'close', coin, closePercent, reply };
  }
  const trade = /^(long|short|buy|sell)\s+(\d+(?:\.\d+)?)\s+([a-z]+)(?:\s*(\d+)\s*x)?$/i.exec(command);
  if (!trade) throw new Error('Use: long 0.1 ETH 3x, close 50% ETH, flatten all, or reply Watching 3200.');
  const coin = trade[3].toUpperCase() as Coin;
  if (!COINS.includes(coin)) throw new Error('Choose ETH, BTC, SOL, HYPE or ARB.');
  const size = Number(trade[2]), leverage = Number(trade[4] || 2);
  if (!Number.isFinite(size) || size <= 0) throw new Error('Size must be positive.');
  return { action: 'trade', side: /long|buy/i.test(trade[1]) ? 'long' : 'short', coin, size, leverage, reply };
}
export function signalFrom(text: string, author: string, channel: string, source: Signal['source'], messageId?: string): Signal {
  const coin = coinIn(text) ?? 'ETH';
  return { id: crypto.randomUUID(), source, author, channel, text: text.slice(0, 2000), coin,
    bias: /\b(short|sell|bearish)\b/i.test(text) ? 'short' : /\b(long|buy|bullish)\b/i.test(text) ? 'long' : 'watch', timestamp: Date.now(), messageId };
}
export function quickDrafts(signal?: Signal, mark?: number, maxLeverage = 2): string[] {
  const coin = signal?.coin ?? 'ETH';
  const size = { ETH: '0.05', BTC: '0.001', SOL: '0.2', HYPE: '0.3', ARB: '100' }[coin];
  const target = /\b(?:watching|target|above|below)\s*\$?(\d+(?:\.\d+)?)/i.exec(signal?.text || '')?.[1] ?? (mark ? String(Number(mark.toPrecision(5))) : '');
  const leverage = Math.min(2, maxLeverage);
  const first = signal?.bias === 'short' ? 'Short' : 'Long';
  return [`${first} ${size} ${coin} ${leverage}x and reply In`, `${first === 'Long' ? 'Short' : 'Long'} ${size} ${coin} ${leverage}x`, `Reply Watching${target ? ` ${target}` : ''}`];
}
