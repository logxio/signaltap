# SignalTap

Read a Discord alpha signal on your G2, choose a silent draft or speak an intent, then tap to sign on Hyperliquid Testnet.

![Physical confirmation on the official simulator](artifacts/03_confirm_gate_preview.png)

SignalTap connects **Discord** and **Hyperliquid Testnet**. Each trade shows its direction, size, leverage, live mark, limit price, notional and reply before a physical confirmation. A swipe cancels the draft.

## Run locally

Requires Node.js 22.12 or newer. The frontend uses Vite and the backend uses Express, both in TypeScript.

```sh
npm ci
cp .env.example .env
npm run gen-wallet
npm run dev
```

Open `http://localhost:5173`. The backend defaults to `127.0.0.1:8787`; set `PORT` in `.env` if that port is occupied. Vite forwards `/api` to that port. The six-digit pairing code appears on the companion and glasses. The local companion pairs automatically; state-changing requests require the returned session token.

The first screen shows real Testnet marks and setup status while Discord is being configured. A new wallet has zero equity. `gen-wallet` writes a fresh private key only to `.env` with owner-only permissions and prints the public address and [Testnet faucet](https://app.hyperliquid-testnet.xyz/drip) link. Follow the faucet's current eligibility instructions. Keep this wallet dedicated to Testnet.

### Connect your Alpha channel

Set `DISCORD_BOT_TOKEN` and `DISCORD_CHANNEL_ID` in `.env`. In the Discord developer portal, enable **Message Content Intent**. Invite the bot with View Channel, Read Message History, Send Messages and Embed Links permissions. Set `DISCORD_OPERATOR_ID` to the wallet operator's Discord user ID; otherwise controls use the bot application owner's ID. Team-owned applications should set the operator explicitly. Restart the backend.

Messages mentioning ETH, BTC, SOL, HYPE or ARB enter the feed with the sender, channel, original text and direction bias. Confirmed actions reply to the original message with the actual order ID, average price, risk status and interactive controls. **Cancel Order** is enabled for a resting order. **Close 50%** is a one-time control for the configured wallet operator and passes the same reduce-only risk checks. Controls expire in ten minutes.

The signal injection console labels its messages as development inputs. Discord replies attach to actual Discord source messages.

### Speak or test a text command

For offline transcription on macOS, install whisper.cpp and download the English tiny model from the project directory:

```sh
brew install whisper-cpp
mkdir -p .models
curl -fL https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin -o .models/ggml-tiny.en.bin
```

SignalTap uses local Whisper when the HTTP credentials are incomplete. Set `STT_PROVIDER=local` to select it explicitly. `WHISPER_CLI_PATH` and `WHISPER_MODEL_PATH` override the default paths.

For a Whisper-compatible transcription service, set `STT_ENDPOINT` to its full audio transcription URL, `STT_API_KEY`, and optionally `STT_MODEL`. For Deepgram, set `STT_PROVIDER=deepgram` and the full listen URL as `STT_ENDPOINT`. Credentials stay on the backend. G2 audio is 16kHz signed 16-bit little-endian mono PCM, captured for up to 29 seconds and wrapped as WAV for transcription. Release or tap to stop capture and review the parsed intent.

The companion intent console accepts the same commands:

```text
long 0.1 eth 3x and reply alex i'm in
short 0.001 btc 2x
close 50% eth
flatten all
reply watching 3200
```

Every command opens a confirmation card. A tap executes the reviewed draft; speech and text entry only create drafts.

## On the glasses

| View | Gesture |
| --- | --- |
| Signal Feed | Tap or hold to speak; down opens silent drafts |
| Silent Drafts | Up/down moves the cursor; tap reviews; down after the last draft opens positions |
| Positions | Select Close 50% or Flatten All, then tap to review |
| Voice Intent | Release or tap to transcribe and review |
| Confirmation | Tap signs and sends; down cancels and opens positions |
| Receipt | Actual order and Discord outcomes; returns to the feed after three seconds |

Double-tap calls the system exit flow with `shutDownPageContainer(1)`. The contextual menu exposes Voice, Drafts, Positions and Flatten All. The display uses three text containers, a single event capture container, 120ms coalescing and serialized display writes. Only entering or leaving the bordered confirmation card rebuilds the page.

## Trading and risk

Run `npm run deposit-usdc` to transfer the configured wallet’s HyperEVM Testnet USDC balance to HyperCore Perps. The script prints both HyperEVM balances and requires testnet HYPE in the same wallet for gas.

The client is fixed to `https://api.hyperliquid-testnet.xyz`. It reads `allMids`, `metaAndAssetCtxs`, `clearinghouseState` and `openOrders`. Mark prices come from `metaAndAssetCtxs`; mid prices are stored separately. Signed orders use IOC limits with a 1% price buffer, asset-specific size decimals and Hyperliquid's price precision rules.

Risk defaults are $500 per order and 5x leverage. The companion can tighten those limits. The server enforces the asset allowlist, numeric values, cap including the IOC buffer, leverage, an expiring one-time draft token, and `physicalTapConfirmed === true`. Tokens expire after 120 seconds. Changed risk limits invalidate pending drafts. Closing orders are reduce-only and recheck the live position. Larger reductions split into capped orders while preserving the exact asset lot total. Trades refresh market data before execution. A zero Testnet balance produces a faucet instruction and no fabricated order ID.

Order and Discord writes return separate outcomes in one receipt. If an order outcome is unknown, query open orders and account state before retrying. A message delivery error preserves the actual trading result. Structured audit events stream to the companion and append to the local `artifacts/audit.ndjson` file.

## Verify and package

```sh
npm test
npm run verify:api
npm run build
npm run pack
```

`verify:api` writes live prices and the account response to `artifacts/api-live.json`. `verify:flow` checks pairing, CORS, cap, leverage and token reuse against the local backend. Its execution probe is restricted to a zero-equity Testnet wallet and verifies the faucet response.

Install and launch the official simulator, then run the automation:

```sh
npm install -g @evenrealities/evenhub-simulator@0.9.5
evenhub-simulator http://localhost:5173 --automation-port 9898
npm run verify:simulator
```

Start the simulator with a fresh app session. The script checks ping, lit pixel ratios, draft selection, the continuous confirmation border, cancellation, positions, the acknowledged root exit request, and console errors. Raw RGBA screenshots and black-background previews are saved in `artifacts/`. Simulator 0.9.5 clears its framebuffer on shutdown; its HTTP capture does not render the glasses' native exit confirmation layer. The verification report records that hardware-only check separately.

`npm run pack` builds `artifacts/signaltap-0.1.0.ehpk` with the official CLI. The source manifest carries the requested `min_app_version: 2.0.0` and `min_sdk_version: 0.0.14`. SDK 0.0.16 declares an Even App floor of **2.2.10**, so the CLI stamps that higher floor into the package. Use Even App 2.2.10 or newer.

For a phone installation, set `VITE_API_URL` to your reachable HTTPS backend before building and add that exact origin to the manifest network whitelist. The default packaged backend is localhost for simulator development. The Express listener binds to loopback; expose it through your HTTPS reverse proxy for a phone. Keep the backend private to your own companion session.

## Build and dependencies

Built during the hackathon beginning November 23, 2026. Event routing and microphone handling follow the official [ASR template](https://github.com/even-realities/evenhub-templates/tree/main/asr). The implementation uses the official Even Hub SDK 0.0.16, `@nktkas/hyperliquid`, `viem`, `discord.js` v14, Express and Vite. Third-party licenses are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

MIT License. Copyright 2026 Yan Su.
