import test from 'node:test';
import assert from 'node:assert/strict';
import { IMAGE, bitmap4, confirmCard, feedCard, measure, riskScale, shadeAt, sparkline, statusCard, text } from '../app/src/gray4';
import { actionPage, listPage, splitPage } from '../app/src/hud';
import { hasNativeBridge, previewGesture } from '../app/src/sandbox';
import { glassesRow } from '../app/src/glasses-text';
import { BinanceClient } from '../server/binance';

const card = (bytes: Uint8Array) => ({ width: IMAGE.width, height: IMAGE.height, bytes });
const lit = (bytes: Uint8Array, top: number, bottom: number, min = 1) => {
  let n = 0;
  for (let y = top; y < bottom; y++) for (let x = 0; x < IMAGE.width; x++) if (shadeAt(card(bytes), x, y) >= min) n++;
  return n;
};

test('cards fit the SDK image limits and pack two pixels per byte, high nibble first', () => {
  assert(IMAGE.width <= 288 && IMAGE.height <= 144 && IMAGE.x + IMAGE.width <= 576 && IMAGE.y + IMAGE.height <= 288);
  const map = bitmap4(4, 1);
  text(map, '.', 0, 1, 10, 15);
  assert.equal(map.bytes.length, 2);
  const one = bitmap4(2, 1);
  riskScale(one, 0, 500, 0);
  assert.equal(shadeAt(one, 0, 0) >= 5, true);
  assert.equal(confirmCard(86.41, 500).length, IMAGE.width * IMAGE.height / 2);
});

test('large numerals are thin anti-aliased strokes with intermediate shades', () => {
  const bytes = feedCard('ETH', 1728.16, []);
  const shades = new Set<number>();
  for (let y = 22; y < 64; y++) for (let x = 0; x < 200; x++) shades.add(shadeAt(card(bytes), x, y));
  assert(shades.has(15) && shades.size >= 6, `expected anti-aliased ramp, got ${[...shades]}`);
  assert(lit(bytes, 22, 64, 12) < 200 * 42 * 0.25, 'big price must stay a hairline, not a filled block');
  assert(measure('$1,728', 40) < IMAGE.width);
});

test('24h trace ends lit on the right, glows faintly below and ignores unusable closes', () => {
  const map = bitmap4();
  sparkline(map, [100, 200, 150], 84, 56);
  const end = [...Array(IMAGE.height).keys()].find(y => shadeAt(map, IMAGE.width - 3, y) === 15);
  assert(end !== undefined && end > 84 && end < 140);
  const haze = [...Array(8).keys()].map(i => shadeAt(map, IMAGE.width - 12 - i, end + 6));
  assert(haze.some(shade => shade > 0) && haze.every(shade => shade <= 2), `faint haze expected, got ${haze}`);
  for (const prices of [[], [150], [150, NaN], [150, 0]]) {
    const empty = bitmap4();
    sparkline(empty, prices, 84, 56);
    assert(empty.bytes.every(byte => byte === 0));
  }
});

test('risk scale clamps exposure and moves the needle with notional', () => {
  const at = (notional: number, cap: number) => { const map = bitmap4(); return riskScale(map, notional, cap, 100); };
  assert.equal(at(700, 500), 1);
  for (const [n, c] of [[-1, 500], [0, 0], [NaN, 500]]) assert.equal(at(n, c), 0);
  const low = confirmCard(50, 500), high = confirmCard(450, 500);
  const needle = (bytes: Uint8Array) => [...Array(IMAGE.width).keys()].find(x => shadeAt(card(bytes), x, 101) >= 12)!;
  assert(needle(low) < IMAGE.width * 0.15 && needle(high) > IMAGE.width * 0.85);
  assert(lit(statusCard('ORDER #1', 'FILLED', 'ETH 0.01'), 20, 64, 15) > 0);
});

