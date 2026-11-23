import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { telegramWebAppUser } from '../server/mini-app';

const now = 1_800_000_000_000;
const dummy = 'test-key';
function initData(authDate = now / 1000, user = '{"id":12345,"first_name":"Yan + Su"}') {
  const fields = new URLSearchParams({ user, query_id: 'embedded=plus+', signature: 'opaque-signature', auth_date: String(authDate) });
  const key = createHmac('sha256', 'WebAppData').update(dummy).digest();
  const canonical = Object.entries(Object.fromEntries(fields.entries())).sort(([a], [b]) => a.localeCompare(b))
    .map(([name, value]) => `${name}=${value}`).join('\n');
  fields.set('hash', createHmac('sha256', key).update(canonical).digest('hex'));
  return fields.toString();
}
test('Telegram Mini App validates decoded values and unsorted signed fields', () => {
  assert.equal(telegramWebAppUser(initData(), dummy, now), 12345);
});
test('Telegram Mini App rejects tampering, duplicate fields and another signing key', () => {
  const valid = initData();
  for (const invalid of [valid.replace('12345', '12346'), valid + '&query_id=extra', valid.split('&hash=')[0], 'x'.repeat(8193)]) {
    assert.equal(telegramWebAppUser(invalid, dummy, now), undefined);
  }
  assert.equal(telegramWebAppUser(valid, 'another-key', now), undefined);
});
test('Telegram Mini App rejects stale and future dates and invalid user IDs', () => {
  for (const invalid of [initData(now / 1000 - 301), initData(now / 1000 + 31), initData(now / 1000, '{"id":"12345"}'),
    initData(now / 1000, '{"id":0}'), initData(now / 1000, 'output')]) {
    assert.equal(telegramWebAppUser(invalid, dummy, now), undefined);
  }
});
