# Even Hub API Feature Requests

SignalTap brings Telegram trade signals, order review and Binance Spot Testnet receipts to Even G2.

## 1. Native display font tiers on G2 text containers

**Request.** Add `fontTier` to `TextContainerProperty` and text updates. Offer the current size plus two larger native sizes. Expose line height, glyph advances and wrapping rules for each tier to the SDK and simulator.

**SignalTap evidence.** The ETH quote and confirmation estimate use custom glyph strokes, a separate size for cents and a 4 bit image container to make the amount readable at a glance. [Glyph renderer](app/src/gray4.ts#L102) · [Simulator feed](artifacts/01_feed.png) · [Even Realities issue #48](https://github.com/even-realities/everything-evenhub/issues/48)

**Acceptance.** Render the quote in a large tier beside standard size order details. Update the quote through the text API while the chart and input focus stay in place. Match line breaks and clipping between G2 and the simulator.

## 2. Dirty-rectangle partial bitmap refresh over BLE

**Request.** Add an image update call that takes container coordinates, packed pixels and the expected image revision. Allow a batch of regions to appear together, with an explicit stale revision result and full image recovery.

**SignalTap evidence.** Each changed 272 × 144 card sends 19,584 packed pixel bytes to the bridge. With the same chart and 24 hour label, a renderer comparison for $1,719.42 to $1,719.43 changed a 12 × 19 rectangle, or 114 packed bytes. Moving the isolated risk bar from $17.19 to $35 against a $500 cap changed a 12 × 20 rectangle, or 120 bytes. These are pixel payload sizes before BLE framing. [Card renderer](app/src/gray4.ts#L137) · [Full image update](app/src/main.ts#L161) · [Even Realities issue #21](https://github.com/even-realities/everything-evenhub/issues/21)

**Acceptance.** Patch the quote or risk bar and match the framebuffer produced by a full update. Have the simulator apply the same patch and expose payload bytes so developers can verify the reduction.

## 3. Hardware-signed physical tap confirmation nonce for high-stakes financial actions

**Request.** Give financial apps in the TVM Ventures hackathon a trusted confirmation surface. Bind an actual temple tap to a server nonce, the exact displayed order digest, the app identity and an expiry. Return an assertion from a device backed key with a verifier contract and a revocation path.

**SignalTap evidence.** The companion requires a glasses tap before submitting the draft. The server checks the confirmation flag, consumes the session bound token once, and rechecks expiry, risk version and order limits. The server currently receives the companion's Boolean confirmation. [Tap path](app/src/main.ts#L228) · [Risk guard](server/risk.ts#L51) · [Heads Up hackathon](https://luma.com/inbw26dh) · [Related platform authentication request #25](https://github.com/even-realities/everything-evenhub/issues/25)

**Acceptance.** Verify an assertion for the exact symbol, side, quantity, order type and limit price the wearer approved. Reject expired assertions, replay, a changed order and assertions from another app or device. Return a distinct result on dismissal.

## 4. Nonzero wire encoding or a normalized discriminator for `CLICK_EVENT == 0`

**Request.** Expose a discriminated event type such as `{ kind: 'tap', source }` at the SDK boundary. A new wire format can reserve zero for unknown events and give taps a nonzero ID while a compatibility decoder handles existing firmware.

**SignalTap evidence.** Protobuf can omit the zero value of `CLICK_EVENT`. SignalTap resolves it only inside a present gesture envelope and routes PCM independently. The regression suite covers audio frames arriving during capture. [Envelope decoder](app/src/events.ts) · [Event routing](app/src/main.ts#L241) · [Regression tests](tests/events-voice.test.ts) · [Even Realities issue #31](https://github.com/even-realities/everything-evenhub/issues/31)

**Acceptance.** A captured single tap produces one tap event with a source. Audio frames, unrelated lifecycle events and unknown envelopes produce no tap. Replay the same fixtures against hardware captures and simulator events.

## 5. On-device streaming STT transcript callbacks alongside raw 16 kHz PCM

**Request.** Offer a consent scoped session that emits interim and final transcripts with language, timestamps and explicit stop or cancel semantics. Keep raw 16 kHz PCM available under separate microphone permission. Expose offline availability so plugins can offer dictation without routing audio through their own server.

**SignalTap evidence.** The companion buffers 16 kHz signed PCM. The local backend wraps it as WAV and invokes whisper.cpp after release. The verified local run produced a structured Spot intent before order confirmation. [Capture and release](app/src/main.ts#L187) · [Local transcription](server/voice.ts#L42) · [Verified voice run](artifacts/flow-verification.json) · [Even Realities discussion #1](https://github.com/even-realities/feedback/discussions/1)

**Acceptance.** With networking disabled on a supported device, hold to speak, display interim text, and receive exactly one final transcript on release. Cancel delivers no final text and ends the microphone session. The app can use the final transcript to prepare a draft for a separate confirmation.
