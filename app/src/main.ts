import './style.css';
import { AudioInputSource, CreateStartUpPageContainer, MenuContainerProperty, MenuItemProperty, OsEventTypeList, RebuildPageContainer, TextContainerProperty, TextContainerUpgrade, waitForEvenAppBridge, type EvenAppBridge, type EvenHubEvent } from '@evenrealities/even_hub_sdk';
import { api, apiBase, pair, type Draft, type Receipt, type State } from './api';
import { eventTypeOf } from './events';
type View = 'feed' | 'drafts' | 'positions' | 'voice' | 'confirm' | 'receipt';
let view: View = 'feed', cursor = 0, posCursor = 0, state: State | undefined, draft: Draft | undefined, receipt: Receipt | undefined;
let exitPending = false, exited = false, startupAttempted = false;
let bridge: EvenAppBridge | undefined, started = false, framed = false, busy = false, mic = false;
let voiceText = '', notice = '', chunks: Uint8Array[] = [], bytes = 0;
let timer: number | undefined, receiptTimer: number | undefined, captureTimer: number | undefined;
let renderChain = Promise.resolve(), last = ['', '', ''];
const $ = (id: string) => document.getElementById(id)!;
const money = (n: number | undefined | null) => n == null ? 'n/a' : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const shorten = (s: string, n: number) => s.length > n ? s.slice(0, n - 1) + '…' : s;
const safeText = (id: string, value: string) => { $(id).textContent = value; };
function showError(error: unknown) { notice = error instanceof Error ? error.message : String(error); safeText('notice', notice); schedule(); }
function run(work: () => Promise<void>) { void work().catch(showError); }
function lines(): [string, string, string] {
  const coin = state?.signal?.coin || 'ETH', market = state?.markets.find(m => m.coin === coin);
  const marketLive = state?.marketStatus === 'connected' && Date.now() - state.marketAt < 15000;
  const freshness = market && !marketLive ? ' CACHED' : '';
  const header = `${coin}${freshness} $${money(market?.mark)}  |  ${state?.account.equity == null ? 'TESTNET' : `NAV $${money(state.account.equity)}`}  |  ${view.toUpperCase()}`;
  let main = '', footer = '[TAP] Voice  [SWIPE] Drafts/Pos  [2x] Exit';
  if (view === 'feed') {
    main = state?.signal ? `${state.signal.author} · #${state.signal.channel}\n${shorten(state.signal.text.replace(/\s+/g, ' '), 135)}\n${coin} · ${state.signal.bias.toUpperCase()} · $${money(market?.mark)}` : `SignalTap\nPair ${state?.pairingCode || '······'} · Discord ${state?.discordStatus === 'connected' ? 'ready' : 'setup required'}\n${market ? `${coin} ${marketLive ? 'live' : 'cached'} mark $${money(market.mark)}` : 'Connecting to Hyperliquid Testnet…'}\nSwipe for silent drafts or positions`;
  } else if (view === 'drafts') {
    main = `SILENT QUICK DRAFTS\n${(state?.drafts || ['Long 0.05 ETH 2x and reply In', 'Short 0.05 ETH 2x', 'Reply Watching']).map((d, i) => `${i === cursor ? '>' : ' '} ${d.replace(' and reply ', ' + Reply ')}`).join('\n')}`;
    footer = '[UP/DOWN] Select  [TAP] Review  [2x] Exit';
  } else if (view === 'positions') {
    const positions = state?.account.positions || [];
    const rows = positions.slice(0, 2).map(p => {
      const mark = state?.markets.find(m => m.coin === p.coin)?.mark;
      const distance = mark && p.liquidation ? Math.abs(mark - p.liquidation) / mark : null;
      const bars = distance == null ? null : Math.max(0, Math.min(6, Math.round(distance * 12)));
      return `${p.coin} ${p.size > 0 ? '+' : ''}${p.size}  PnL $${money(p.pnl)}\n${bars === null ? 'Liq unavailable' : `Liq ${'━'.repeat(bars)}${'─'.repeat(6 - bars)} ${Math.round(distance! * 100)}%`}`;
    }).join('\n');
    main = `POSITIONS · NAV $${money(state?.account.equity)}\n${rows || (state?.account.address ? 'No open positions · Testnet' : 'Wallet setup required · run gen-wallet')}\n${posCursor === 0 ? '>' : ' '} Close 50%    ${posCursor === 1 ? '>' : ' '} Flatten All`;
    footer = '[UP/DOWN] Select  [TAP] Review  [2x] Exit';
  } else if (view === 'voice') {
    main = `VOICE INTENT\n${mic ? 'Listening · hold to speak' : busy ? 'Transcribing…' : 'Tap or hold to speak'}\n${voiceText || '“Long 0.1 ETH 3x and reply I’m in”'}\nEvery action needs a physical tap.`;
    footer = '[RELEASE/TAP] Review  [DOWN] Cancel';
  } else if (view === 'confirm' && draft) {
    const o = draft.orders[0], orders = draft.orders.length;
    main = o ? `CONFIRM · ${draft.intent.action === 'flatten' ? `FLATTEN ${orders} POSITIONS` : `${o.side.toUpperCase()} ${o.size} ${o.coin} ${o.leverage}x`}\nMark $${money(o.mark)} · Limit $${money(Number(o.price))}\nNotional $${money(draft.orders.reduce((s, o) => s + o.notional, 0))}${o.reduceOnly ? ' · Reduce only' : ''}\nCAP OK <= $${draft.cap} each · ${draft.maxLeverage}x max\n${draft.intent.reply ? `Reply: “${shorten(draft.intent.reply, 65)}”` : 'Discord receipt on execution'}` : `CONFIRM REPLY\n“${shorten(draft.intent.reply || '', 140)}”\nCAP OK <= $${draft.cap} · no trade`;
    footer = busy ? 'Executing · awaiting actual receipts…' : '[TAP] Sign & Send  [DOWN] Cancel';
  } else if (view === 'receipt') {
    main = `ATOMIC RECEIPT · ${receipt?.status.toUpperCase() || 'PENDING'}\n${receipt?.orders.map(o => `${o.coin} ${o.status.toUpperCase()} ${o.orderId != null ? `#${o.orderId} @ ${o.averagePrice || 'pending'}` : shorten(o.error || 'No order', 100)}`).join('\n') || 'Reply only'}\nDiscord: ${receipt?.discord.status || 'pending'}${receipt?.discord.messageId ? ` #${receipt.discord.messageId}` : ''}`;
    footer = 'Returning to Signal Feed…';
  }
  if (notice && view !== 'confirm' && view !== 'receipt') main = `${main}\n${shorten(notice, 90)}`;
  return [header, main, footer];
}
function menu() { return new MenuContainerProperty({ menuItems: ['Voice', 'Drafts', 'Positions', 'Flatten All'].map((itemName, i) => new MenuItemProperty({ itemID: i + 1, itemName })) }); }
function containers(content: string[]) {
  return content.map((text, i) => new TextContainerProperty({ containerID: i + 1, containerName: ['header', 'main', 'footer'][i], xPosition: 0, yPosition: [0, 44, 246][i], width: 576, height: [42, 200, 42][i], textColor: i === 1 ? 4 : 2, isEventCapture: i === 1 ? 1 : 0, paddingLength: i === 1 ? 8 : 2, borderWidth: i === 1 && view === 'confirm' ? 2 : 0, borderColor: i === 1 && view === 'confirm' ? 15 : 0, content: text }));
}
async function render() {
  const content = lines();
  const exposure = view === 'confirm' ? Math.max(0, ...draft!.orders.map(o => o.notional)) : 0;
  const cap = state?.risk.maxNotional || 500, x = 4 + 232 * Math.min(1, exposure / cap);
  safeText('risk-exposure', `$${money(exposure)} / $${cap}`);
  $('risk-fill').setAttribute('x2', String(x)); $('risk-point').setAttribute('cx', String(x));
  ['hud-header', 'hud-main', 'hud-footer'].forEach((id, i) => safeText(id, content[i]));
  $('hud').classList.toggle('confirm', view === 'confirm'); $('hud').setAttribute('data-view', view);
  safeText('view-name', view === 'feed' ? 'Signal Feed' : view === 'confirm' ? 'Tap to Sign' : view.charAt(0).toUpperCase() + view.slice(1));
  if (!bridge || exitPending || exited) return;
  if (!started) {
    if (startupAttempted) return;
    startupAttempted = true;
    const result = await bridge.createStartUpPageContainer(new CreateStartUpPageContainer({ containerTotalNum: 3, textObject: containers(content), menuObject: menu() }));
    if (result !== 0) throw new Error(`Display startup returned ${result}`);
    started = true; framed = view === 'confirm'; last = content;
  } else if (framed !== (view === 'confirm')) {
    const ok = await bridge.rebuildPageContainer(new RebuildPageContainer({ containerTotalNum: 3, textObject: containers(content), menuObject: menu() }));
    if (!ok) throw new Error('Display rebuild was rejected.');
    framed = view === 'confirm'; last = content;
  } else {
    for (let i = 0; i < 3; i++) if (last[i] !== content[i]) {
      const ok = await bridge.textContainerUpgrade(new TextContainerUpgrade({ containerID: i + 1, containerName: ['header', 'main', 'footer'][i], content: content[i] }));
      if (!ok) throw new Error('Display update was rejected.');
    }
    last = content;
  }
}
function schedule() {
  if (timer !== undefined) return;
  timer = window.setTimeout(() => { timer = undefined; renderChain = renderChain.then(render).catch(error => { safeText('notice', String(error)); console.error('Display error', String(error)); }); }, 120);
}
function go(next: View) { view = next; notice = ''; safeText('notice', ''); console.info(`signaltap.view ${next}`); schedule(); }
async function review(text: string) {
  if (busy) return; busy = true;
  try { draft = await api<Draft>('/drafts', { text, signalId: state?.signal?.id }); go('confirm'); }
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
    const result = await api<{ text: string }>('/voice/transcribe', pcm, true); voiceText = result.text;
    busy = false; await review(result.text);
  } finally { busy = false; chunks = []; schedule(); }
}
async function cancelVoice() { mic = false; chunks = []; bytes = 0; clearTimeout(captureTimer); await bridge?.audioControl(false, AudioInputSource.Glasses); go('positions'); }
async function input(action: string) {
  if (action === 'double_click') { console.info('signaltap.exit requested mode=1'); if (mic) await cancelVoice(); exitPending = true; await renderChain; const accepted = await bridge?.shutDownPageContainer(1); if (!accepted) exitPending = false; console.info(`signaltap.exit acknowledged mode=1 accepted=${accepted}`); return; }
  if (busy || view === 'receipt') return;
  if (action === 'long_press') { if (view === 'feed' || view === 'voice') await startVoice(); return; }
  if (action === 'long_press_release') { if (mic) await stopVoice(); return; }
  if (action === 'up') {
    if (view === 'feed') go('positions');
    else if (view === 'drafts') { if (cursor > 0) cursor--; else go('feed'); }
    else if (view === 'positions') { if (posCursor > 0) posCursor--; else { cursor = 2; go('drafts'); } }
    schedule(); return;
  }
  if (action === 'down') {
    if (view === 'confirm') { const token = draft?.token; draft = undefined; go('positions'); if (token) await api('/drafts/cancel', { draftToken: token }); }
    else if (view === 'feed') { cursor = 0; go('drafts'); }
    else if (view === 'drafts') { if (cursor < 2) cursor++; else { posCursor = 0; go('positions'); } }
    else if (view === 'positions') { if (posCursor === 0) posCursor = 1; else go('feed'); }
    else if (view === 'voice') await cancelVoice();
    schedule(); return;
  }
  if (action === 'click') {
    if (view === 'feed') await startVoice();
    else if (view === 'voice') { if (mic) await stopVoice(); else await startVoice(); }
    else if (view === 'drafts') await review(state?.drafts[cursor] || 'Reply Watching');
    else if (view === 'positions') await review(posCursor === 1 ? 'flatten all' : `close 50% ${state?.account.positions[0]?.coin || state?.signal?.coin || 'ETH'}`);
    else if (view === 'confirm' && draft) {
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
  if (types.includes(OsEventTypeList.CLICK_EVENT)) await input('click');
}
function update(next: State) {
  state = next; safeText('pair-code', state.pairingCode); safeText('market-status', state.marketStatus === 'connected' ? 'Live · Hyperliquid Testnet' : `Hyperliquid · ${state.marketStatus}`);
  safeText('discord-status', `Discord · ${state.discordStatus.replaceAll('_', ' ')}`); safeText('wallet', state.account.address || 'Create a Testnet wallet: npm run gen-wallet');
  safeText('wallet-status', state.accountError ? 'Account query interrupted' : state.account.equity === 0 ? 'Faucet required · 0 test USDC' : state.account.equity == null ? state.account.address ? 'Querying Testnet balance' : 'Wallet setup required' : `$${money(state.account.equity)} equity`);
  safeText('signal-source', state.signal ? `${state.signal.author} / #${state.signal.channel} · ${state.signal.source}` : 'Waiting for Discord alpha'); safeText('signal-text', state.signal?.text || 'Connect your Alpha channel or inject a development signal.');
  $('market-tape').replaceChildren(...state.markets.map(m => { const item = document.createElement('div'); const name = document.createElement('span'); name.textContent = m.coin; const price = document.createElement('strong'); price.textContent = `$${money(m.mark)}`; item.append(name, price); return item; }));
  if (document.activeElement !== $('cap')) ($('cap') as HTMLInputElement).value = String(state.risk.maxNotional);
  if (document.activeElement !== $('leverage')) ($('leverage') as HTMLInputElement).value = String(state.risk.maxLeverage);
  safeText('voice-status', `Voice · ${state.voiceStatus.replaceAll('_', ' ')}`);
  if (state.marketError || state.accountError) showError(state.marketError ? 'Hyperliquid Testnet is unreachable. Retrying automatically.' : 'Account query is unavailable. Retrying automatically.');
  schedule();
}
function log(row: unknown) { const line = document.createElement('div'); line.textContent = JSON.stringify(row); $('audit').prepend(line); while ($('audit').children.length > 200) $('audit').lastChild?.remove(); }
for (const element of document.querySelectorAll<HTMLElement>('[data-action]')) element.onclick = () => run(() => input(element.dataset.action!));
$('risk-form').onsubmit = e => { e.preventDefault(); run(async () => { await api('/risk', { maxNotional: Number(($('cap') as HTMLInputElement).value), maxLeverage: Number(($('leverage') as HTMLInputElement).value) }); safeText('notice', 'Risk limits saved. Pending confirmations cleared.'); }); };
$('signal-form').onsubmit = e => { e.preventDefault(); run(async () => { await api('/signals', { text: ($('signal-input') as HTMLTextAreaElement).value }); go('feed'); }); };
$('intent-form').onsubmit = e => { e.preventDefault(); run(() => review(($('intent-input') as HTMLInputElement).value)); };
$('pair-button').onclick = () => run(async () => { if (state) { await pair(state.pairingCode); safeText('notice', 'Paired · ready to draft'); } });
run(async () => {
  const initial = await api<State>('/state'); update(initial);
  // The local companion and glasses share one backend session.
  await pair(initial.pairingCode);
  const rows = await api<unknown[]>('/logs'); rows.forEach(log);
  const stream = new EventSource(`${apiBase}/api/events`);
  stream.addEventListener('state', event => update(JSON.parse((event as MessageEvent).data)));
  stream.addEventListener('signal', async event => { if (state) { state.signal = JSON.parse((event as MessageEvent).data); } try { update(await api<State>('/state')); } catch (error) { showError(error); } });
  stream.addEventListener('audit', event => log(JSON.parse((event as MessageEvent).data)));
  stream.onerror = () => { if (state) state.marketStatus = 'disconnected'; showError('Backend connection interrupted. Reconnecting…'); };
});
void waitForEvenAppBridge().then(b => { bridge = b; safeText('bridge-status', 'G2 connected'); bridge.onEvenHubEvent(event => run(() => route(event))); schedule(); }).catch(showError);
window.addEventListener('beforeunload', () => { if (mic) void bridge?.audioControl(false); });
schedule();
