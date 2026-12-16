// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { describe, expect, it } from 'vitest';
import { parseAmount } from '../src/money';

describe('parseAmount leading dot', () => {
  it('accepts ".50" as 0.50', () => {
    expect(parseAmount('.50')).toBe(500_000);
  });
  it('still rejects junk', () => {
    expect(parseAmount('.')).toBeNull();
    expect(parseAmount('abc')).toBeNull();
  });
});
