import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const runWhisper = promisify(execFile);
const defaultModel = fileURLToPath(new URL('../.models/ggml-tiny.en.bin', import.meta.url));

function isAccessibleFile(path: string, mode: number): boolean {
  try {
    accessSync(path, mode);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function voiceProvider() {
  const { STT_PROVIDER, STT_ENDPOINT, STT_API_KEY, STT_MODEL, WHISPER_CLI_PATH, WHISPER_MODEL_PATH, PATH } = process.env;
  if (STT_PROVIDER !== 'local' && STT_ENDPOINT && STT_API_KEY) {
    return { kind: 'http' as const, endpoint: STT_ENDPOINT, key: STT_API_KEY, deepgram: STT_PROVIDER === 'deepgram', model: STT_MODEL || 'whisper-1' };
  }

  const model = resolve(WHISPER_MODEL_PATH || defaultModel);
  if (!isAccessibleFile(model, constants.R_OK)) return;
  const candidates = WHISPER_CLI_PATH
    ? [resolve(WHISPER_CLI_PATH)]
    : [...(PATH || '').split(delimiter).filter(Boolean).map(dir => resolve(dir, 'whisper-cli')), '/opt/homebrew/bin/whisper-cli'];
  const cli = candidates.find(path => isAccessibleFile(path, constants.X_OK));
  if (cli) return { kind: 'local' as const, cli, model };
}

export function voiceProviderKind() { return voiceProvider()?.kind; }

export function voiceStatus(): 'configured' | 'setup_required' {
  return voiceProvider() ? 'configured' : 'setup_required';
}

export function pcmToWav(pcm: Buffer): Buffer {
  if (!pcm.length || pcm.length % 2 !== 0 || pcm.length > 16000 * 2 * 30) throw new Error('Provide 16kHz s16le mono PCM, up to 30 seconds.');
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8); header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
export async function transcribe(pcm: Buffer): Promise<string> {
  const wav = pcmToWav(pcm);
  const provider = voiceProvider();
  if (!provider) {
    throw new Error('Voice setup required. Install whisper-cli and its model, configure STT_ENDPOINT and STT_API_KEY for HTTP transcription, or use the text intent console.');
  }
  let text: string | undefined;
  if (provider.kind === 'local') {
    const dir = await mkdtemp(join(tmpdir(), 'signaltap-whisper-'));
    try {
      const file = join(dir, 'command.wav');
      await writeFile(file, wav);
      const { stdout } = await runWhisper(provider.cli, ['-m', provider.model, '-f', file, '--no-timestamps', '-nt'], { timeout: 20000 });
      text = stdout;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } else {
    text = await transcribeHttp(wav, provider);
  }
  if (!text?.trim()) throw new Error('No speech detected. Hold and speak again.');
  return text.trim();
}

async function transcribeHttp(wav: Buffer, { endpoint, key, deepgram, model }: { endpoint: string; key: string; deepgram: boolean; model: string }) {
  let response: Response;
  if (deepgram) {
    response = await fetch(endpoint, { method: 'POST', headers: { Authorization: `Token ${key}`, 'Content-Type': 'audio/wav' }, body: new Uint8Array(wav), signal: AbortSignal.timeout(20000) });
  } else {
    const form = new FormData(); form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'command.wav'); form.append('model', model);
    response = await fetch(endpoint, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(20000) });
  }
  if (!response.ok) throw new Error(`Transcription endpoint returned ${response.status}: ${(await response.text()).slice(0, 200)}`);
  const data = await response.json() as { text?: string; results?: { channels?: { alternatives?: { transcript?: string }[] }[] } };
  return data.text ?? data.results?.channels?.[0]?.alternatives?.[0]?.transcript;
}
