// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { describe, expect, it } from 'vitest';
import { loadConfig, parsePublicUrl } from '../src/config';
import { groupPlayKeyboard, miniAppLink, privatePlayKeyboard } from '../src/miniapp';

describe('Mini App links', () => {
  it('uses the Direct Link format when a BotFather short name is set', () => {
    expect(miniAppLink({ botUsername: '@DegenArenaBot', shortName: 'arena' }, 12)).toBe('https://t.me/DegenArenaBot/arena?startapp=r12');
  });
  it('falls back to the Main Mini App link', () => {
    expect(miniAppLink({ botUsername: 'DegenArenaBot', shortName: null })).toBe('https://t.me/DegenArenaBot?startapp=play');
  });
  it('group keyboard is a url button (web_app buttons are not allowed in groups)', () => {
    const btn = groupPlayKeyboard({ botUsername: 'B', shortName: 'arena' }, 1).inline_keyboard[0][0] as Record<string, unknown>;
    expect(btn.url).toBe('https://t.me/B/arena?startapp=r1');
    expect(btn.web_app).toBeUndefined();
  });
  it('private keyboard is a web_app button', () => {
    const btn = privatePlayKeyboard('https://x.example').inline_keyboard[0][0] as Record<string, unknown>;
    expect(btn.web_app).toEqual({ url: 'https://x.example' });
  });
});

describe('Mini App config', () => {
  const base = { VAULT_USERNAME: 'v' };
  it('defaults: no PUBLIC_URL (chat answering), PORT 8080, 20 s lead', () => {
    const c = loadConfig(base, { requireToken: false });
    expect(c.publicUrl).toBeNull();
    expect(c.port).toBe(8080);
    expect(c.miniAppShortName).toBeNull();
    expect(c.miniAppLeadMs).toBe(20_000);
  });
  it('reads PUBLIC_URL, PORT and MINIAPP_SHORT_NAME', () => {
    const c = loadConfig({ ...base, PUBLIC_URL: 'https://arena.example.com/', PORT: '3000', MINIAPP_SHORT_NAME: 'arena' }, { requireToken: false });
    expect(c.publicUrl).toBe('https://arena.example.com');
    expect(c.port).toBe(3000);
    expect(c.miniAppShortName).toBe('arena');
  });
  it('requires https and a valid port', () => {
    expect(() => parsePublicUrl('http://arena.example.com')).toThrow(/https/);
    expect(() => parsePublicUrl('not a url')).toThrow();
    expect(() => loadConfig({ ...base, PORT: '0' }, { requireToken: false })).toThrow(/PORT/);
    expect(() => loadConfig({ ...base, MINIAPP_SHORT_NAME: 'a b' }, { requireToken: false })).toThrow(/MINIAPP_SHORT_NAME/);
  });
});
