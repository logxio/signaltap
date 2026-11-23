import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { appendFileSync, existsSync, readFileSync, chmodSync } from 'node:fs';
const path = '.env';
if (existsSync(path) && /^HL_PRIVATE_KEY=0x[0-9a-f]{64}/im.test(readFileSync(path, 'utf8'))) throw new Error('A wallet already exists in .env. Keep its key.');
const key = generatePrivateKey(), wallet = privateKeyToAccount(key);
appendFileSync(path, `\nHL_PRIVATE_KEY=${key}\n`); chmodSync(path, 0o600);
console.log(`Testnet wallet: ${wallet.address}\nPrivate key saved only to .env (mode 600).\nClaim test USDC: https://app.hyperliquid-testnet.xyz/drip\nConnect this wallet and follow the faucet eligibility instructions.\nRestart the backend after funding. Never fund this wallet with real assets.`);
