import './style.css';
import { AudioInputSource, CreateStartUpPageContainer, ImageContainerProperty, ImageRawDataUpdate, ImageRawDataUpdateResult, MenuContainerProperty, MenuItemProperty, OsEventTypeList, RebuildPageContainer, TextContainerProperty, TextContainerUpgrade, waitForEvenAppBridge, type EvenAppBridge, type EvenHubEvent } from '@evenrealities/even_hub_sdk';
import { api, apiBase, events, pair, resumeSession, type Draft, type Receipt, type State } from './api';
import { eventTypeOf } from './events';
import { glassesRow } from './glasses-text';
import { confirmCard, equityCard, feedCard, IMAGE, statusCard } from './gray4';
import { actionPage, imageBytes, listPage, paintPage, splitPage, textPage, type Page } from './hud';
import { readHistory } from './public-api';
import { mountPublic } from './public';
import { hasNativeBridge } from './sandbox';
import type { PriceHistory } from '../../server/binance';
type View = 'feed' | 'drafts' | 'positions' | 'voice' | 'confirm' | 'receipt';
let view: View = 'feed', cursor = 0, posCursor = 0, state: State | undefined, draft: Draft | undefined, receipt: Receipt | undefined;
let exitPending = false, exited = false, startupAttempted = false;
let bridge: EvenAppBridge | undefined, started = false, busy = false, mic = false;
let voiceText = '', notice = '', chunks: Uint8Array[] = [], bytes = 0;
let timer: number | undefined, receiptTimer: number | undefined, captureTimer: number | undefined;
let renderChain = Promise.resolve(), shown: Page | undefined, lastImage = '';
let history: { symbol: string; data?: PriceHistory; refreshAt: number } | undefined;
const $ = (id: string) => document.getElementById(id)!;
const money = (n: number | undefined | null) => n == null ? 'n/a' : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const shorten = (s: string, n: number) => s.length > n ? s.slice(0, n - 1) + '…' : s;
const safeText = (id: string, value: string) => { $(id).textContent = value; };
function showError(error: unknown) { notice = error instanceof Error ? error.message : String(error); safeText('notice', notice); schedule(); }
function run(work: () => Promise<void>) { void work().catch(showError); }
const defaultDrafts = ['Buy 0.05 ETH and reply In', 'Sell 0.05 ETH', 'Reply Watching'];
function draftChoices() { return state?.drafts ?? defaultDrafts; }
function activeHolding() {
  const holdings = state?.account.positions.filter(p => Number(p.free) > 0) ?? [];
  return holdings.find(p => p.coin === state?.signal?.coin) ?? holdings[0];
}
function qty(value: string) { return Number(value).toLocaleString('en-US', { maximumFractionDigits: 8 }); }
function refreshHistory(symbol: string) {
  if (history?.symbol === symbol && Date.now() < history.refreshAt) return;
  const request = { symbol, data: history?.symbol === symbol ? history.data : undefined, refreshAt: Infinity };
  history = request;
  void readHistory(symbol, apiBase)
    .then(data => { request.data = data; }, () => {
      if (request.data) request.data = { ...request.data, status: 'cached' };
    }).finally(() => {
      request.refreshAt = Date.now() + 30_000;
      if (request === history) schedule();
    });
}
const FOOT = 'Swipe select   Tap review   2x exit';
function page(): Page {
  const coin = state?.signal?.coin ?? 'ETH';
  const mark = Number(state?.markets.find(m => m.coin === coin)?.mark) || undefined;
  const live = state?.marketStatus === 'connected' && Date.now() - state.marketAt < 15000;
  const note = notice && view !== 'confirm' && view !== 'receipt' ? `\n${notice}` : '';
  const account = state?.account;
  if (view === 'feed') {
    const signal = state?.signal;
    const closes = history?.symbol === `${coin}USDT` ? history.data?.closes ?? [] : [];
    const main = signal ? signal.text.replace(/\s+/g, ' ')
      : state?.telegramStatus === 'connected' ? 'Listening on Telegram' : 'Connecting to Telegram…';
    const meta = signal ? `${signal.source === 'telegram' ? 'Telegram' : 'Developer'} · ${signal.author}\n#${signal.channel}\n${signal.bias.toUpperCase()} bias`
      : account?.equity == null ? 'Loading spot balances…' : `Spot equity\n$${money(account.equity)}`;
    const price = mark ?? closes.at(-1);
    return splitPage('feed', 'Feed', main, `${meta}${live || !price ? '' : '\nCached price'}${note}`, 'Tap voice   Swipe drafts   2x exit',
      { key: `feed:${coin}:${price}:${closes.join()}`, draw: () => feedCard(coin, price, closes) });
  }
  if (view === 'drafts') {
    const choices = draftChoices().map(label => label.replace(' and reply ', ' + reply '));
    return listPage('drafts', 'Drafts', notice ? [...choices.slice(0, 4), notice] : choices, Math.min(cursor, choices.length - 1), FOOT);
  }
  if (view === 'positions') {
    const holdings = account?.positions.filter(p => Number(p.qty) > 0) ?? [];
    const pairs = holdings.map(p => `${p.coin} ${qty(p.qty)}`);
    const rows = [0, 2, 4].map(i => pairs.slice(i, i + 2).join('   ')).filter(Boolean);
    const body = account?.equity == null ? 'Waiting for spot balances…'
      : `${rows.join('\n') || 'No spot holdings'}\n${qty(account.usdt.free)} USDT free${note}`;
    const order = account?.openOrders[0], count = account?.openOrders.length ?? 0;
    const slices = [...holdings.map(p => ({ coin: p.coin, usd: p.valueUsd })),
      { coin: 'USDT', usd: Number(account?.usdt.free ?? 0) + Number(account?.usdt.locked ?? 0) }];
    const orderLine = order ? `${count} OPEN · ${order.side} ${qty(order.qty)} ${order.coin}` : 'NO OPEN ORDERS';
    return actionPage('positions', live && !state?.accountError ? 'Balances' : 'Balances · cached', body,
      [`Sell 50% ${activeHolding()?.coin ?? coin}`, 'Sell all'], posCursor, FOOT,
      { key: `equity:${account?.equity}:${slices.map(s => s.usd).join()}:${orderLine}`, draw: () => equityCard(account?.equity, slices, orderLine) });
  }
  if (view === 'voice') {
    return textPage('voice', 'Voice', mic ? 'Listening…' : busy ? 'Transcribing…' : 'Hold to speak',
      `${voiceText ? `“${voiceText}”` : '“Buy 0.05 ETH and reply In”'}${note}`, 'Release review   Down cancel');
  }
  if (view === 'confirm' && draft) {
    const order = draft.orders[0];
    const footer = busy ? 'Sending to Binance…' : 'Tap sign   Down cancel';
    const reply = draft.intent.reply ? `Reply “${shorten(draft.intent.reply, 65)}”` : 'Telegram receipt after fill';
    if (order) {
      const label = draft.intent.action === 'flatten' ? 'SELL ALL FREE'
        : draft.intent.action === 'close' ? `SELL ${draft.intent.closePercent}% ${draft.intent.coin}` : `${order.side} ${qty(order.qty)} ${order.coin}`;
      const notional = draft.orders.reduce((n, o) => n + Number(o.notional), 0);
      const pricing = `${order.type === 'LIMIT' ? `Limit $${money(Number(order.limitPrice))}` : `Market · $${money(Number(order.mark))}`}`;
      return splitPage('confirm', 'Tap to sign', label,
        `${pricing}${draft.orders.length > 1 ? `\n${draft.orders.length} orders` : ''}\n${reply}`, footer,
        { key: `risk:${notional}:${draft.cap}`, draw: () => confirmCard(notional, draft!.cap) });
    }
    const cancelled = draft.cancellations;
    return cancelled.length
      ? textPage('confirm', 'Tap to sign', `Cancel ${cancelled.length} ${cancelled[0].coin} order${cancelled.length > 1 ? 's' : ''}`,
        `${cancelled.slice(0, 2).map(o => `#${o.orderId} ${o.side} ${qty(o.qty)} at $${money(Number(o.price))}`).join('\n')}\n${reply}`, footer)
      : textPage('confirm', 'Tap to sign', 'Post to Telegram', `“${shorten(draft.intent.reply || '', 140)}”`, footer);
  }
  if (view === 'receipt') {
    const results = receipt?.orders ?? [];
    const first = results[0];
    const status = first?.status ?? receipt?.status.toUpperCase() ?? 'PENDING';
    const telegram = `Telegram ${receipt?.telegram.status || 'pending'}${receipt?.telegram.messageId ? ` · #${receipt.telegram.messageId}` : ''}`;
    const extra = results.length > 1 ? `\n+${results.length - 1} more in audit log` : receipt?.error ? `\n${receipt.error}` : '';
    const detail = first?.executedQty && Number(first.executedQty) > 0
      ? `${first.coin} ${qty(first.executedQty)}${first.avgFillPrice ? ` AT $${money(Number(first.avgFillPrice))}` : ''}` : first?.error ?? '';
    return splitPage('receipt', 'Receipt', receipt?.status === 'rejected' ? 'Not executed' : 'Signed and sent',
      `${telegram}${extra}`, 'Returning to feed…',
      { key: `receipt:${receipt?.id}`, draw: () => statusCard(first?.orderId ? `ORDER #${first.orderId}` : 'RESULT', status, detail.toUpperCase()) });
  }
  return textPage('feed', 'Feed', 'SignalTap', 'Connecting to Binance Spot Testnet…', '');
}
function menu() { return new MenuContainerProperty({ menuItems: ['Voice', 'Drafts', 'Balances', 'Sell All'].map((itemName, i) => new MenuItemProperty({ itemID: i + 1, itemName })) }); }
const IMAGE_ID = 9, IMAGE_NAME = 'card';
function containers(next: Page) {
  return {
    containerTotalNum: next.slots.length + Number(Boolean(next.image)),
    textObject: next.slots.map((slot, i) => new TextContainerProperty({
      containerID: i + 1, containerName: slot.name, xPosition: slot.x, yPosition: slot.y, width: slot.w, height: slot.h,
      textColor: slot.color, isEventCapture: slot.capture ? 1 : 0, paddingLength: 0, borderWidth: 0, content: slot.text,
    })),
    ...(next.image ? { imageObject: [new ImageContainerProperty({ xPosition: IMAGE.x, yPosition: IMAGE.y, width: IMAGE.width, height: IMAGE.height, containerID: IMAGE_ID, containerName: IMAGE_NAME })] } : {}),
    menuObject: menu(),
  };
}
async function render() {
  const symbol = `${state?.signal?.coin ?? 'ETH'}USDT`;
  if (view === 'feed') refreshHistory(symbol);
  const next = page();
  const exposure = view === 'confirm' ? draft?.orders.reduce((n, o) => n + Number(o.notional), 0) ?? 0 : 0;
  const cap = (view === 'confirm' ? draft?.cap : state?.risk.maxNotional) ?? 500;
  safeText('risk-exposure', `$${money(exposure)} / $${cap}`);
  $('risk-fill').style.transform = `scaleX(${Math.min(1, exposure / cap)})`;
  paintPage($('hud') as HTMLCanvasElement, next);
  $('hud').setAttribute('data-view', view);
  safeText('view-name', next.slots[0].text);
  if (!bridge || exitPending || exited) return;
  if (!started) {
    if (startupAttempted) return;
    startupAttempted = true;
    const result = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(containers(next)));
    if (result !== 0) throw new Error(`Display startup returned ${result}`);
    started = true; lastImage = '';
  } else if (shown?.key !== next.key) {
    const ok = await bridge.rebuildPageContainer(new RebuildPageContainer(containers(next)));
    if (!ok) throw new Error('Display rebuild was rejected.');
    lastImage = '';
  } else {
    for (const [i, slot] of next.slots.entries()) {
      const before = shown.slots[i];
      if (before.text === slot.text && before.color === slot.color) continue;
      const ok = await bridge.textContainerUpgrade(new TextContainerUpgrade({ containerID: i + 1, containerName: slot.name, content: slot.text, textColor: slot.color }));
      if (!ok) throw new Error('Display update was rejected.');
    }
  }
  shown = next;
  if (!next.image || lastImage === next.image.key) return;
  const result = await bridge.updateImageRawData(new ImageRawDataUpdate({ containerID: IMAGE_ID, containerName: IMAGE_NAME, imageData: imageBytes(next.image) }));
  if (result !== ImageRawDataUpdateResult.success) {
    safeText('notice', `G2 card update returned ${result}.`);
    return;
  }
  lastImage = next.image.key;
}
function schedule() {
  if (timer !== undefined) return;
  timer = window.setTimeout(() => { timer = undefined; renderChain = renderChain.then(render).catch(error => { safeText('notice', String(error)); console.error('Display error', String(error)); }); }, 120);
}
function go(next: View) { view = next; notice = ''; safeText('notice', ''); console.info(`signaltap.view ${next}`); schedule(); }
async function review(text: string) {
  if (busy || mic) return; busy = true;
  try {
    if (draft) await api('/drafts/cancel', { draftToken: draft.token });
    draft = await api<Draft>('/drafts', { text, signalId: state?.signal?.id ?? null });
    go('confirm');
  }
  finally { busy = false; schedule(); }
}
async function startVoice() {
  if (busy || mic) return;
  chunks = []; bytes = 0; voiceText = ''; go('voice');
  if (!bridge) throw new Error('Connect the glasses bridge or use the text intent console.');
  const ok = await bridge.audioControl(true, AudioInputSource.Glasses);
  if (!ok) throw new Error('Microphone access was rejected.');
  mic = true; captureTimer = window.setTimeout(() => run(stopVoice), 29000); schedule();
}
async function stopVoice() {
  if (!mic || busy) return; mic = false; clearTimeout(captureTimer);
  await bridge?.audioControl(false, AudioInputSource.Glasses); busy = true; schedule();
  try {
    if (!bytes) throw new Error('No audio captured. Hold to speak or use the text intent console.');
    const pcm = new Uint8Array(bytes); let offset = 0; for (const chunk of chunks) { pcm.set(chunk, offset); offset += chunk.length; }
    const result = await api<{ text: string; command: string }>('/voice/transcribe', pcm, true); voiceText = result.text;
    busy = false; await review(result.command);
  } finally { busy = false; chunks = []; schedule(); }
}
async function cancelVoice() { mic = false; chunks = []; bytes = 0; clearTimeout(captureTimer); await bridge?.audioControl(false, AudioInputSource.Glasses); go('positions'); }
async function input(action: string, glassesTap = false) {
  if (action === 'double_click') { if (exitPending || exited) return; console.info('signaltap.exit requested mode=1'); if (mic) await cancelVoice(); exitPending = true; await renderChain; const accepted = await bridge?.shutDownPageContainer(1); if (!accepted) exitPending = false; console.info(`signaltap.exit acknowledged mode=1 accepted=${accepted}`); return; }
  if (busy || view === 'receipt') return;
  if (action === 'long_press') { if (view === 'feed' || view === 'voice') await startVoice(); return; }
  if (action === 'long_press_release') { if (mic) await stopVoice(); return; }
  if (action === 'up') {
    if (view === 'feed') go('positions');
    else if (view === 'drafts') { if (cursor > 0) cursor--; else go('feed'); }
    else if (view === 'positions') { if (posCursor > 0) posCursor--; else { cursor = draftChoices().length - 1; go('drafts'); } }
    schedule(); return;
  }
  if (action === 'down') {
    if (view === 'confirm') { const token = draft?.token; draft = undefined; go('positions'); if (token) await api('/drafts/cancel', { draftToken: token }); }
    else if (view === 'feed') { cursor = 0; go('drafts'); }
    else if (view === 'drafts') { if (cursor < draftChoices().length - 1) cursor++; else { posCursor = 0; go('positions'); } }
    else if (view === 'positions') { if (posCursor === 0) posCursor = 1; else go('feed'); }
    else if (view === 'voice') await cancelVoice();
    schedule(); return;
  }
  if (action === 'click') {
    if (view === 'feed') await startVoice();
    else if (view === 'voice') { if (mic) await stopVoice(); else await startVoice(); }
    else if (view === 'drafts') {
      const choices = draftChoices(), choice = choices[Math.min(cursor, choices.length - 1)];
      await review(choice);
    }
    else if (view === 'positions') await review(posCursor === 1 ? 'flatten all' : `close 50% ${activeHolding()?.coin ?? state?.signal?.coin ?? 'ETH'}`);
    else if (view === 'confirm' && draft) {
      if (!glassesTap) throw new Error('Tap the glasses touchpad to sign.');
      if (draft.expiresAt <= Date.now()) throw new Error('Draft expired. Swipe down and create a new confirmation.');
      busy = true; schedule();
      try { receipt = await api<Receipt>('/execute', { draftToken: draft.token, physicalTapConfirmed: true }); draft = undefined; go('receipt'); clearTimeout(receiptTimer); receiptTimer = window.setTimeout(() => go('feed'), 3000); }
      catch (error) { draft = undefined; go('feed'); throw error; }
      finally { busy = false; schedule(); }
    }
  }
}
async function route(event: EvenHubEvent) {
  const pcm = event.audioEvent?.audioPcm;
  if (mic && pcm && bytes + pcm.length <= 960000) { chunks.push(new Uint8Array(pcm)); bytes += pcm.length; }
  const types = [eventTypeOf(event.sysEvent), eventTypeOf(event.textEvent)];
  if (types.includes(OsEventTypeList.DOUBLE_CLICK_EVENT)) { await input('double_click'); return; }
  if (types.includes(OsEventTypeList.SCROLL_TOP_EVENT)) { await input('up'); return; }
  if (types.includes(OsEventTypeList.SCROLL_BOTTOM_EVENT)) { await input('down'); return; }
  if (types.includes(OsEventTypeList.LONG_PRESS_EVENT)) { await input('long_press'); return; }
  if (types.includes(OsEventTypeList.LONG_PRESS_RELEASE_EVENT)) { await input('long_press_release'); return; }
  if (types.includes(OsEventTypeList.FOREGROUND_EXIT_EVENT) && exitPending) { exitPending = false; schedule(); return; }
  if (types.includes(OsEventTypeList.SYSTEM_EXIT_EVENT) || types.includes(OsEventTypeList.ABNORMAL_EXIT_EVENT)) { await bridge?.audioControl(false); mic = false; exited = true; clearTimeout(captureTimer); return; }
  if (event.menuItemClickEvent) {
    const id = event.menuItemClickEvent.itemID;
    if (id === 1) await startVoice();
    if (id === 2) { cursor = 0; go('drafts'); }
    if (id === 3) go('positions');
    if (id === 4) await review('flatten all');
    return;
  }
  if (types.includes(OsEventTypeList.CLICK_EVENT)) await input('click', true);
}
const PRICES_DOWN = 'Binance prices unavailable. Retrying…', BALANCES_DOWN = 'Spot balances unavailable. Retrying…';
function update(next: State) {
  state = next;
  safeText('market-status', `Binance Spot Testnet · ${state.marketStatus === 'connected' ? 'live' : state.marketStatus}`);
  safeText('telegram-status', `Telegram · ${state.telegramStatus.replaceAll('_', ' ')}`);
  safeText('wallet-status', state.accountError ? 'Spot account query interrupted'
    : state.account.equity == null ? 'Waiting for spot balances' : `$${money(state.account.equity)} spot equity`);
  safeText('wallet', state.account.equity == null ? 'Configure Testnet API credentials in .env'
    : `${qty(state.account.usdt.free)} USDT free · ${qty(state.account.usdt.locked)} locked`);
  safeText('signal-source', state.signal ? `${state.signal.author} / #${state.signal.channel} · ${state.signal.source}` : 'Waiting for Telegram signals');
  safeText('signal-text', state.signal?.text || 'Messages about ETH, BTC, SOL, BNB and XRP appear here.');
  const rows = [...state.account.positions.map(p => `${p.coin} · ${qty(p.qty)} · $${money(p.valueUsd)}`),
    ...state.account.openOrders.map(o => `${o.side} ${qty(o.qty)} ${o.coin} @ $${money(Number(o.price))} · ${o.status} #${o.orderId}`)];
  $('balance-rows').replaceChildren(...rows.map(text => { const row = document.createElement('li'); row.textContent = text; return row; }));
  $('market-tape').replaceChildren(...state.markets.map(m => {
    const item = document.createElement('div'), name = document.createElement('span'), price = document.createElement('strong');
    name.textContent = m.coin; price.textContent = `$${money(Number(m.mark))}`; item.append(name, price); return item;
  }));
  if (document.activeElement !== $('cap')) ($('cap') as HTMLInputElement).value = String(state.risk.maxNotional);
  safeText('voice-status', `Voice · ${state.voiceStatus.replaceAll('_', ' ')}`);
  const feedError = state.marketError ? PRICES_DOWN : state.accountError ? BALANCES_DOWN : '';
  if (feedError) showError(feedError);
  else if (notice === PRICES_DOWN || notice === BALANCES_DOWN) { notice = ''; safeText('notice', ''); }
  schedule();
}
function log(row: unknown) {
  const line = document.createElement('div');
  line.textContent = JSON.stringify(row);
  $('audit').prepend(line);
  while ($('audit').children.length > 200) $('audit').lastChild?.remove();
}
for (const element of document.querySelectorAll<HTMLElement>('[data-action]')) element.onclick = () => run(() => input(element.dataset.action!));
$('risk-form').onsubmit = e => { e.preventDefault(); run(async () => {
  await api('/risk', { maxNotional: Number(($('cap') as HTMLInputElement).value) });
  safeText('notice', 'Cap saved. Pending drafts cleared.');
}); };
$('signal-form').onsubmit = e => { e.preventDefault(); run(async () => { await api('/signals', { text: ($('signal-input') as HTMLTextAreaElement).value }); go('feed'); }); };
$('intent-form').onsubmit = e => { e.preventDefault(); run(() => review(($('intent-input') as HTMLInputElement).value)); };
let stream: AbortController | undefined;
async function connect() {
  stream?.abort();
  const controller = new AbortController();
  stream = controller;
  const initial = await api<State>('/state');
  update(initial);
  if (initial.pairingCode) await pair(initial.pairingCode);
  const rows = await api<unknown[]>('/logs');
  $('audit').replaceChildren();
  rows.forEach(log);
  $('pair-form').hidden = true;
  void events((name, payload) => {
    if (name === 'state') update(JSON.parse(payload));
    if (name === 'audit') log(JSON.parse(payload));
  }, () => {
    if (state) state.marketStatus = 'disconnected';
    showError('Backend connection interrupted. Pair again if your session expired.');
    $('pair-form').hidden = false;
  }, controller.signal);
}
$('pair-form').onsubmit = e => {
  e.preventDefault();
  run(async () => { await pair(($('pair-input') as HTMLInputElement).value); await connect(); safeText('notice', 'Paired.'); });
};
const ledgerPage = /^\/ledger\/?$/.test(location.pathname);
if (ledgerPage) mountPublic(true);
else {
  const unmount = hasNativeBridge(window) ? undefined : mountPublic(false);
  function connectBridge() {
    if (!hasNativeBridge(window)) return;
    window.removeEventListener('flutterInAppWebViewPlatformReady', connectBridge);
    window.removeEventListener('evenAppBridgeReady', connectBridge);
    void waitForEvenAppBridge().then(b => {
      unmount?.();
      bridge = b;
      $('companion').hidden = false;
      safeText('bridge-status', 'G2 connected');
      bridge.onEvenHubEvent(event => run(() => route(event)));
      resumeSession();
      run(async () => { try { await connect(); } catch (error) { $('pair-form').hidden = false; showError(error); } });
      schedule();
    }).catch(showError);
  }
  window.addEventListener('flutterInAppWebViewPlatformReady', connectBridge);
  window.addEventListener('evenAppBridgeReady', connectBridge);
  connectBridge();
}
window.addEventListener('beforeunload', () => { stream?.abort(); if (mic) void bridge?.audioControl(false); });
