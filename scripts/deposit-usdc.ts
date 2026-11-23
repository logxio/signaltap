import 'dotenv/config';
import { setTimeout as delay } from 'node:timers/promises';
import { HttpTransport, InfoClient } from '@nktkas/hyperliquid';
import { createPublicClient, createWalletClient, erc20Abi, formatEther, formatUnits, http, parseAbi } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { hyperliquidEvmTestnet } from 'viem/chains';

const usdc = '0x2B3370eE501B4a559b57D449569354196457D8Ab';
const depositWallet = '0x0B80659a4076E9E93C7DbE0f10675A16a3e5C206';
const depositAbi = parseAbi(['function deposit(uint256 amount, uint32 destinationDex)']);
const perpsDex = 0;

async function main() {
  const key = process.env.HL_PRIVATE_KEY;
  if (!key || !/^0x[0-9a-f]{64}$/i.test(key)) throw new Error('Set HL_PRIVATE_KEY in .env to a 32-byte hex key.');
  const account = privateKeyToAccount(key as `0x${string}`);
  const { address } = account;
  const connection = { chain: hyperliquidEvmTestnet, transport: http() };
  const evm = createPublicClient(connection);
  const [hypeBalance, usdcBalance] = await Promise.all([
    evm.getBalance({ address }),
    evm.readContract({ address: usdc, abi: erc20Abi, functionName: 'balanceOf', args: [address] }),
  ]);
  const [whole, fraction = ''] = formatUnits(usdcBalance, 6).split('.');
  console.log(`HyperEVM Testnet wallet ${address}\nHYPE balance: ${formatEther(hypeBalance)} HYPE\nUSDC balance: ${whole}.${fraction.padEnd(2, '0')} USDC`);

  if (hypeBalance === 0n) {
    console.log(`Send testnet HYPE to ${address} on HyperEVM Testnet (chain 998) for gas, then rerun npm run deposit-usdc.`);
    return;
  }
  if (usdcBalance === 0n) {
    console.log('The wallet has no HyperEVM Testnet USDC to deposit.');
    return;
  }

  const core = new InfoClient({ transport: new HttpTransport({ isTestnet: true }) });
  const before = await core.clearinghouseState({ user: address });
  const wallet = createWalletClient({ ...connection, account });
  const allowance = await evm.readContract({ address: usdc, abi: erc20Abi, functionName: 'allowance', args: [address, depositWallet] });
  if (allowance < usdcBalance) {
    const hash = await wallet.writeContract({ address: usdc, abi: erc20Abi, functionName: 'approve', args: [depositWallet, usdcBalance] });
    console.log(`USDC approval submitted: ${hash}`);
    const receipt = await evm.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (receipt.status !== 'success') throw new Error(`USDC approval reverted (${hash}).`);
  }

  const hash = await wallet.writeContract({ address: depositWallet, abi: depositAbi, functionName: 'deposit', args: [usdcBalance, perpsDex] });
  console.log(`USDC deposit submitted: ${hash}`);
  const receipt = await evm.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== 'success') throw new Error(`USDC deposit reverted (${hash}).`);
  console.log('HyperEVM deposit confirmed. Waiting for HyperCore Perps equity.');

  const deadline = Date.now() + 120_000;
  const priorValue = Number(before.marginSummary.accountValue);
  do {
    const { marginSummary } = await core.clearinghouseState({ user: address });
    if (Number(marginSummary.accountValue) > Math.max(0, priorValue)) {
      console.log(`HyperCore Perps account value: ${marginSummary.accountValue} USDC`);
      return;
    }
    await delay(3_000);
  } while (Date.now() < deadline);
  throw new Error(`HyperCore Perps equity did not increase within two minutes. Check deposit ${hash} and account ${address} before retrying.`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
