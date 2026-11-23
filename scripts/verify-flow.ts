import 'dotenv/config';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
const base = process.env.BACKEND_URL || `http://127.0.0.1:${process.env.PORT || 8787}`;
async function call(path: string, body?: unknown, token?: string) {
  const response = await fetch(base + '/api' + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: response.status, body: await response.json() };
}
let state;
for (let i = 0; i < 30; i++) { state = (await call('/state')).body; if (state.marketStatus === 'connected' && state.account.status !== 'setup_required') break; await new Promise(resolve => setTimeout(resolve, 200)); }
assert.equal(state.marketStatus, 'connected'); assert.equal(state.network, 'testnet');
assert.equal((await call('/drafts', { text: 'reply In' })).status, 401);
const preflight = await fetch(base + '/api/drafts', { method: 'OPTIONS', headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' } });
assert.equal(preflight.status, 204); assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
const token = (await call('/pair', { code: state.pairingCode })).body.token;
const injected = await call('/signals', { text: 'ETH watching 3200. Long bias.' }, token); assert.equal(injected.body.source, 'developer');
const draft = await call('/drafts', { text: 'long 0.05 eth 2x and reply In' }, token); assert.equal(draft.status, 200);
assert.equal((await call('/execute', { draftToken: draft.body.token, physicalTapConfirmed: false }, token)).status, 400);
assert.equal((await call('/drafts', { text: 'long 100 eth 5x' }, token)).status, 400);
assert.equal((await call('/drafts', { text: 'long 0.01 eth 6x' }, token)).status, 400);
// This probe intentionally executes only the freshly generated, empty Testnet wallet.
assert.equal(state.account.equity, 0, 'Funding detected. Run the physical simulator flow to authorize an actual order.');
const execution = await call('/execute', { draftToken: draft.body.token, physicalTapConfirmed: true }, token);
assert.equal(execution.status, 200); assert.equal(execution.body.orders[0].status, 'rejected');
assert.match(execution.body.orders[0].error, /Testnet balance is zero/); assert.equal(execution.body.orders[0].orderId, undefined);
assert.equal(execution.body.discord.status, 'setup_required');
assert.equal((await call('/execute', { draftToken: draft.body.token, physicalTapConfirmed: true }, token)).status, 400);
const report = { timestamp: new Date().toISOString(), tests: ['CORS OPTIONS and wildcard', 'pairing required for mutations', 'developer signal labelled', 'unconfirmed tap rejected', 'cap and leverage rejected', 'actual zero-equity faucet response with no order ID', 'one-time token replay rejected'], receipt: execution.body };
writeFileSync('artifacts/flow-verification.json', JSON.stringify(report, null, 2)); console.log(JSON.stringify(report, null, 2));
