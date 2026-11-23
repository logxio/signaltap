# SignalTap

Read Discord trade signals on Even G2. Say `buy 0.05 eth and reply In`, review the order, then tap the glasses to send it to Binance Spot Testnet.

```sh
npm run verify:flow
```

```text
Market #11816517 FILLED · limit #11816518 CANCELED · Discord #1574381068822388737
```

The live run filled 0.01 ETH at 1,725.34 USDT and canceled a resting ETH bid at 1,466.53 USDT. The Discord receipt was read back from SignalTap Alpha with its embed and three buttons. [Live verification](artifacts/flow-verification.json)

![Tap to Sign on Even Hub Simulator 0.9.5](artifacts/03_confirm_gate_preview.png)

## Setup

Requires Node.js 22.12 or newer. Create `.env` from `.env.example` and fill in `BINANCE_TESTNET_API_KEY`, `BINANCE_TESTNET_API_SECRET`, `DISCORD_BOT_TOKEN`, `DISCORD_CHANNEL_ID` and `DISCORD_OPERATOR_ID`. Use a funded account at [Binance Spot Testnet](https://testnet.binance.vision).

Enable **Message Content Intent** in the Discord developer portal. Give the bot View Channel, Read Message History, Send Messages and Embed Links permissions in your channel. SignalTap tracks ETH, BTC, SOL, BNB and XRP.

```sh
npm ci
npm run dev
```

Open `http://localhost:5173` in a desktop or mobile browser. Swipe Down, Tap, then Swipe Down to see the feed, draft, confirmation and orders on a 576×288 G2 preview. Hold Voice Demo stages a sample order. Open [/ledger](http://localhost:5173/ledger) for the live Binance Spot Testnet order history.

Open the same URL in the Even Hub simulator for the glasses bridge. The local companion pairs automatically with the backend on port 8787, or the `PORT` from `.env`. For Even App on a phone, build with a reachable HTTPS `VITE_API_URL`, add that origin to the manifest whitelist and set the exact WebView origin as `COMPANION_ORIGIN`. The remote companion uses the six-digit code printed by the backend.

## Host the browser demo

```sh
npm run build
PUBLIC_DEMO=1 node --import tsx server/index.ts
```

Serve this process behind HTTPS on the configured port. It serves the demo, the ledger and public hourly prices. Keep the Binance Spot Testnet credentials on the server for signed order history. The ledger merges exchange history with the local execution audit and shows an opaque receipt reference. [Verified ledger snapshot](artifacts/public-ledger.json)

## On the glasses

Swipe down from **Glance Feed** for **Drafts**, or up for **Balances & Orders**. Tap a draft to review it. Tap the confirmation card to send, or swipe down to discard it. Double-tap on the feed opens the system exit flow through `shutDownPageContainer(1)`.

The feed plots 24 hourly closes. The confirmation card shows the largest order's notional as a fraction of its cap. Each chart uses one 4-bit grayscale image container.

Tap or hold to speak. Release to transcribe, then review the draft. The companion text console accepts the same commands.

```text
buy 0.05 eth and reply In
limit buy 0.05 eth at 1500 and reply Bid placed
sell 0.05 eth
close 50% eth
cancel eth orders
reply watching 1720
```

`long` maps to spot Buy and `short` maps to spot Sell from free balance. The app checks the $500 per-order cap against the live last price and the limit when supplied. Market notional is estimated before submission. Quantity and price follow Binance's lot and tick sizes. The session-bound tap token expires after 120 seconds and can be used once. Speech and Discord buttons only stage drafts.

Receipts reply to the source message when available and otherwise post to the configured Discord channel. **Cancel Order** targets a resting order. **Sell 50%** stages a sale from free balance. **Audit Log** shows the recorded result to the operator. Controls expire after ten minutes.

## Offline voice

```sh
brew install whisper-cpp ffmpeg
mkdir -p .models
curl -fL https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin -o .models/ggml-tiny.en.bin
```

Set `STT_PROVIDER=local` to force offline transcription. G2 sends 16 kHz, signed 16-bit little-endian mono PCM. On macOS, `verify:flow` uses `say` and `ffmpeg` to generate the test clip. Set `SPOT_VOICE_PCM` to provide a clip in the same raw PCM format.

## Verify and pack

```sh
npm test
npm run verify:api
npm run verify:flow
npm run build
npm run pack
npm run verify:browser
```

`verify:api` records five live markets and signed balances. `verify:flow` sends a 0.01 ETH market buy, places and cancels a 0.01 ETH limit buy, and posts receipts to the configured Discord channel. Use a funded Testnet account with zero open ETH orders. The build produces [signaltap-0.1.0.ehpk](artifacts/signaltap-0.1.0.ehpk) for Even App 2.2.10 or later.

With `npm run dev` running, start a fresh simulator session. Run the last command in a second terminal.

```sh
npm install -g @evenrealities/evenhub-simulator@0.9.5
evenhub-simulator http://localhost:5173 --automation-port 9898
npm run verify:simulator
```

The run captured four 576x288 frames and recorded zero console errors. [Feed](artifacts/01_feed_preview.png) · [Drafts](artifacts/02_drafts_preview.png) · [Tap to Sign](artifacts/03_confirm_gate_preview.png) · [Balances & Orders](artifacts/04_positions_preview.png)

SignalTap uses [Binance Spot Testnet REST](https://developers.binance.com/en/docs/products/spot/testnet/rest-api), the Even Hub SDK and discord.js. See [third-party notices](THIRD_PARTY_NOTICES.md).
