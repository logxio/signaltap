import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { transcribe, voiceStatus } from '../server/voice';

const pcm = Buffer.alloc(3200);
const endpoint = 'https://stt.example.test/transcribe';

async function localFixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'signaltap-voice-test-'));
  const env = process.env;
  t.after(async () => {
    process.env = env;
    await rm(dir, { recursive: true, force: true });
  });
  process.env = { ...env, PATH: dir, WHISPER_MODEL_PATH: join(dir, 'model.bin') };
  for (const key of ['STT_ENDPOINT', 'STT_API_KEY', 'STT_MODEL', 'STT_PROVIDER', 'WHISPER_CLI_PATH']) delete process.env[key];
  const model = process.env.WHISPER_MODEL_PATH!;
  const cli = join(dir, 'whisper-cli');
  await writeFile(model, 'test model');
  await writeFile(cli, `#!/bin/sh
[ "$1" = '-m' ] && [ "$2" = "$WHISPER_MODEL_PATH" ] && [ "$3" = '-f' ] && [ -s "$4" ] && [ "$5" = '--no-timestamps' ] && [ "$6" = '-nt' ] || exit 2
printf '%s' "$4" > "$2.wav-path"
[ ! -e "$2.fail" ] || exit 7
printf '  Long 0.1 ETH 3x  \\n'
`, { mode: 0o700 });
  return { cli, model };
}

async function assertWavRemoved(model: string) {
  const wav = await readFile(`${model}.wav-path`, 'utf8');
  assert.equal(existsSync(dirname(wav)), false);
}

test('explicit local Whisper overrides configured HTTP and cleans up its WAV', async t => {
  const { cli, model } = await localFixture(t);
  process.env.STT_PROVIDER = 'local';
  process.env.STT_ENDPOINT = endpoint;
  process.env.STT_API_KEY = 'test-key';
  process.env.WHISPER_CLI_PATH = cli;
  const http = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected HTTP request'); });
  assert.equal(voiceStatus(), 'configured');
  assert.equal(await transcribe(pcm), 'Long 0.1 ETH 3x');
  assert.equal(http.mock.callCount(), 0);
  await assertWavRemoved(model);
});

test('missing HTTP credentials fall back to whisper-cli on PATH', async t => {
  await localFixture(t);
  assert.equal(voiceStatus(), 'configured');
  assert.equal(await transcribe(pcm), 'Long 0.1 ETH 3x');
  process.env.STT_ENDPOINT = endpoint;
  assert.equal(await transcribe(pcm), 'Long 0.1 ETH 3x');
  delete process.env.STT_ENDPOINT;
  process.env.STT_API_KEY = 'test-key';
  assert.equal(await transcribe(pcm), 'Long 0.1 ETH 3x');
});

test('local Whisper requires both an executable CLI and a readable model', async t => {
  const { cli, model } = await localFixture(t);
  process.env.WHISPER_CLI_PATH = `${cli}.missing`;
  assert.equal(voiceStatus(), 'setup_required');
  await assert.rejects(transcribe(pcm), /Voice setup required/);

  process.env.WHISPER_CLI_PATH = cli;
  process.env.WHISPER_MODEL_PATH = `${model}.missing`;
  process.env.STT_ENDPOINT = endpoint;
  process.env.STT_API_KEY = 'test-key';
  process.env.STT_PROVIDER = 'local';
  assert.equal(voiceStatus(), 'setup_required');
  await assert.rejects(transcribe(pcm), /Voice setup required/);
});

test('a failing local CLI removes its temporary WAV and reports the error', async t => {
  const { model } = await localFixture(t);
  await writeFile(`${model}.fail`, '');
  await assert.rejects(transcribe(pcm), { code: 7 });
  await assertWavRemoved(model);
});

test('complete HTTP configuration preserves both remote providers with local Whisper available', async t => {
  const { model } = await localFixture(t);
  process.env.STT_ENDPOINT = endpoint;
  process.env.STT_API_KEY = 'test-key';
  process.env.STT_MODEL = 'custom-whisper';
  const http = t.mock.method(globalThis, 'fetch', async (url: string, request: RequestInit) => {
    assert.equal(url, endpoint);
    assert.equal(request.method, 'POST');
    const headers = new Headers(request.headers);
    if (process.env.STT_PROVIDER === 'deepgram') {
      assert.equal(headers.get('Authorization'), 'Token test-key');
      assert.equal(headers.get('Content-Type'), 'audio/wav');
      assert.equal(Buffer.from(request.body as Uint8Array).toString('ascii', 0, 4), 'RIFF');
      return Response.json({ results: { channels: [{ alternatives: [{ transcript: ' Deepgram command ' }] }] } });
    }
    assert.equal(headers.get('Authorization'), 'Bearer test-key');
    assert.ok(request.body instanceof FormData);
    assert.equal(request.body.get('model'), 'custom-whisper');
    const audio = request.body.get('file');
    assert.ok(audio instanceof File);
    assert.equal(audio.name, 'command.wav');
    assert.equal(Buffer.from(await audio.arrayBuffer()).toString('ascii', 0, 4), 'RIFF');
    return Response.json({ text: ' Whisper command ' });
  });

  assert.equal(voiceStatus(), 'configured');
  assert.equal(await transcribe(pcm), 'Whisper command');
  process.env.STT_PROVIDER = 'deepgram';
  assert.equal(await transcribe(pcm), 'Deepgram command');
  assert.equal(http.mock.callCount(), 2);
  assert.equal(existsSync(`${model}.wav-path`), false);
});
