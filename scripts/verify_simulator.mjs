import 'dotenv/config';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { PNG } from 'pngjs';
const base = process.env.SIMULATOR_URL || 'http://127.0.0.1:9898';
const backend = process.env.BACKEND_URL || `http://127.0.0.1:${process.env.PORT || 8787}`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = { timestamp: new Date().toISOString(), simulator: base, version: '0.9.5', frames: [], assertions: [] };
async function request(path, options = {}) {
  const r = await fetch(base + path, { ...options, signal: AbortSignal.timeout(10000) });
  assert(r.ok, `${path} returned ${r.status}`); return r;
}
async function consoleEntries() { return (await (await request('/api/console')).json()).entries; }
async function waitFor(predicate, label, timeout = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeout) { if (await predicate()) return; await sleep(150); }
  throw new Error(`Timed out: ${label}`);
}
async function input(action, expected) {
  await request('/api/input', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) });
  if (expected) await waitFor(async () => (await consoleEntries()).some(e => e.message.includes(expected)), expected);
  await sleep(650);
}
const IMAGE = { x: 288, y: 52, width: 272, height: 144 };
function region(png, left, top, right, bottom) {
  const levels = new Set();
  let bright = 0;
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const alpha = png.data[(y * png.width + x) * 4 + 3];
    if (alpha > 0) levels.add(alpha);
    if (alpha >= 220) bright++;
  }
  return { levels: levels.size, bright };
}
async function frame(filename, gate = false, allowBlank = false) {
  const buffer = Buffer.from(await (await request('/api/screenshot/glasses')).arrayBuffer());
  const png = PNG.sync.read(buffer); assert.equal(png.width, 576); assert.equal(png.height, 288);
  let lit = 0;
  for (let i = 0; i < png.data.length; i += 4) if (png.data[i + 3] > 0 && Math.max(...png.data.subarray(i, i + 3)) > 32) lit++;
  const brightRatio = lit / (png.width * png.height);
  if (!allowBlank) assert(brightRatio > 0.01, `${filename} bright ratio ${brightRatio} must exceed 1%`);
  if (gate) {
    let rule = 0;
    for (const y of [44, 48, 244, 248]) for (let x = 8; x < 568; x++) if (png.data[(y * png.width + x) * 4 + 3] > 64) rule++;
    assert(rule < 120, `Confirmation must stay borderless; ${rule} lit pixels on frame rows`);
    report.assertions.push(`borderless confirmation: ${rule} lit pixels on frame rows`);
  }
  if (filename === '01_feed.png' || gate) {
    const { levels, bright } = region(png, IMAGE.x, IMAGE.y + (gate ? 96 : 84), IMAGE.x + IMAGE.width, IMAGE.y + (gate ? 120 : 144));
    const numeral = region(png, IMAGE.x, IMAGE.y + 20, IMAGE.x + IMAGE.width, IMAGE.y + 66);
    assert(levels >= 3 && bright >= (gate ? 30 : 100), `${filename} Gray4 graphic missing: ${levels} shades, ${bright} bright pixels`);
    assert(numeral.levels >= 4 && numeral.bright >= 100, `${filename} large numeral missing: ${numeral.levels} shades, ${numeral.bright} bright pixels`);
    const graph = gate ? 'hairline risk scale' : '24h trace';
    report.assertions.push(`${graph}: ${levels} shades, ${bright} bright pixels; large numeral: ${numeral.levels} shades, ${numeral.bright} bright pixels`);
  }
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  assert(!report.frames.some(frame => frame.sha256 === sha256), `${filename} repeated an earlier framebuffer`);
  await writeFile(`artifacts/${filename}`, buffer);
  report.frames.push({ filename, width: png.width, height: png.height, brightRatio, sha256 });
  if (allowBlank) return;
  const preview = PNG.sync.read(buffer);
  for (let i = 0; i < preview.data.length; i += 4) { const a = preview.data[i + 3] / 255; for (let j = 0; j < 3; j++) preview.data[i + j] = Math.round(preview.data[i + j] * a); preview.data[i + 3] = 255; }
  await writeFile(`artifacts/${filename.replace('.png', '_preview.png')}`, PNG.sync.write(preview));
}
try {
await mkdir('artifacts', { recursive: true });
assert.equal(await (await request('/api/ping')).text(), 'pong'); report.assertions.push('official simulator ping: pong');
let liveState;
await waitFor(async () => {
  const r = await fetch(backend + '/api/state'); const s = await r.json();
  if (s.infoUrl !== 'https://testnet.binance.vision' || s.marketStatus !== 'connected' || s.telegramStatus !== 'connected' ||
      s.account?.status !== 'connected' || !(s.account.equity > 0) || s.accountError ||
      !['ETH', 'BTC', 'SOL', 'BNB', 'XRP'].every(c => s.markets.some(m => m.coin === c && Number(m.mark) > 0))) return false;
  liveState = s;
  return true;
}, 'live Binance Spot Testnet account and Telegram Bot API');
await waitFor(async () => {
  const image = PNG.sync.read(Buffer.from(await (await request('/api/screenshot/glasses')).arrayBuffer()));
  return region(image, IMAGE.x, IMAGE.y + 84, IMAGE.x + IMAGE.width, IMAGE.y + IMAGE.height).bright > 50;
}, '24h trace onscreen');
report.account = { endpoint: liveState.infoUrl, equityUsd: liveState.account.equity, usdt: liveState.account.usdt, holdings: liveState.account.positions, openOrders: liveState.account.openOrders };
await sleep(800);
await frame('01_feed.png');
await input('down', 'signaltap.view drafts'); await frame('02_drafts.png');
await input('click', 'signaltap.view confirm'); await frame('03_confirm_gate.png', true);
await input('down', 'signaltap.view positions'); await frame('04_positions.png');
await writeFile('artifacts/06_companion.png', Buffer.from(await (await request('/api/screenshot/webview')).arrayBuffer()));
// Return to the root feed before checking the system exit confirmation.
await input('down'); await input('down', 'signaltap.view feed');
await input('double_click', 'signaltap.exit acknowledged mode=1 accepted=true'); await frame('05_exit_request.png', false, true);
report.assertions.push('root double-click: official SDK shutDownPageContainer(1) acknowledged true');
report.nativeExitDialog = { status: 'requires_hardware', reason: 'Official simulator 0.9.5 clears the framebuffer for shutdown and does not render the glasses system confirmation layer.' };
const entries = await consoleEntries();
const errors = entries.filter(e => e.level === 'error' || /\[uncaught\]|\[unhandledrejection\]|\[fetch\]/i.test(e.message));
await writeFile('artifacts/simulator-console.json', JSON.stringify(entries, null, 2));
assert.deepEqual(errors, [], `Console errors: ${JSON.stringify(errors)}`);
report.assertions.push('feed → drafts → borderless confirmation → cancel → positions → root exit');
report.assertions.push('zero console errors, uncaught exceptions and failed fetches');
report.applicationChecksPassed = true;
report.hardwareExitDialogVerified = false;
await writeFile('artifacts/simulator-verification.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

} catch (error) {
  report.applicationChecksPassed = false;
  report.failure = error.message;
  try {
    const failed = Buffer.from(await (await request('/api/screenshot/glasses')).arrayBuffer());
    await writeFile('artifacts/00_blocked_feed.png', failed);
  } catch (captureError) { report.captureError = captureError.message; }
  try { await writeFile('artifacts/simulator-console.json', JSON.stringify(await consoleEntries(), null, 2)); } catch (consoleError) { report.consoleError = consoleError.message; }
  await writeFile('artifacts/simulator-verification.json', JSON.stringify(report, null, 2));
  console.error(JSON.stringify(report, null, 2)); process.exitCode = 1;
}
