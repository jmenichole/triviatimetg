// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, mergeSettings } from '../tgcloud/lib/config.js';

test('paid round floor defaults to a 5.00 prize pot', () => {
  assert.equal(DEFAULTS.minPotMicro, 5_000_000);
  assert.equal(mergeSettings({}).minPotMicro, 5_000_000);
});

test('a stored per-group minpot still overrides the default', () => {
  assert.equal(mergeSettings({ minPotMicro: 2_000_000 }).minPotMicro, 2_000_000);
});
