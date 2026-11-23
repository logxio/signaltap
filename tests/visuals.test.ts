import test from 'node:test';
import assert from 'node:assert/strict';
import { GRAPH, capBar, sparkline } from '../app/src/gray4';
import { hasNativeBridge, previewGesture } from '../app/src/sandbox';
import { glassesRow } from '../app/src/glasses-text';
import { BinanceClient } from '../server/binance';

const shade = (bitmap: Uint8Array, x: number, y: number) =>
  (bitmap[y * GRAPH.width / 2 + (x >> 1)] >> (x % 2 ? 0 : 4)) & 15;

test('hourly closes produce a packed 4-bit chart with the latest close on the right', () => {
  const chart = sparkline([100, 200, 150]);
  assert.equal(chart.length, GRAPH.width * GRAPH.height / 2);
  assert.equal(shade(chart, 0, GRAPH.height - 4), 15);
  assert.equal(shade(chart, Math.round((GRAPH.width - 1) / 2), 2), 15);
  assert.equal(shade(chart, GRAPH.width - 1, 13), 15);
  assert.equal(shade(chart, 0, 0), 0);
  assert.equal(shade(chart, 10, GRAPH.height - 1), 4);
});

test('flat prices draw a visible level and unavailable prices draw empty pixels', () => {
  const chart = sparkline(Array(24).fill(150));
  assert.equal(shade(chart, GRAPH.width - 1, GRAPH.height / 2), 15);
  for (const prices of [[], [150], [150, NaN], [150, 0]]) assert(sparkline(prices).every(byte => byte === 0));
});

test('cap pixels use exact nibble order and clamp exposure to the risk bounds', () => {
  const fill = 73;
  const chart = capBar(fill, GRAPH.width);
  assert.equal(chart[8 * GRAPH.width / 2 + (fill >> 1)], 0xf3);
  assert.equal(shade(chart, fill - 1, 12), 11);
  assert.equal(shade(chart, fill, 12), 3);
  assert.equal(shade(capBar(700, 500), GRAPH.width - 1, 8), 15);
  for (const values of [[-1, 500], [0, 0], [NaN, 500]]) {
    assert.equal(shade(capBar(values[0], values[1]), 0, 8), 3);
  }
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
