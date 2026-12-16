// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { dataCheckString, signInitData, validateInitData, webAppSecret } from '../src/initData';

const TOKEN = '123456:TEST-token-not-real';
const NOW = 1_800_000_000;
const user = JSON.stringify({ id: 42, username: 'Ann', first_name: 'Ann' });

describe('Telegram initData validation', () => {
  it('accepts a correctly signed, fresh initData and returns the user', () => {
    const raw = signInitData({ auth_date: String(NOW - 10), query_id: 'AAH', user, start_param: 'r7' }, TOKEN);
    const r = validateInitData(raw, TOKEN, NOW);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.data.user.id).toBe(42);
      expect(r.data.user.username).toBe('Ann');
      expect(r.data.startParam).toBe('r7');
    }
  });

  it('follows the documented algorithm (WebAppData secret, sorted key=value lines, hash excluded)', () => {
    const params = new URLSearchParams({ user, auth_date: String(NOW), hash: 'x', a: '1' });
    expect(dataCheckString(params)).toBe(`a=1\nauth_date=${NOW}\nuser=${user}`);
    const expected = createHmac('sha256', createHmac('sha256', 'WebAppData').update(TOKEN).digest()).update(dataCheckString(params)).digest('hex');
    const signed = new URLSearchParams(signInitData({ user, auth_date: String(NOW), a: '1' }, TOKEN));
    expect(signed.get('hash')).toBe(expected);
    expect(webAppSecret(TOKEN).length).toBe(32);
  });

  it('rejects a tampered field, a wrong token, and a missing or malformed hash', () => {
    const raw = signInitData({ auth_date: String(NOW), user }, TOKEN);
    const tampered = raw.replace(encodeURIComponent('"id":42'), encodeURIComponent('"id":43'));
    expect(tampered).not.toBe(raw);
    expect(validateInitData(tampered, TOKEN, NOW)).toEqual({ ok: false, error: 'bad_hash' });
    expect(validateInitData(raw, '999:other', NOW)).toEqual({ ok: false, error: 'bad_hash' });
    expect(validateInitData(`auth_date=${NOW}&user=${encodeURIComponent(user)}`, TOKEN, NOW)).toEqual({ ok: false, error: 'no_hash' });
    expect(validateInitData(`${raw.replace(/hash=[0-9a-f]+/, 'hash=zz')}`, TOKEN, NOW)).toEqual({ ok: false, error: 'no_hash' });
    expect(validateInitData('', TOKEN, NOW)).toEqual({ ok: false, error: 'missing' });
    expect(validateInitData(null, TOKEN, NOW)).toEqual({ ok: false, error: 'missing' });
  });

  it('rejects stale auth_date (older than 1 hour) and far-future auth_date', () => {
    expect(validateInitData(signInitData({ auth_date: String(NOW - 3600), user }, TOKEN), TOKEN, NOW).ok).toBe(true);
    expect(validateInitData(signInitData({ auth_date: String(NOW - 3601), user }, TOKEN), TOKEN, NOW)).toEqual({ ok: false, error: 'expired' });
    expect(validateInitData(signInitData({ auth_date: String(NOW + 3600), user }, TOKEN), TOKEN, NOW)).toEqual({ ok: false, error: 'expired' });
    expect(validateInitData(signInitData({ user }, TOKEN), TOKEN, NOW)).toEqual({ ok: false, error: 'no_auth_date' });
  });

  it('rejects signed data without a usable user', () => {
    expect(validateInitData(signInitData({ auth_date: String(NOW) }, TOKEN), TOKEN, NOW)).toEqual({ ok: false, error: 'no_user' });
    expect(validateInitData(signInitData({ auth_date: String(NOW), user: '{"id":"x"}' }, TOKEN), TOKEN, NOW)).toEqual({ ok: false, error: 'no_user' });
  });
});
