import 'dotenv/config';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { BinanceClient, BINANCE_URL } from '../server/binance';
import { COINS } from '../server/types';

const client = new BinanceClient();
const markets = await client.refreshMarkets();
for (const coin of COINS) assert(markets.some(m => m.coin === coin && Number(m.mark) > 0));
const account = await client.account();
assert.equal(account.status, 'connected');
assert(Number(account.usdt.free) + Number(account.usdt.locked) > 0, 'Fund the Testnet account before verification.');
assert(account.equity && account.equity > 0);
const report = { timestamp: new Date().toISOString(), endpoint: BINANCE_URL, clockOffsetMs: client.clockOffsetMs, markets, account };
mkdirSync('artifacts', { recursive: true });
writeFileSync('artifacts/api-live.json', JSON.stringify(report, null, 2) + '\n');
console.log(`Binance Spot Testnet · ${markets.length} markets · ${account.usdt.free} USDT free · $${account.equity.toFixed(2)} spot equity`);