test('pages keep one capture container, no borders and text inside the lens', () => {
  const image = { key: 'k', draw: () => new Uint8Array() };
  for (const page of [splitPage('feed', 'Feed', 'x'.repeat(200), 'y', 'z', image), listPage('drafts', 'Drafts', ['a', 'b', 'c'], 1, 'z'),
    actionPage('positions', 'Balances', 'ETH 1', ['Sell 50% ETH', 'Sell all'], 1, 'z', image)]) {
    assert.equal(page.slots.filter(slot => slot.capture).length, 1);
    for (const slot of page.slots) {
      assert(slot.x >= 16 && slot.x + slot.w <= 560 && slot.y + slot.h <= 288);
      assert(slot.text.split('\n').length * 28 <= slot.h);
      if (page.image) assert(slot.name === 'head' || slot.name === 'foot' || slot.x + slot.w <= IMAGE.x);
    }
  }
  const list = listPage('drafts', 'Drafts', ['a', 'b', 'c'], 1, 'z');
  assert.deepEqual(list.slots.filter(s => s.name.startsWith('row')).map(s => s.color), [2, 4, 2]);
});

test('browser gestures traverse feed, drafts, confirmation and positions', () => {
  const drafts = previewGesture('feed', 'down');
  const confirm = previewGesture(drafts, 'click');
  const positions = previewGesture(confirm, 'down');
  assert.equal(drafts, 'drafts');
  assert.equal(confirm, 'confirm');
  assert.equal(positions, 'positions');
  assert.equal(previewGesture(positions, 'up'), 'feed');
});

test('voice demo, signing preview and exit are local state transitions', () => {
  assert.equal(previewGesture('feed', 'long_press'), 'voice');
  assert.equal(previewGesture('voice', 'long_press_release'), 'confirm');
  assert.equal(previewGesture('confirm', 'click'), 'receipt');
  assert.equal(previewGesture('feed', 'double_click'), 'exit');
  assert.equal(previewGesture('exit', 'click'), 'feed');
});

test('native mode requires the Flutter call handler even if the SDK initialized', () => {
  assert.equal(hasNativeBridge({ evenAppBridge: { ready: true } }), false);
  assert.equal(hasNativeBridge({ flutter_inappwebview: { callHandler: undefined } }), false);
  assert.equal(hasNativeBridge({ flutter_inappwebview: { callHandler() {} } }), true);
});

test('wide and multi-byte HUD content fits the reserved number of rows', () => {
  assert.equal(glassesRow('MARKET BUY 0.05 ETH'), 'MARKET BUY 0.05 ETH');
  const rows = glassesRow('轉🚀'.repeat(90), 2).split('\n');
  assert.equal(rows.length, 2);
  assert(rows.every(row => Array.from(row).length <= 20));
  assert.match(rows[1], /…$/);
  assert.match(glassesRow('W'.repeat(80)), /…$/);
});

test('public candle requests are unsigned, coalesced and degrade to cached closes', async t => {
  let requests = 0;
  const time = t.mock.method(Date, 'now', () => 100_000);
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    requests++;
    const parsed = new URL(url);
    assert.equal(parsed.pathname, '/api/v3/klines');
    assert.deepEqual(Object.fromEntries(parsed.searchParams), { symbol: 'ETHUSDT', interval: '1h', limit: '24' });
    assert.deepEqual(options.headers, {});
    if (requests > 1) return Response.json({ code: -1003 }, { status: 429 });
    return Response.json(Array.from({ length: 24 }, (_, i) => [i, '0', '0', '0', String(100 + i)]));
  });
  const client = new BinanceClient();
  await assert.rejects(client.priceHistory('UNLISTED'));
  const [result, concurrent] = await Promise.all([client.priceHistory('ETHUSDT'), client.priceHistory('ETHUSDT')]);
  assert.equal(result.status, 'live');
  assert.equal(result.closes.at(-1), 123);
  assert.deepEqual(result, concurrent);
  assert.equal(requests, 1);
  time.mock.mockImplementation(() => 131_000);
  const cached = await client.priceHistory('ETHUSDT');
  assert.equal(cached.status, 'cached');
  assert.deepEqual(cached.closes, result.closes);
  assert.equal(cached.asOf, result.asOf);
  assert.deepEqual(await client.priceHistory('ETHUSDT'), cached);
  assert.equal(requests, 2);
});
