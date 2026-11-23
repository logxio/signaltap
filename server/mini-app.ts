import { createHmac, timingSafeEqual } from 'node:crypto';

export function telegramWebAppUser(
  initData: unknown, botToken: string | undefined, now = Date.now(),
): number | undefined {
  if (typeof initData !== 'string' || initData.length > 8192 || !botToken) return;
  const fields = new URLSearchParams(initData);
  if (new Set(fields.keys()).size !== [...fields].length) return;
  const hash = fields.get('hash');
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) return;
  fields.delete('hash');
  const authDate = fields.get('auth_date') ?? '';
  if (!/^\d+$/.test(authDate)) return;
  const age = Math.floor(now / 1000) - Number(authDate);
  if (age < -30 || age > 300) return;
  fields.sort();
  const data = [...fields].map(([key, value]) => `${key}=${value}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(botToken).digest();
  const expected = createHmac('sha256', secret).update(data).digest();
  if (!timingSafeEqual(expected, Buffer.from(hash, 'hex'))) return;
  try {
    const user = JSON.parse(fields.get('user') ?? 'null');
    if (Number.isSafeInteger(user?.id) && user.id > 0) return user.id;
  } catch { return undefined; }
}
