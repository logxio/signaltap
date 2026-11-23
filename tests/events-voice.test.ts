import { test } from 'node:test';
import assert from 'node:assert/strict';
import { eventTypeOf } from '../app/src/events';
import { pcmToWav } from '../server/voice';
test('audio-only event never becomes a click; zero-value envelope does', () => { assert.equal(eventTypeOf(undefined), null); assert.equal(eventTypeOf(null), null); assert.equal(eventTypeOf({}), 0); assert.equal(eventTypeOf({ eventType: 3 }), 3); });
test('WAV header matches actual PCM bytes and 16kHz s16le mono', () => {
  const pcm = Buffer.alloc(3200); pcm.writeInt16LE(-1200, 0); const wav = pcmToWav(pcm);
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF'); assert.equal(wav.readUInt32LE(4), wav.length - 8); assert.equal(wav.readUInt16LE(22), 1); assert.equal(wav.readUInt32LE(24), 16000); assert.equal(wav.readUInt32LE(28), 32000); assert.equal(wav.readUInt16LE(34), 16); assert.equal(wav.readUInt32LE(40), 3200); assert.equal(wav.readInt16LE(44), -1200);
});
test('WAV rejects empty, partial samples and excessive capture', () => { for (const length of [0, 3, 960002]) assert.throws(() => pcmToWav(Buffer.alloc(length))); });
