// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { beforeEach, describe, expect, it } from 'vitest';
import { BigGameLobby, formatCountdown, poolShortfall, shouldTriggerBigGame } from '../src/bigGame';
import { loadConfig, Settings } from '../src/config';
import { Store } from '../src/db';
import { applyTip, TAG_MATCH_WINDOW_MS } from '../src/tipLedger';
import { ParsedTip } from '../src/tipParser';

const MIN = 50_000_000; // 50 USDC default
const tip = (sender: string, amountMicro: number, tagged = false): ParsedTip => ({ sender, recipient: 'vault', amountMicro, token: 'USDC', tagged });

describe('shouldTriggerBigGame (sponsor-pool threshold)', () => {
  it('triggers only once the pool reaches the minimum', () => {
    expect(shouldTriggerBigGame({ poolMicro: 49_999_999, minMicro: MIN, phase: 'idle', otherGameRunning: false })).toBe(false);
    expect(shouldTriggerBigGame({ poolMicro: 50_000_000, minMicro: MIN, phase: 'idle', otherGameRunning: false })).toBe(true);
    expect(shouldTriggerBigGame({ poolMicro: 80_000_000, minMicro: MIN, phase: 'idle', otherGameRunning: false })).toBe(true);
  });
  it('does not re-trigger during a countdown or a live Big Game, and waits for a paid round to finish', () => {
    expect(shouldTriggerBigGame({ poolMicro: MIN, minMicro: MIN, phase: 'countdown', otherGameRunning: false })).toBe(false);
    expect(shouldTriggerBigGame({ poolMicro: MIN, minMicro: MIN, phase: 'running', otherGameRunning: true })).toBe(false);
    expect(shouldTriggerBigGame({ poolMicro: MIN, minMicro: MIN, phase: 'idle', otherGameRunning: true })).toBe(false);
  });
  it('never triggers with a zero/negative minimum', () => {
    expect(shouldTriggerBigGame({ poolMicro: 1, minMicro: 0, phase: 'idle', otherGameRunning: false })).toBe(false);
  });
  it('reports the shortfall', () => {
    expect(poolShortfall(30_000_000, MIN)).toBe(20_000_000);
    expect(poolShortfall(60_000_000, MIN)).toBe(0);
  });
});

describe('BigGameLobby (free join)', () => {
  it('lets anyone join free, once', () => {
    const l = new BigGameLobby();
    expect(l.join(1, 'Alice')).toBe('joined');
    expect(l.join(1, 'alice')).toBe('already');
    expect(l.join(2, 'bob')).toBe('joined');
    expect(l.count()).toBe(2);
    expect(l.usernames()).toEqual(['alice', 'bob']);
  });
  it('a sponsor joins exactly like anyone else: one seat, no weight', () => {
    const l = new BigGameLobby();
    expect(l.join(9, 'bigsponsor')).toBe('joined');
    expect(l.join(9, 'bigsponsor')).toBe('already');
    expect(l.entries()).toEqual([['bigsponsor', 9]]);
  });
  it('requires a username (needed for the payout line) and closes at start', () => {
    const l = new BigGameLobby();
    expect(l.join(3, undefined)).toBe('no_username');
    l.close();
    expect(l.join(4, 'late')).toBe('closed');
    expect(l.isOpen()).toBe(false);
  });
  it('formats the countdown', () => {
    expect(formatCountdown(600_000)).toBe('10:00');
    expect(formatCountdown(61_500)).toBe('1:02');
    expect(formatCountdown(-5)).toBe('0:00');
  });
});

describe('applyTip routing: sponsor tips fund the pool only', () => {
  let store: Store;
  let s: Settings;
  beforeEach(() => {
    store = Store.open(':memory:');
    s = loadConfig({ BIG_GAME_MIN: '50' }, { requireToken: false }).defaults;
  });

  it('a #biggame tip goes to the pool and creates no balance or entries', () => {
    const r = applyTip(store, s, tip('sponsor1', 30_000_000, true), 'k1', 'forward');
    expect(r).toMatchObject({ status: 'sponsor', poolMicro: 30_000_000, poolReady: false });
    expect(store.balance('sponsor1')).toBe(0);
    expect(store.entrants(s.entryPriceMicro)).toEqual([]);
  });

  it('the pool becomes ready exactly when sponsors reach the minimum', () => {
    applyTip(store, s, tip('a', 30_000_000, true), 'k1', 'forward');
    const r = applyTip(store, s, tip('b', 20_000_000, true), 'k2', 'forward');
    expect(r).toMatchObject({ status: 'sponsor', poolMicro: 50_000_000, poolReady: true });
  });

  it("routes by the sender's own '/tip ... #biggame' command when the confirmation lacks the tag", () => {
    const now = 1_000_000;
    store.addPendingTag('carol', 25_000_000, now);
    const r = applyTip(store, s, tip('carol', 25_000_000), 'k1', 'forward', now + 60_000);
    expect(r.status).toBe('sponsor');
    // A different amount is an entry, not a sponsorship.
    const e = applyTip(store, s, tip('carol', 250_000), 'k2', 'forward', now + 61_000);
    expect(e).toMatchObject({ status: 'entry', entries: 1 });
  });

  it('expired #biggame intents do not route', () => {
    store.addPendingTag('dan', 5_000_000, 0);
    const r = applyTip(store, s, tip('dan', 5_000_000), 'k1', 'forward', TAG_MATCH_WINDOW_MS + 1);
    expect(r.status).toBe('entry');
  });

  it('a normal tip buys 0.25 entries; duplicates are never double-counted', () => {
    expect(applyTip(store, s, tip('erin', 1_000_000), 'dup', 'forward')).toMatchObject({ status: 'entry', entries: 4 });
    expect(applyTip(store, s, tip('erin', 1_000_000), 'dup', 'direct')).toEqual({ status: 'duplicate' });
    expect(store.balance('erin')).toBe(1_000_000);
    expect(store.poolBalance()).toBe(0);
  });

  it('pool reservation and release are ledgered', () => {
    applyTip(store, s, tip('a', 60_000_000, true), 'k1', 'forward');
    const id = store.createRound({ kind: 'big', status: 'lobby', potMicro: 60_000_000 });
    store.poolAdd(-60_000_000, 'reserve', id);
    expect(store.poolBalance()).toBe(0);
    store.poolAdd(10_000, 'unallocated', id);
    expect(store.poolBalance()).toBe(10_000);
    expect(store.poolNetForRound(id)).toBe(-59_990_000);
  });
});
