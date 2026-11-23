# SignalTap

Read Telegram trade signals on Even G2. Say `buy 0.01 ETH and reply In`, review the order, then tap the glasses to send it to Binance Spot Testnet. SignalTap posts the order result back to Telegram.

Track 03 Exchanges & Stocks and Track 01 Messaging & News. Entry for Best Telegram Integration.

![Tap to Sign on Even Hub Simulator 0.9.5](artifacts/03_confirm_gate_preview.png)

## Setup

Requires Node.js 22.12 or newer and a funded [Binance Spot Testnet](https://testnet.binance.vision) account. Copy `.env.example` to `.env` and set the Binance credentials and four Telegram settings.

| Setting | Value |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Token issued by BotFather |
| `TELEGRAM_BOT_USERNAME` | Username issued by BotFather |
| `TELEGRAM_CHAT_ID` | Numeric ID of the source group or channel |
| `TELEGRAM_OPERATOR_ID` | Numeric user ID of the operator |

Add the bot to the group. Make it an administrator or disable group privacy in BotFather to receive ordinary group messages. With privacy enabled, use `/signal@your_bot buy 0.01 ETH`. Add it to a channel as an administrator to receive channel posts and publish replies there. The operator can also send `buy 0.01 ETH` directly to the bot. Run one backend poller per bot and use Telegram long polling for updates.

```sh
npm ci
npm run dev
```

Open the Vite URL in a browser for the public demo or in the Even Hub simulator for the glasses companion. The local companion pairs with the backend. For Even App on a phone, build with a reachable HTTPS `VITE_API_URL`, add that origin to the manifest whitelist, and configure the exact WebView `COMPANION_ORIGIN`. Enter the pairing code printed by the backend.

## On the glasses

Swipe down from **Glance Feed** for **Drafts**, or up for **Balances & Orders**. Tap a draft to review it. Tap the confirmation card to send it, or swipe down to discard it. Double tap the feed to open the system exit flow.

Tap or hold to speak. Release to transcribe, then review the draft. The companion text console accepts the same commands.

```text
buy 0.05 ETH and reply In
limit buy 0.05 ETH at 1500 and reply Bid placed
sell 0.05 ETH
close 50% ETH
cancel ETH orders
reply watching 1720
```

The feed shows 24 hourly closes. The confirmation card shows the largest order's notional as a fraction of the cap. Orders use Binance lot and tick sizes. The server checks allowance and funds using the live market and enforces a 500 USDT ceiling per order. The session bound tap token expires after 120 seconds and can be used once.

Telegram receipts reply to the original signal when available. **Cancel Order** appears on resting limit orders. **Sell 50%** sells half of the asset's free balance at market, subject to the same exchange filters and per order cap. Both controls expire after ten minutes and accept clicks only from the configured operator. The bot edits the receipt with the exchange result and removes the used control.

## Telegram Mini App API

Set `TELEGRAM_PUBLIC_URL` to the HTTPS origin serving the public ledger. **Audit Log** opens its `/ledger` page. Local setup uses a bot deep link that shows recent public order rows.

Pair with `POST /api/mini/pair` using `{ code, initData }`. Pass the raw `Telegram.WebApp.initData` string. The server verifies its HMAC and timestamp, then matches the signed user ID to the configured operator. A standalone browser on loopback can use the pairing code alone during development. A configured HTTPS origin or `NODE_ENV=production` requires signed data for every Mini App pairing.

Use the returned bearer token with these routes.

| Route | Response |
| --- | --- |
| `GET /api/mini/risk` | Current cap and 500 USDT ceiling |
| `POST /api/mini/risk` | Set `{ maxNotional }` to a whole USDT amount from 10 to 500 |
| `GET /api/mini/pairs` | Allowed Binance Spot Testnet symbols |
| `GET /api/mini/logs` | Recent audit events |
| `GET /api/mini/events` | Live audit events over SSE |
| `GET /api/mini/ledger` | Public order history, accessible without pairing |

## Public demo and ledger

[Open SignalTap](https://signaltap.yansu.me/) · [Binance Spot Testnet ledger](https://signaltap.yansu.me/ledger) · [Ledger API](https://signaltap.yansu.me/api/public/ledger)

The public ledger merges signed Binance Spot Testnet order history with opaque local receipt references. The browser demo reads only public prices and ledger rows. [Verified ledger snapshot](artifacts/public-ledger.json)

These commands serve the built frontend and companion API on port `8788`.

```sh
VITE_API_URL=https://signaltap.yansu.me npm run pack
PORT=8788 NODE_ENV=production TELEGRAM_PUBLIC_URL=https://signaltap.yansu.me node --import tsx server/index.ts
```

The production backend listens on loopback. The `signaltap` Cloudflare Tunnel forwards the public hostname to port `8788`. On macOS, the `io.signaltap.g2.backend` and `io.signaltap.g2.tunnel` LaunchAgents keep the processes running after login. Local tunnel configuration and service logs live in the ignored `.signaltap/` directory.

Use these commands to start a local public-only instance.

```sh
npm run build
PUBLIC_DEMO=1 node --import tsx server/index.ts
```

## Offline voice

```sh
brew install whisper-cpp ffmpeg
mkdir -p .models
curl -fL https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin -o .models/ggml-tiny.en.bin
```

Set `STT_PROVIDER=local` to use whisper.cpp. G2 sends 16 kHz, signed 16 bit little endian mono PCM. On macOS, the verifier generates a test clip with `say` and `ffmpeg`. Set `SPOT_VOICE_PCM` to use an existing raw PCM clip.

## Verify and pack

The live run filled 0.01 ETH under Binance order `11820915` and canceled resting limit order `11820916`. Telegram returned message `5` for the fill, `6` for the open limit order and `7` for the cancellation. [Live verification](artifacts/flow-verification.json)

```sh
npm test
npm run verify:api
npm run verify:flow
npm run pack
npm run verify:browser
```

`verify:flow` buys 0.01 ETH at market, places a 0.01 ETH limit order, cancels it, and checks the message IDs and keyboards returned by the Telegram Bot API. Start with no open ETH orders. Set `WAIT_TELEGRAM_SIGNAL_MS` to attach receipts to an incoming `buy 0.01 ETH` signal. Set `WAIT_TELEGRAM_CANCEL_MS` to give the operator time to test **Cancel Order** in Telegram. [Live verification](artifacts/flow-verification.json)

`PORT=8788 npm run verify:live -- '<limit buy command>'` verifies one group-originated 0.01 ETH limit buy against the running backend. Send the exact command as `/signal@your_bot <limit buy command>` in the configured group, using a resting price within Binance's current filters. The verifier submits the companion confirmation API request, then waits for the operator to tap **Cancel Order** on the reply. It checks the Binance cancellation, original Telegram message edit, and live public ledger.

With `npm run dev` running, start a fresh simulator session and run the verifier in a second terminal.

```sh
npm install -g @evenrealities/evenhub-simulator@0.9.5
evenhub-simulator http://localhost:5173 --automation-port 9898
npm run verify:simulator
```

[Feed](artifacts/01_feed_preview.png) · [Drafts](artifacts/02_drafts_preview.png) · [Tap to Sign](artifacts/03_confirm_gate_preview.png) · [Balances & Orders](artifacts/04_positions_preview.png)

The build produces [signaltap-0.1.0.ehpk](artifacts/signaltap-0.1.0.ehpk) for Even App 2.2.10 or later. SignalTap uses the official [Binance Spot Testnet REST API](https://developers.binance.com/en/docs/products/spot/testnet/rest-api), [Telegram Bot API](https://core.telegram.org/bots/api) and Even Hub SDK. The G2 capture lifecycle follows the Even Hub ASR template. [Third party notices](THIRD_PARTY_NOTICES.md)
