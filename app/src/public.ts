import type { PublicLedger } from '../../server/ledger';
import type { PriceHistory } from '../../server/binance';
import { confirmCard, feedCard, statusCard } from './gray4';
import { listPage, paintPage, splitPage, textPage, type Page } from './hud';
import { readHistory, readLedger } from './public-api';
import { previewGesture, type Gesture, type SandboxView } from './sandbox';

const $ = (id: string) => document.getElementById(id)!;
const auditStatus = {
  live: 'Live',
  partial: 'Partially refreshed',
  audit: 'Saved receipts',
  unavailable: 'Unavailable',
};
const orderTime = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' });
const shortTime = new Intl.DateTimeFormat('en', { hour: 'numeric', minute: '2-digit' });
const usd = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amount = (value: string) => Number(value).toLocaleString('en-US', { maximumFractionDigits: 8 });
const SIGN_MS = 180, PRESS_MS = 80, ARRIVE_MS = 1200;

export function mountPublic(onLedgerPage: boolean) {
  const root = $('public');
  root.hidden = false;
  root.classList.toggle('ledger-page', onLedgerPage);
  $('demo-main').hidden = onLedgerPage;
  $('public-title').hidden = !onLedgerPage;
  $('ledger-title').hidden = onLedgerPage;
  for (const link of root.querySelectorAll<HTMLAnchorElement>('.public-nav [data-page]')) {
    const current = (link.dataset.page === 'ledger') === onLedgerPage;
    if (current) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
  let view: SandboxView = 'feed';
  let journal: PublicLedger | undefined, history: PriceHistory | undefined;
  let loading = true, connected = false, active = true, signing = false;
  let poll: number | undefined, hold: number | undefined;
  const seen = new Set<string>();
  const arriving = new Set<number>();
  const lcd = $('demo-hud') as HTMLCanvasElement;
  const bloom = root.querySelector<HTMLCanvasElement>('.hud-bloom');
  const lens = lcd.parentElement!;
  lens.addEventListener('animationend', () => delete lens.dataset.emission);

  function demoPage(): Page {
    const filled = journal?.orders.find(order => order.status === 'FILLED');
    const closes = history?.closes ?? [];
    const last = closes.at(-1);
    const estimate = last === undefined ? 17.25 : last * 0.01;
    const filledAsset = filled ? filled.symbol.replace(/USDT$/, '') : 'ETH';
    const fill = filled ? `${amount(filled.executedQty)} ${filledAsset} at $${usd(Number(filled.price))}` : 'Waiting for the first fill';
    const pages: Record<SandboxView, () => Page> = {
      feed: () => splitPage('feed', 'Feed', filled ? `Last fill · #${filled.orderId}` : 'Listening on Telegram',
        `${fill}\nBinance Spot Testnet${history?.status === 'cached' ? '\nCached price' : ''}`, 'Tap voice   Swipe drafts   2x exit',
        { key: `feed:${closes.join()}`, draw: () => feedCard('ETH', last, closes) }),
      drafts: () => listPage('drafts', 'Drafts', ['Buy 0.01 ETH + reply In', 'Sell 0.01 ETH', 'Reply Watching'], 0, 'Tap review   Down balances'),
      confirm: () => splitPage('confirm', 'Tap to sign', 'BUY 0.01 ETH',
        `Market · ${last === undefined ? 'demo price' : `$${usd(last)}`}\nReply “In”`, 'Tap sign   Down cancel',
        { key: `risk:${estimate}`, draw: () => confirmCard(estimate, 500) }),
      positions: () => listPage('positions', 'Orders', journal?.orders.length
        ? journal.orders.slice(0, 5).map(o => `${o.status}   #${o.orderId}   ${o.side} ${o.symbol.replace(/USDT$/, '')}`)
        : ['Waiting for exchange orders'], 0, 'Up feed   Tap drafts'),
      voice: () => textPage('voice', 'Voice', 'Listening…', '“Buy 0.01 ETH”', 'Release review   Down cancel'),
      receipt: () => filled
        ? splitPage('receipt', 'Receipt', 'Signed and sent', 'Latest Testnet fill\nNow on top of the ledger', 'Tap feed   Down orders',
          { key: `receipt:${filled.orderId}`, draw: () => statusCard(`ORDER #${filled.orderId}`, 'FILLED', fill.toUpperCase()) })
        : textPage('receipt', 'Receipt', 'Signed', 'Open the ledger for exchange receipts', 'Tap feed'),
      exit: () => textPage('exit', 'SignalTap', 'Exit SignalTap?', 'Tap to reopen the feed', 'Tap reopen'),
    };
    return pages[view]();
  }

  function renderHud() {
    if (onLedgerPage) return;
    const page = demoPage();
    if (lcd.dataset.view && lcd.dataset.view !== view) {
      delete lens.dataset.emission;
      requestAnimationFrame(() => { lens.dataset.emission = ''; });
    }
    lcd.dataset.view = view;
    lcd.dataset.chart = history?.closes.length ? history.status : 'pending';
    lcd.setAttribute('aria-label', page.slots.map(slot => slot.text.replace(/\n/g, '. ')).filter(Boolean).join('. '));
    $('demo-view').textContent = page.slots[0].text;
    paintPage(lcd, page, bloom);
  }

  function renderLedger() {
    const live = connected && journal?.status === 'live';
    $('public-status').textContent = loading ? 'Connecting' : !connected
      ? journal?.orders.length ? 'Last loaded' : 'Interrupted' : auditStatus[journal!.status];
    $('public-status').dataset.live = String(live);
    $('ledger-freshness').textContent = journal?.asOf ? orderTime.format(journal.asOf) : '';
    const orders = journal?.orders.slice(0, onLedgerPage ? undefined : 6) ?? [];
    $('ledger-empty').hidden = loading || orders.length > 0;
    $('ledger-table').hidden = orders.length === 0;
    $('ledger-rows').replaceChildren(...orders.map(order => {
      const row = document.createElement('tr');
      const values = [String(order.orderId), order.symbol, order.side, order.type, usd(Number(order.price)), amount(order.executedQty),
        order.status, onLedgerPage ? orderTime.format(order.time) : shortTime.format(order.time), order.receiptRef ?? ''];
      for (const [i, value] of values.entries()) {
        const cell = document.createElement(i === 0 ? 'th' : 'td');
        if (i === 0) cell.scope = 'row';
        if (i === 6) cell.dataset.status = order.status;
        if ([1, 2, 3, 5, 8].includes(i)) cell.classList.add('ledger-detail');
        if ([0, 4, 5, 7].includes(i)) cell.classList.add('num');
        if (i === 8) cell.classList.add('receipt');
        cell.textContent = value;
        row.append(cell);
      }
      if (arriving.has(order.orderId)) row.classList.add('arrive');
      return row;
    }));
  }

  function arrive(ids: number[]) {
    for (const id of ids) arriving.add(id);
    renderLedger();
    window.setTimeout(() => { for (const id of ids) arriving.delete(id); }, ARRIVE_MS);
  }

  async function refresh() {
    await Promise.all([
      readLedger().then(result => {
        const key = (order: PublicLedger['orders'][number]) => `${order.orderId}:${order.status}`;
        const fresh = seen.size ? result.orders.filter(order => !seen.has(key(order))).map(order => order.orderId) : [];
        for (const order of result.orders) seen.add(key(order));
        journal = result; connected = true;
        if (fresh.length) arrive(fresh);
      }, () => { connected = false; })
        .finally(() => { if (active) { loading = false; renderLedger(); renderHud(); } }),
      onLedgerPage ? undefined : readHistory('ETHUSDT').then(result => { history = result; }, () => {
        if (history?.closes.length) history = { ...history, status: 'cached' };
      }).finally(() => { if (active) renderHud(); }),
    ]);
    if (active) poll = window.setTimeout(() => void refresh(), 12_000);
  }

  function press(element?: Element | null) {
    if (!element) return;
    element.classList.remove('pressed');
    void (element as HTMLElement).offsetWidth;
    element.classList.add('pressed');
    window.setTimeout(() => element.classList.remove('pressed'), PRESS_MS);
  }

  function gesture(action: Gesture) {
    if (signing) return;
    if (view === 'confirm' && action === 'click') {
      signing = true;
      $('demo-device').classList.add('signing');
      window.setTimeout(() => {
        signing = false;
        $('demo-device').classList.remove('signing');
        view = 'receipt';
        renderHud();
        const filled = journal?.orders.find(order => order.status === 'FILLED');
        if (filled) arrive([filled.orderId]);
      }, SIGN_MS);
      return;
    }
    view = previewGesture(view, action);
    renderHud();
  }
  for (const element of root.querySelectorAll<HTMLElement>('[data-gesture]')) {
    element.onclick = () => { press(element); gesture(element.dataset.gesture as Gesture); };
  }
  const voice = $('demo-voice');
  voice.onpointerdown = event => {
    voice.setPointerCapture(event.pointerId);
    clearTimeout(hold);
    voice.classList.add('held');
    gesture('long_press');
  };
  voice.onpointerup = () => { voice.classList.remove('held'); gesture('long_press_release'); };
  voice.onpointercancel = () => { voice.classList.remove('held'); if (view === 'voice') { view = 'feed'; renderHud(); } };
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
