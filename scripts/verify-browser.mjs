import 'dotenv/config';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { chromium, devices } from 'playwright';

const base = process.env.BROWSER_URL || `http://127.0.0.1:${process.env.PORT || 8787}`;
const fields = ['orderId', 'symbol', 'side', 'type', 'price', 'executedQty', 'status', 'time', 'receiptRef'].sort();
const response = await fetch(`${base}/api/public/ledger`);
assert.equal(response.status, 200);
const ledger = await response.json();
assert.equal(ledger.status, 'live');
const expected = (process.env.EXPECT_LEDGER_ORDERS || '').split(',').filter(Boolean);
for (const pair of expected) {
  assert(ledger.orders.some(order => `${order.orderId}:${order.status}` === pair), `Missing exchange order ${pair}`);
}
for (const order of ledger.orders) assert.deepEqual(Object.keys(order).sort(), fields);
await writeFile('artifacts/public-ledger.json', JSON.stringify(ledger, null, 2) + '\n');

const browser = await chromium.launch();
try {
  const errors = [];
  const privateRequests = [];
  async function open(options) {
    const page = await browser.newPage(options);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', entry => { if (entry.type() === 'error') errors.push(entry.text()); });
    page.on('request', request => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith('/api/') && (!pathname.startsWith('/api/public/') || request.method() !== 'GET' ||
          request.headers().authorization)) privateRequests.push(pathname);
    });
    await page.goto(base);
    await page.getByRole('heading', { name: 'Try SignalTap' }).waitFor();
    return page;
  }
  const page = await open({ viewport: { width: 1280, height: 900 } });
  const hud = page.locator('#demo-hud');
  async function assertView(target, view) {
    await target.locator(`#demo-hud[data-view="${view}"]`).waitFor();
  }
  async function click(name) { await page.getByRole('button', { name, exact: true }).click(); }
  await page.locator('#public-status[data-live="true"]').waitFor();
  await page.waitForFunction(() => document.querySelector('#demo-hud').dataset.chart === 'live');
  const underlined = await page.evaluate(() => [...document.querySelectorAll('body *')].filter(el => getComputedStyle(el).textDecorationLine.includes('underline')).length);
  assert.equal(underlined, 0, 'No underlined text');
  assert.deepEqual(await hud.evaluate(canvas => [canvas.width, canvas.height, canvas.clientWidth, canvas.clientHeight]), [576, 288, 576, 288]);
  await page.screenshot({ path: 'artifacts/browser-demo.png' });
  const start = Date.now();
  await assertView(page, 'feed');
  await click('Swipe down'); await assertView(page, 'drafts');
  await click('Tap'); await assertView(page, 'confirm');
  await click('Swipe down'); await assertView(page, 'positions');
  const elapsed = Date.now() - start;
  assert(elapsed < 10_000, `Sandbox took ${elapsed} ms`);
  await click('Swipe up'); await assertView(page, 'feed');
  const voice = page.getByRole('button', { name: 'Hold voice' });
  await voice.hover(); await page.mouse.down();
  await assertView(page, 'voice');
  await page.mouse.up();
  await assertView(page, 'confirm');
  await click('Tap'); await assertView(page, 'receipt');
  await page.locator('#ledger-rows tr.arrive').waitFor();
  await page.screenshot({ path: 'artifacts/browser-receipt.png' });
  await click('Double tap to exit'); await assertView(page, 'exit');
  await click('Tap'); await assertView(page, 'feed');
  await page.getByRole('link', { name: 'Ledger', exact: true }).click();
  await page.getByRole('heading', { name: 'Binance Spot Testnet ledger' }).waitFor();
  for (const pair of expected) {
    const [id, status] = pair.split(':');
    const row = page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: id, exact: true }) });
    await row.getByRole('cell', { name: status, exact: true }).waitFor();
  }
  await page.screenshot({ path: 'artifacts/browser-ledger.png' });

  const phone = await open(devices['iPhone 13']);
  await phone.getByRole('button', { name: 'Swipe down' }).tap();
  await phone.getByRole('button', { name: 'Tap', exact: true }).tap();
  await assertView(phone, 'confirm');
  const size = await phone.locator('#demo-hud').evaluate(canvas =>
    [canvas.width, canvas.height, canvas.clientWidth, canvas.clientHeight, document.documentElement.scrollWidth, window.innerWidth]);
  assert.deepEqual(size.slice(0, 2), [576, 288]);
  assert(Math.abs(size[2] - 2 * size[3]) <= 1);
  assert.equal(size[4], size[5]);
  await phone.screenshot({ path: 'artifacts/browser-mobile.png' });
  assert.deepEqual(privateRequests, []);
  assert.deepEqual(errors, []);
  console.log(`Browser four views in ${elapsed} ms; desktop and touch verified; zero console errors; only public GET requests.`);
} finally {
  await browser.close();
}
