// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, mergeSettings } from '../tgcloud/lib/config.js';

test('no paid entries or house cut in the defaults; the pot tip line defaults to 10', () => {
  for (const k of ['entryPriceMicro', 'minPotMicro', 'cutBps']) assert.equal(k in DEFAULTS, false, k);
  assert.equal(DEFAULTS.potTipMicro, 10_000_000);
  assert.equal(DEFAULTS.sponsorMinMicro, 10_000_000);
});

test('old saved paid-entry settings are dropped on load', () => {
  const s = mergeSettings({ minPotMicro: 2_000_000, cutBps: 700, entryPriceMicro: 250_000, potTipMicro: 5_000_000 });
  assert.equal(s.minPotMicro, undefined);
  assert.equal(s.cutBps, undefined);
  assert.equal(s.potTipMicro, 5_000_000);
});
