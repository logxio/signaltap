import './style.css';
import { AudioInputSource, CreateStartUpPageContainer, ImageContainerProperty, ImageRawDataUpdate, ImageRawDataUpdateResult, MenuContainerProperty, MenuItemProperty, OsEventTypeList, RebuildPageContainer, TextContainerProperty, TextContainerUpgrade, waitForEvenAppBridge, type EvenAppBridge, type EvenHubEvent } from '@evenrealities/even_hub_sdk';
import { api, apiBase, events, pair, resumeSession, type Draft, type Receipt, type State } from './api';
import { eventTypeOf } from './events';
import { glassesRow } from './glasses-text';
import { capBar, GRAPH, paintGraph, sparkline } from './gray4';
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
let renderChain = Promise.resolve(), last = ['', '', ''];
let lastLayout = '', lastGraph = '';
let history: { symbol: string; data?: PriceHistory; refreshAt: number } | undefined;
const $ = (id: string) => document.getElementById(id)!;
const money = (n: number | undefined | null) => n == null ? 'n/a' : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const shorten = (s: string, n: number) => s.length > n ? s.slice(0, n - 1) + '…' : s;
const safeText = (id: string, value: string) => { $(id).textContent = value; };
function showError(error: unknown) { notice = error instanceof Error ? error.message : String(error); safeText('notice', notice); schedule(); }
function run(work: () => Promise<void>) { void work().catch(showError); }
const defaultDrafts = ['Buy 0.05 ETH and reply In', 'Sell 0.05 ETH', 'Reply Watching'];
function draftChoices() {
  const request = state?.discordRequests[0];
  return [ ...(request ? [{ label: request.label, requestId: request.id }] : []),
    ...(state?.drafts ?? defaultDrafts).map(label => ({ label, requestId: undefined })) ];
}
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
function lines(): [string, string, string] {
  const coin = state?.signal?.coin ?? 'ETH';
  const mark = state?.markets.find(m => m.coin === coin)?.mark;
  const live = state?.marketStatus === 'connected' && Date.now() - state.marketAt < 15000;
  const heading = { feed: 'Glance Feed', drafts: 'Drafts', positions: 'Balances & Orders', voice: 'Voice', confirm: 'Tap to Sign', receipt: 'Receipt' }[view];
  const header = `${heading}  |  Binance Spot Testnet`;
  let main = '', footer = 'Tap Voice   Swipe Drafts / Balances   2x Exit';
  if (view === 'feed') {
    const signal = state?.signal;
    const chart = history?.symbol === `${coin}USDT` ? history.data : undefined;
    const tag = chart?.status === 'live' ? ' · 24h' : chart?.status === 'cached' ? ' · 24h cached' : '';
    const price = mark ? `${coin} $${money(Number(mark))}${live ? '' : ' (cached)'}${tag}` : 'Connecting to Binance Spot Testnet…';
    main = signal ? `Discord · ${shorten(signal.author, 20)} · #${shorten(signal.channel, 18)}\n${glassesRow(signal.text.replace(/\s+/g, ' '), 2)}\n${price} · ${signal.bias.toUpperCase()}`
      : `Discord · ${state?.discordStatus === 'connected' ? 'Listening for signals' : 'Connecting…'}\n${price}\n${state?.account.equity == null ? 'Loading spot balances…' : `Spot equity $${money(state.account.equity)}`}`;
  } else if (view === 'drafts') {
    const choices = draftChoices();
    main = choices.map(({ label }, i) => `${i === Math.min(cursor, choices.length - 1) ? '>' : ' '} ${label.replace(' and reply ', ' + Reply ')}`).join('\n');
    footer = 'Swipe Select   Tap Review   2x Exit';
  } else if (view === 'positions') {
    const account = state?.account;
    const positions = account?.positions.map(p => `${p.coin} ${qty(p.qty)}`) ?? [];
    const order = account?.openOrders[0], count = account?.openOrders.length ?? 0;
    const rows = positions.length ? [positions.slice(0, 3).join('   '), positions.slice(3).join('   ')].filter(Boolean) : [];
    main = account?.equity == null ? 'Waiting for spot balances…' : [
      `${live && !state?.accountError ? 'Equity' : 'Cached equity'} $${money(account.equity)} · Free $${money(Number(account.usdt.free))} USDT`,
      ...rows,
      order ? `Orders ${count} · ${order.side} ${qty(order.qty)} ${order.coin} @ $${money(Number(order.price))}` : 'Open orders 0',
      `${posCursor === 0 ? '>' : ' '} Sell 50% ${activeHolding()?.coin ?? coin}   ${posCursor === 1 ? '>' : ' '} Sell All`,
    ].join('\n');
    footer = 'Swipe Select   Tap Review   2x Exit';
  } else if (view === 'voice') {
    main = `${mic ? 'Listening…' : busy ? 'Transcribing…' : 'Tap or hold to speak'}\n${voiceText || '“Buy 0.05 ETH and reply In”'}\nReview the draft, then tap to sign.`;
    footer = 'Release or Tap Review   Down Cancel';
  } else if (view === 'confirm' && draft) {
    const order = draft.orders[0];
    const cancelled = draft.cancellations;
    const label = draft.intent.action === 'flatten' ? 'SELL ALL FREE BALANCES'
      : draft.intent.action === 'close' ? `SELL ${draft.intent.closePercent}% ${draft.intent.coin} FREE`
      : order ? `${order.type} ${order.side} ${qty(order.qty)} ${order.coin}` : '';
    const reply = draft.intent.reply ? glassesRow(`Reply “${shorten(draft.intent.reply, 65)}”`, 2) : 'Discord receipt after execution';
    main = order ? [label, `Last $${money(Number(order.mark))}${order.limitPrice ? ` · Limit $${money(Number(order.limitPrice))}` : ''}`,
      `Notional $${money(draft.orders.reduce((n, o) => n + Number(o.notional), 0))}${draft.orders.length > 1 ? ` · ${draft.orders.length} orders` : ' · Spot 1x'}`,
      `CAP OK · $${draft.cap} per order`, reply].join('\n')
      : cancelled.length ? `CANCEL ${cancelled.length} ${cancelled[0].coin} ORDER${cancelled.length > 1 ? 'S' : ''}\n${cancelled.slice(0, 2).map(o => `#${o.orderId} ${o.side} ${qty(o.qty)} @ $${money(Number(o.price))}`).join('\n')}\n${reply}`
      : `POST TO DISCORD\n${glassesRow(`“${shorten(draft.intent.reply || '', 140)}”`, 4)}`;
    footer = busy ? 'Waiting for Binance and Discord…' : 'Tap Sign & Send   Down Cancel';
  } else if (view === 'receipt') {
    const results = receipt?.orders ?? [];
    main = [`Result ${receipt?.status.toUpperCase() || 'PENDING'}`,
      ...results.slice(0, 2).map(o => `${o.coin} ${o.status} ${o.error ?? `#${o.orderId}`}`),
      results.length > 2 ? `+${results.length - 2} orders in Audit Log` : receipt?.error ?? '',
      `Discord ${receipt?.discord.status || 'pending'}${receipt?.discord.messageId ? ` · #${receipt.discord.messageId}` : ''}`,
    ].filter(Boolean).join('\n');
    footer = 'Returning to Glance Feed…';
  }
  if (notice && view !== 'confirm' && view !== 'receipt') main = `${main}\n${shorten(notice, view === 'feed' ? 44 : 90)}`;
  return [header, main.split('\n').slice(0, view === 'feed' ? 5 : 6).map(row => glassesRow(row)).join('\n'), footer];
}
function menu() { return new MenuContainerProperty({ menuItems: ['Voice', 'Drafts', 'Balances', 'Sell All'].map((itemName, i) => new MenuItemProperty({ itemID: i + 1, itemName })) }); }
const imageSlot = { xPosition: GRAPH.x, yPosition: GRAPH.y, width: GRAPH.width, height: GRAPH.height, containerID: 4, containerName: 'chart' };
function containers(content: string[], confirm: boolean, graph: string) {
  return {
    containerTotalNum: 3 + Number(Boolean(graph)),
    textObject: content.map((text, i) => new TextContainerProperty({
      containerID: i + 1, containerName: ['header', 'main', 'footer'][i],
      xPosition: 0, yPosition: [0, 44, 246][i], width: 576, height: [42, graph === 'price' ? 160 : 200, 42][i],
      textColor: i === 1 ? 4 : 2, isEventCapture: i === 1 ? 1 : 0, paddingLength: i === 1 ? 8 : 2,
      borderWidth: i === 1 && confirm ? 2 : 0, borderColor: i === 1 && confirm ? 15 : 0, content: text,
    })),
    ...(graph ? { imageObject: [new ImageContainerProperty(imageSlot)] } : {}),
    menuObject: menu(),
  };
}
async function render() {
  const symbol = `${state?.signal?.coin ?? 'ETH'}USDT`;
  if (view === 'feed') refreshHistory(symbol);
  const content = lines(), confirm = view === 'confirm';
  const exposure = confirm ? Math.max(0, ...(draft?.orders ?? []).map(o => Number(o.notional))) : 0;
  const cap = (confirm ? draft?.cap : state?.risk.maxNotional) ?? 500, x = 4 + 232 * Math.min(1, exposure / cap);
  const graph = view === 'feed' ? 'price' : confirm && draft?.orders.length ? 'risk' : '';
  const closes = history?.symbol === symbol ? history.data?.closes ?? [] : [];
  const graphKey = graph === 'price' ? `${symbol}:${closes.join(',')}` : graph === 'risk' ? `${exposure}:${cap}` : '';
  const layout = `${confirm}:${graph}`;
  safeText('risk-exposure', `$${money(exposure)} / $${cap}`);
  $('risk-fill').setAttribute('x2', String(x)); $('risk-point').setAttribute('cx', String(x));
  ['hud-header', 'hud-main', 'hud-footer'].forEach((id, i) => safeText(id, content[i]));
  $('hud').classList.toggle('confirm', view === 'confirm'); $('hud').setAttribute('data-view', view);
  safeText('view-name', content[0].split('  |  ')[0]);
  if (!bridge || exitPending || exited) return;
  if (!started) {
    if (startupAttempted) return;
    startupAttempted = true;
    const result = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(containers(content, confirm, graph)));
    if (result !== 0) throw new Error(`Display startup returned ${result}`);
    started = true; lastLayout = layout; last = content;
  } else if (lastLayout !== layout) {
    const ok = await bridge.rebuildPageContainer(new RebuildPageContainer(containers(content, confirm, graph)));
    if (!ok) throw new Error('Display rebuild was rejected.');
    lastLayout = layout; lastGraph = ''; last = content;
  } else {
    for (let i = 0; i < 3; i++) if (last[i] !== content[i]) {
      const ok = await bridge.textContainerUpgrade(new TextContainerUpgrade({ containerID: i + 1, containerName: ['header', 'main', 'footer'][i], content: content[i] }));
      if (!ok) throw new Error('Display update was rejected.');
    }
    last = content;
  }
  if (lastGraph === graphKey) return;
  const imageData = graph === 'price' ? sparkline(closes) : graph === 'risk' ? capBar(exposure, cap) : undefined;
  paintGraph($('hud-graph') as HTMLCanvasElement, graph === 'price' && !closes.length ? undefined : imageData);
  if (imageData) {
    const { containerID, containerName } = imageSlot;
    const result = await bridge.updateImageRawData(new ImageRawDataUpdate({ containerID, containerName, imageData }));
    if (result !== ImageRawDataUpdateResult.success) {
      safeText('notice', `G2 chart update returned ${result}.`);
      return;
    }
  }
  lastGraph = graphKey;
}
function schedule() {
  if (timer !== undefined) return;
  timer = window.setTimeout(() => { timer = undefined; renderChain = renderChain.then(render).catch(error => { safeText('notice', String(error)); console.error('Display error', String(error)); }); }, 120);
}
function go(next: View) { view = next; notice = ''; safeText('notice', ''); console.info(`signaltap.view ${next}`); schedule(); }
async function review(text: string, requestId?: string) {
  if (busy || mic) return; busy = true;
  try {
    if (draft) await api('/drafts/cancel', { draftToken: draft.token });
    draft = await api<Draft>('/drafts', { text, requestId, signalId: state?.signal?.id ?? null });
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
      await review(choice.label, choice.requestId);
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
function update(next: State) {
  state = next;
  safeText('market-status', `Binance Spot Testnet · ${state.marketStatus === 'connected' ? 'live' : state.marketStatus}`);
  safeText('discord-status', `Discord · ${state.discordStatus.replaceAll('_', ' ')}`);
  safeText('wallet-status', state.accountError ? 'Spot account query interrupted'
    : state.account.equity == null ? 'Waiting for spot balances' : `$${money(state.account.equity)} spot equity`);
  safeText('wallet', state.account.equity == null ? 'Configure Testnet API credentials in .env'
    : `${qty(state.account.usdt.free)} USDT free · ${qty(state.account.usdt.locked)} locked`);
  safeText('signal-source', state.signal ? `${state.signal.author} / #${state.signal.channel} · ${state.signal.source}` : 'Waiting for Discord signals');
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
  if (state.marketError || state.accountError) showError(state.marketError ? 'Binance prices unavailable. Retrying…' : 'Spot balances unavailable. Retrying…');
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
