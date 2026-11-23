export function pcmToWav(pcm: Buffer): Buffer {
  if (!pcm.length || pcm.length % 2 !== 0 || pcm.length > 16000 * 2 * 30) throw new Error('Provide 16kHz s16le mono PCM, up to 30 seconds.');
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8); header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28); header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
export async function transcribe(pcm: Buffer): Promise<string> {
  const wav = pcmToWav(pcm);
  const endpoint = process.env.STT_ENDPOINT;
  if (!endpoint || !process.env.STT_API_KEY) throw new Error('Voice setup required. Configure STT_ENDPOINT and STT_API_KEY or use the text intent console.');
  let response: Response;
  if (process.env.STT_PROVIDER === 'deepgram') {
    response = await fetch(endpoint, { method: 'POST', headers: { Authorization: `Token ${process.env.STT_API_KEY}`, 'Content-Type': 'audio/wav' }, body: new Uint8Array(wav), signal: AbortSignal.timeout(20000) });
  } else {
    const form = new FormData(); form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'command.wav'); form.append('model', process.env.STT_MODEL || 'whisper-1');
    response = await fetch(endpoint, { method: 'POST', headers: { Authorization: `Bearer ${process.env.STT_API_KEY}` }, body: form, signal: AbortSignal.timeout(20000) });
  }
  if (!response.ok) throw new Error(`Transcription endpoint returned ${response.status}: ${(await response.text()).slice(0, 200)}`);
  const data = await response.json() as { text?: string; results?: { channels?: { alternatives?: { transcript?: string }[] }[] } };
  const text = data.text ?? data.results?.channels?.[0]?.alternatives?.[0]?.transcript;
  if (!text?.trim()) throw new Error('No speech detected. Hold and speak again.');
  return text.trim();
}
