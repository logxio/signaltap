# SignalTap

Read Telegram trade signals on Even G2. Speak an order, review its size and risk, then tap the temple to send it to Binance Spot Testnet. The bot posts the receipt where the signal started.

[![SignalTap on Even G2. Live 4-bit optical HUD paired with the live Binance Spot Testnet ledger.](artifacts/signaltap-hero-2x.png)](https://signaltap.yansu.me)

**Try it without signing in.** [Live demo](https://signaltap.yansu.me) · [Exchange ledger](https://signaltap.yansu.me/ledger) · [Ledger JSON](https://signaltap.yansu.me/api/public/ledger) · [@signaltap_g2_bot](https://t.me/signaltap_g2_bot)

| Verification | Result |
| --- | --- |
| Binance Spot Testnet **#11832798** | **CANCELED**. Operator tapped **Cancel Order** on Telegram group message **#8** (manual session record verified against live exchange `allOrders`). [Live verification](artifacts/live-e2e-verification.json) |
| Binance Spot Testnet **#11820915** | **FILLED**. Market buy of **0.01 ETH** at **1,728.65 USDT**. [Execution record](artifacts/flow-verification.json) |
| Unit tests | **89/89 passed**. [Test results](artifacts/unit-tests.txt) |
| [.ehpk package](artifacts/signaltap-0.1.0.ehpk) | Official Even Hub CLI accepted it. Zero credentials found by the package scan. [Verification](artifacts/package-verification.json) |
| Package SHA256 | `9ee2db62668ee42f7709eaf59e4e36e2fa03311d048792d37f69c03d15acdae6` |

**Heads Up Hackathon.** Track 03 Exchanges & Stocks · Track 01 Messaging & News · Best Telegram Integration.

[Watch the 1080p demo](artifacts/signaltap-demo-1080p.mp4) · [Read the five API feature requests](FEATURE_REQUESTS.md)

## From signal to receipt

Swipe from the 4 bit, 576 × 288 feed to **Drafts**, or hold and say “buy 0.01 ETH and reply In.” Release to review the draft, then tap **Tap to Sign** (the companion forwards the tap flag with a single use session token; hardware signed tap attestation is requested in [Feature Request #3](FEATURE_REQUESTS.md#3-hardware-signed-physical-tap-confirmation-nonce-for-high-stakes-financial-actions)). The companion supports local whisper.cpp transcription. The backend applies Binance lot and tick sizes, enforces the order cap and consumes the session bound confirmation token once. The configured Telegram operator can cancel a resting order from its receipt.

The public browser preview replays signing with the latest filled receipt. The separate exchange ledger shows actual orders from Binance Spot Testnet.

## Run locally in three steps

1. With Node.js 22.12 or later, install dependencies.

   ```sh
   npm ci
   ```

2. Build and serve the public preview with the same live ledger. Open [localhost:8787](http://localhost:8787).

   ```sh
   VITE_PUBLIC_API_URL=https://signaltap.yansu.me npm run build
   PUBLIC_DEMO=1 PORT=8787 node --import tsx server/index.ts
   ```

3. Stop the preview, then run the tests, verify the hosted flow and reproduce the submission package.

   ```sh
   npm test
   npx playwright install chromium
   BROWSER_URL=https://signaltap.yansu.me \
     EXPECT_LEDGER_ORDERS=11832798:CANCELED,11820915:FILLED npm run verify:browser
   VITE_API_URL=https://signaltap.yansu.me npm run pack
   shasum -a 256 artifacts/signaltap-0.1.0.ehpk
   ```

<details>
<summary>Run the trading companion and G2 simulator</summary>

Copy `.env.example` to `.env` and fill in Binance Spot Testnet credentials and the four Telegram settings. Add your bot to your group and send `/signal@your_bot buy 0.01 ETH` with group privacy enabled. Use one backend poller per bot.

```sh
npm run dev
```

In a second terminal, run the official simulator. Enter the backend pairing code in the companion if prompted.

```sh
npx --yes @evenrealities/evenhub-simulator@0.9.5 http://localhost:5173 --automation-port 9898
```

`npm run verify:simulator` checks the connected account, feed, drafts, confirmation and balances. The [simulator record](artifacts/simulator-verification.json) links those frames to their hashes. For offline dictation, install whisper.cpp and set `STT_PROVIDER=local` and `WHISPER_MODEL_PATH` to a readable model. The [Even Hub package](artifacts/signaltap-0.1.0.ehpk) targets Even App 2.2.10 or later.

</details>

## Open source reuse

Even Hub SDK and its ASR template, Express, CORS, dotenv, and IBM Plex Sans and Mono via Fontsource support the companion. Vite, TypeScript, tsx, concurrently, Playwright, pngjs and the type definitions support builds and checks. whisper.cpp provides offline speech recognition. FFmpeg encodes the demo assets. [Third party notices](THIRD_PARTY_NOTICES.md) · [Dependency manifest](package.json) · [License](LICENSE)

The official Even Hub CLI and simulator provide packaging and device preview. Binance Spot Testnet REST and Telegram Bot API provide exchange and messaging services. [Binance API](https://developers.binance.com/en/docs/products/spot/testnet/rest-api) · [Telegram API](https://core.telegram.org/bots/api)
