// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config';
import { Store } from '../src/db';
import { AdminResolver, GROUP_SETTING_KEY, GroupBinding, setupStatus, setupStatusText } from '../src/groupSetup';

const GROUP = { id: -1001, type: 'supergroup' };
const OTHER = { id: -2002, type: 'group' };

describe('GroupBinding: adoption', () => {
  it('waits for a group when nothing is set', () => {
    const b = new GroupBinding(Store.open(':memory:'), null);
    expect(b.current()).toBeNull();
  });

  it('adopts the first group or supergroup and persists it', async () => {
    const store = Store.open(':memory:');
    const b = new GroupBinding(store, null);
    expect(await b.consider(GROUP)).toBe('adopted');
    expect(b.current()).toBe(-1001);
    expect(store.getSetting(GROUP_SETTING_KEY)).toBe('-1001');
    // A fresh binding on the same DB (restart with a persistent volume) keeps it.
    expect(new GroupBinding(store, null).current()).toBe(-1001);
    expect(await b.consider(GROUP)).toBe('same');
  });

  it('never adopts private chats or channels', async () => {
    const b = new GroupBinding(Store.open(':memory:'), null);
    expect(await b.consider({ id: 42, type: 'private' })).toBe('not_group');
    expect(await b.consider({ id: -100, type: 'channel' })).toBe('not_group');
    expect(await b.consider(undefined)).toBe('not_group');
    expect(b.current()).toBeNull();
  });

  it('re-adopts after a DB reset', async () => {
    const b1 = new GroupBinding(Store.open(':memory:'), null);
    await b1.consider(GROUP);
    const b2 = new GroupBinding(Store.open(':memory:'), null); // SQLite reset on restart
    expect(b2.current()).toBeNull();
    expect(await b2.consider(GROUP)).toBe('adopted');
    expect(b2.current()).toBe(-1001);
  });

  it('refuses a group when the owner check fails', async () => {
    const b = new GroupBinding(Store.open(':memory:'), null);
    expect(await b.consider(OTHER, async () => false)).toBe('not_owner');
    expect(b.current()).toBeNull();
    expect(await b.consider(GROUP, async () => true)).toBe('adopted');
  });

  it('release forgets a DB-adopted group so the next one can be adopted', async () => {
    const b = new GroupBinding(Store.open(':memory:'), null);
    await b.consider(GROUP);
    expect(b.release(OTHER.id)).toBe(false);
    expect(b.release(GROUP.id)).toBe(true);
    expect(await b.consider(OTHER)).toBe('adopted');
  });
});

describe('GroupBinding: locking to one group', () => {
  it('locks to the adopted group and ignores others', async () => {
    const b = new GroupBinding(Store.open(':memory:'), null);
    await b.consider(GROUP);
    expect(await b.consider(OTHER)).toBe('locked');
    expect(b.current()).toBe(-1001);
  });

  it('GROUP_CHAT_ID wins over the DB and locks everything else', async () => {
    const store = Store.open(':memory:');
    store.setSetting(GROUP_SETTING_KEY, String(OTHER.id));
    const b = new GroupBinding(store, -1001);
    expect(b.fromEnv()).toBe(true);
    expect(b.current()).toBe(-1001);
    expect(await b.consider(OTHER)).toBe('locked');
    expect(await b.consider(GROUP)).toBe('same');
    expect(b.release(-1001)).toBe(false);
  });

  it('a group that adopts while the owner check is pending wins', async () => {
    const store = Store.open(':memory:');
    const b = new GroupBinding(store, null);
    const res = await b.consider(OTHER, async () => {
      store.setSetting(GROUP_SETTING_KEY, String(GROUP.id));
      return true;
    });
    expect(res).toBe('locked');
    expect(b.current()).toBe(-1001);
  });
});

