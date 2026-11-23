import type { PublicLedger } from '../../server/ledger';
import type { PriceHistory } from '../../server/binance';
import { capBar, GRAPH, paintGraph, sparkline } from './gray4';
import { readHistory, readLedger } from './public-api';
import { previewGesture, type Gesture, type SandboxView } from './sandbox';

const $ = (id: string) => document.getElementById(id)!;
const headings: Record<SandboxView, string> = {
  feed: 'Glance Feed', drafts: 'Drafts', confirm: 'Tap to Sign', positions: 'Balances & Orders',
  voice: 'Voice Demo', receipt: 'Demo Receipt', exit: 'Exit Preview',
};
const auditStatus = {
  live: 'Live exchange history',
  partial: 'Exchange history partially refreshed',
  audit: 'Saved order receipts',
  unavailable: 'Exchange history unavailable',
};
const orderTime = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function mountPublic(onLedgerPage: boolean) {
  const root = $('public');
  root.hidden = false;
  root.classList.toggle('ledger-page', onLedgerPage);
  $('demo-main').hidden = onLedgerPage;
  $('public-title').textContent = onLedgerPage ? 'Binance Spot Testnet ledger' : 'Try SignalTap';
  $('ledger-title').hidden = onLedgerPage;
  $('public-link').textContent = onLedgerPage ? 'Open the G2 demo' : 'Open ledger';
  ($('public-link') as HTMLAnchorElement).href = onLedgerPage ? './' : './ledger';
  let view: SandboxView = 'feed';
  let journal: PublicLedger | undefined, history: PriceHistory | undefined;
  let loading = true, connected = false, active = true;
  let poll: number | undefined, hold: number | undefined;
  const lcd = $('demo-hud') as HTMLCanvasElement;
  const context = lcd.getContext('2d')!;
  const chart = Object.assign(document.createElement('canvas'), { width: GRAPH.width, height: GRAPH.height });

  function renderHud() {
    if (onLedgerPage) return;
    const filled = journal?.orders.find(order => order.status === 'FILLED');
    const canceled = journal?.orders.find(order => order.status === 'CANCELED');
    const last = history?.closes.at(-1);
    const amount = last === undefined ? 17.25 : last * 0.01;
    const rows: Record<SandboxView, string[]> = {
      feed: ['ETH / USDT', last === undefined ? 'Waiting for hourly prices' : `ETH ${money.format(last)}  |  24h price${history?.status === 'cached' ? ' (cached)' : ''}`,
        filled ? `Last fill  #${filled.orderId}  ${filled.symbol}` : 'Browse exchange receipts in the ledger'],
      drafts: ['> Buy 0.01 ETH', '  Tap to review the order'],
      confirm: ['MARKET BUY 0.01 ETH', `Est. ${money.format(amount)}  |  Spot 1x${last === undefined ? '  |  Demo price' : ''}`,
        'CAP OK  |  $500 per order', 'Tap to preview the receipt'],
      positions: [`Exchange orders  ${journal?.orders.length ?? 'pending'}`,
        filled ? `FILLED  #${filled.orderId}  ${filled.executedQty} ${filled.symbol.replace(/USDT$/, '')}` : 'Waiting for a fill',
        canceled ? `CANCELED  #${canceled.orderId}  ${canceled.symbol}` : 'Waiting for a cancellation'],
      voice: ['Demo transcript', '“Buy 0.01 ETH”', 'Review the draft when you release'],
      receipt: ['SIGNATURE PREVIEW', 'Demo complete', filled ? `Live fill in ledger  #${filled.orderId}` : 'Open the ledger for exchange receipts'],
      exit: ['Exit preview?', 'Tap to reopen the feed'],
    };
    const footers: Record<SandboxView, string> = {
      feed: 'Swipe Drafts / Balances   Tap Voice   2x Exit',
      drafts: 'Tap Review   Swipe Down Balances',
      confirm: 'Tap Preview   Swipe Down Cancel',
      positions: 'Swipe Up Feed   Tap Drafts',
      voice: 'Release Review   Swipe Down Cancel',
      receipt: 'Tap Feed   Swipe Down Balances',
      exit: 'Tap Reopen',
    };
    lcd.dataset.view = view;
    lcd.setAttribute('aria-label', `${headings[view]}. ${rows[view].join('. ')}`);
    $('demo-view').textContent = headings[view];
    context.clearRect(0, 0, 576, 288);
    context.fillStyle = '#030805';
    context.fillRect(0, 0, 576, 288);
    context.fillStyle = '#70ac81';
    context.font = '16px ui-monospace, monospace';
    context.fillText(`${headings[view]}  |  Browser preview`, 16, 29, 544);
    context.fillRect(16, 43, 544, 1);
    context.fillText(footers[view], 16, 271, 544);
    if (view === 'confirm') {
      context.strokeStyle = '#8de4a4';
      context.lineWidth = 2;
      context.strokeRect(4, 48, 568, 194);
    }
    context.font = '21px ui-monospace, monospace';
    context.fillStyle = '#a4ffc0';
    rows[view].forEach((row, i) => context.fillText(row, 16, 86 + 34 * i, 544));
    const bytes = view === 'confirm' ? capBar(amount, 500) : view === 'feed' && history?.closes.length ? sparkline(history.closes) : undefined;
    paintGraph(chart, bytes);
    if (bytes) context.drawImage(chart, GRAPH.x, GRAPH.y);
  }

  function renderLedger() {
    const status = loading ? 'Connecting to Binance Spot Testnet' : !connected
      ? journal?.orders.length ? 'Last loaded exchange receipts' : 'Ledger connection interrupted'
      : auditStatus[journal!.status];
    $('public-status').textContent = status;
    $('public-status').dataset.live = String(connected && journal?.status === 'live');
    $('ledger-freshness').textContent = journal?.asOf ? `Exchange query ${orderTime.format(journal.asOf)}` : '';
    const orders = journal?.orders.slice(0, onLedgerPage ? undefined : 4) ?? [];
    $('ledger-empty').hidden = loading || orders.length > 0;
    $('ledger-table').hidden = orders.length === 0;
    $('ledger-rows').replaceChildren(...orders.map(order => {
      const row = document.createElement('tr');
      const values = [String(order.orderId), order.symbol, order.side, order.type, order.price, order.executedQty,
        order.status, orderTime.format(order.time), order.receiptRef ?? ''];
      for (const [i, value] of values.entries()) {
        const cell = document.createElement(i === 0 ? 'th' : 'td');
        if (i === 0) cell.scope = 'row';
        if (i === 6) cell.dataset.status = order.status;
        if ([2, 3, 4, 5, 7, 8].includes(i)) cell.classList.add('ledger-detail');
        cell.textContent = value;
        row.append(cell);
      }
      return row;
    }));
  }

  async function refresh() {
    await Promise.all([
      readLedger().then(result => { journal = result; connected = true; }, () => { connected = false; })
        .finally(() => { if (active) { loading = false; renderLedger(); renderHud(); } }),
      onLedgerPage ? undefined : readHistory('ETHUSDT').then(result => { history = result; }, () => {
        if (history?.closes.length) history = { ...history, status: 'cached' };
      }).finally(() => { if (active) renderHud(); }),
    ]);
    if (active) poll = window.setTimeout(() => void refresh(), 12_000);
  }

  function gesture(action: Gesture) {
    view = previewGesture(view, action);
    renderHud();
  }
  for (const element of root.querySelectorAll<HTMLElement>('[data-gesture]')) {
    element.onclick = () => gesture(element.dataset.gesture as Gesture);
  }
  const voice = $('demo-voice');
  voice.onpointerdown = event => {
    voice.setPointerCapture(event.pointerId);
    clearTimeout(hold);
    gesture('long_press');
  };
  voice.onpointerup = () => gesture('long_press_release');
  voice.onpointercancel = () => { if (view === 'voice') { view = 'feed'; renderHud(); } };
  voice.onclick = event => {
    if (event.detail !== 0) return;
    gesture('long_press');
    hold = window.setTimeout(() => gesture('long_press_release'), 650);
  };

  renderHud();
  renderLedger();
  void refresh();
  return () => {
    active = false;
    clearTimeout(poll);
    clearTimeout(hold);
    root.hidden = true;
  };
}
