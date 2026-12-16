// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Validates Telegram Mini App initData (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app).
// secret_key = HMAC_SHA256(key="WebAppData", data=bot_token)
// hash       = hex(HMAC_SHA256(key=secret_key, data=data_check_string))
// data_check_string = every received field except `hash`, as key=value, sorted by key, joined with "\n".

import { createHmac, timingSafeEqual } from 'node:crypto';

export const MAX_AUTH_AGE_SEC = 3600;
/** Allowed clock skew for an auth_date slightly in the future. */
const FUTURE_SKEW_SEC = 300;

export interface WebAppUser {
  id: number;
  username?: string;
  first_name?: string;
  last_name?: string;
  language_code?: string;
}

export interface ValidInitData {
  user: WebAppUser;
  authDate: number;
  startParam?: string;
}

export type InitDataError = 'missing' | 'no_hash' | 'bad_hash' | 'no_auth_date' | 'expired' | 'no_user';

export type InitDataResult = { ok: true; data: ValidInitData } | { ok: false; error: InitDataError };

export function webAppSecret(botToken: string): Buffer {
  return createHmac('sha256', 'WebAppData').update(botToken).digest();
}

export function dataCheckString(params: URLSearchParams): string {
  const pairs: string[] = [];
  for (const [k, v] of params) if (k !== 'hash') pairs.push(`${k}=${v}`);
  return pairs.sort().join('\n');
}

/** Builds a correctly signed initData string. Used by tests and local tooling, never by the server path. */
export function signInitData(fields: Record<string, string>, botToken: string): string {
  const params = new URLSearchParams(fields);
  const hash = createHmac('sha256', webAppSecret(botToken)).update(dataCheckString(params)).digest('hex');
  params.set('hash', hash);
  return params.toString();
}

export function validateInitData(raw: string | undefined | null, botToken: string, nowSec = Math.floor(Date.now() / 1000), maxAgeSec = MAX_AUTH_AGE_SEC): InitDataResult {
  if (!raw || !botToken) return { ok: false, error: 'missing' };
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(raw);
  } catch {
    return { ok: false, error: 'missing' };
  }
  const hash = params.get('hash');
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return { ok: false, error: 'no_hash' };
  const expected = createHmac('sha256', webAppSecret(botToken)).update(dataCheckString(params)).digest();
  const given = Buffer.from(hash, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, error: 'bad_hash' };

  const authDate = Number(params.get('auth_date'));
  if (!Number.isInteger(authDate) || authDate <= 0) return { ok: false, error: 'no_auth_date' };
  if (nowSec - authDate > maxAgeSec || authDate - nowSec > FUTURE_SKEW_SEC) return { ok: false, error: 'expired' };

  let user: WebAppUser;
  try {
    user = JSON.parse(params.get('user') ?? '');
  } catch {
    return { ok: false, error: 'no_user' };
  }
  if (!user || typeof user !== 'object' || !Number.isInteger(user.id)) return { ok: false, error: 'no_user' };
  const startParam = params.get('start_param') ?? undefined;
  return { ok: true, data: { user, authDate, startParam } };
}