describe('AdminResolver', () => {
  it('uses the game group admins when ADMIN_IDS is unset', async () => {
    const r = new AdminResolver(new Set(), async () => [1, 2]);
    expect(await r.isAdmin(1, -1001)).toBe(true);
    expect(await r.isAdmin(3, -1001)).toBe(false);
    expect(await r.isAdmin(1, null)).toBe(false);
    expect(await r.isAdmin(undefined, -1001)).toBe(false);
  });

  it('adds ADMIN_IDS on top of the group admins', async () => {
    const r = new AdminResolver(new Set([99]), async () => [1]);
    expect(await r.isAdmin(99, -1001)).toBe(true);
    expect(await r.isAdmin(99, null)).toBe(true); // env admins work even before a group is set
    expect(await r.isAdmin(1, -1001)).toBe(true);
    expect(await r.isAdmin(2, -1001)).toBe(false);
  });

  it('caches the admin list for 5 minutes and refetches on a miss', async () => {
    let t = 0;
    let list = [1];
    const fetch = vi.fn(async () => list);
    const r = new AdminResolver(new Set(), fetch, () => t);
    expect(await r.isAdmin(1, -1001)).toBe(true);
    list = [2];
    t = 4 * 60_000;
    expect(await r.isAdmin(2, -1001)).toBe(false); // still cached
    expect(fetch).toHaveBeenCalledTimes(1);
    t = 5 * 60_000 + 1;
    expect(await r.isAdmin(2, -1001)).toBe(true); // expired: refetched
    expect(fetch).toHaveBeenCalledTimes(2);
    r.invalidate(-1001);
    await r.isAdmin(2, -1001);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('falls back to the stale list when Telegram fails, or nobody when there is none', async () => {
    let t = 0;
    let fail = false;
    const r = new AdminResolver(new Set(), async () => {
      if (fail) throw new Error('network');
      return [1];
    }, () => t);
    fail = true;
    expect(await r.isAdmin(1, -1)).toBe(false);
    fail = false;
    expect(await r.isAdmin(1, -1001)).toBe(true);
    fail = true;
    t = 10 * 60_000;
    expect(await r.isAdmin(1, -1001)).toBe(true);
  });

  it('ownerAdministers accepts any group without ADMIN_IDS, else only groups an env admin runs', async () => {
    expect(await new AdminResolver(new Set(), async () => []).ownerAdministers(-1)).toBe(true);
    const r = new AdminResolver(new Set([99]), async (id) => (id === -1001 ? [99, 5] : [5]));
    expect(await r.ownerAdministers(-1001)).toBe(true);
    expect(await r.ownerAdministers(-2002)).toBe(false);
  });
});

describe('setup status', () => {
  it('reports group, admin and pin state', () => {
    expect(setupStatus(null, false, null)).toEqual({ groupSet: false, groupFromEnv: false, botIsAdmin: null, canPin: null });
    expect(setupStatus(-1, false, { status: 'member' })).toMatchObject({ groupSet: true, botIsAdmin: false, canPin: false });
    expect(setupStatus(-1, true, { status: 'administrator', can_pin_messages: false })).toMatchObject({ groupFromEnv: true, botIsAdmin: true, canPin: false });
    expect(setupStatus(-1, false, { status: 'administrator', can_pin_messages: true })).toMatchObject({ botIsAdmin: true, canPin: true });
    const txt = setupStatusText(setupStatus(-1, false, { status: 'member' }));
    expect(txt).toContain('Bot is admin: no');
    expect(txt).toContain('Make me an admin');
    expect(setupStatusText(setupStatus(null, false, null))).toContain('add me to your group');
  });
});

describe('config overrides', () => {
  it('GROUP_CHAT_ID and ADMIN_IDS are optional', () => {
    const c = loadConfig({}, { requireToken: false });
    expect(c.groupChatId).toBeNull();
    expect(c.adminIds.size).toBe(0);
  });
  it('parses them when set and rejects a bad group ID', () => {
    const c = loadConfig({ GROUP_CHAT_ID: '-1001', ADMIN_IDS: '1, 2,x' }, { requireToken: false });
    expect(c.groupChatId).toBe(-1001);
    expect([...c.adminIds]).toEqual([1, 2]);
    expect(() => loadConfig({ GROUP_CHAT_ID: 'abc' }, { requireToken: false })).toThrow(/GROUP_CHAT_ID/);
  });
});
