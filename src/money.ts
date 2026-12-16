// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// All money is held as integer micro-units (1 USDC = 1,000,000 micro) so no float ever touches a balance.

export const MICRO = 1_000_000;

/** Parse a decimal amount string ("0.25", "1,000.5", "50") into micro-units. Returns null if invalid. */
export function parseAmount(input: string): number | null {
  let cleaned = input.trim().replace(/,/g, '');
  if (cleaned.startsWith('.')) cleaned = '0' + cleaned; // accept ".50"
  const m = /^(\d{1,12})(?:\.(\d+))?$/.exec(cleaned);
  if (!m) return null;
  const whole = Number(m[1]);
  const fracRaw = m[2] ?? '';
  // Anything beyond 6 decimals must be zeros, otherwise we cannot represent it exactly.
  if (fracRaw.length > 6 && /[1-9]/.test(fracRaw.slice(6))) return null;
  const frac = Number((fracRaw + '000000').slice(0, 6));
  return whole * MICRO + frac;
}

/** Format micro-units as a human amount, trimming trailing zeros but keeping at least 2 decimals. */
export function formatAmount(micro: number): string {
  const negative = micro < 0;
  const abs = Math.abs(micro);
  const whole = Math.floor(abs / MICRO);
  let frac = String(abs % MICRO).padStart(6, '0').replace(/0+$/, '');
  if (frac.length < 2) frac = frac.padEnd(2, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

/** Floor micro-units to a number of decimals (e.g. 2 => whole cents). */
export function floorToDecimals(micro: number, decimals: number): number {
  const d = Math.max(0, Math.min(6, Math.floor(decimals)));
  const unit = 10 ** (6 - d);
  return Math.floor(micro / unit) * unit;
}

/** micro * bps / 10000, floored, computed in BigInt so large pools cannot overflow. */
export function mulBps(micro: number, bps: number): number {
  return Number((BigInt(micro) * BigInt(bps)) / 10000n);
}

/** Parse a percent string like "5" or "2.5" into basis points (1% = 100 bps). */
export function percentToBps(input: string): number | null {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(input.trim().replace(/%$/, ''));
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

export function bpsToPercent(bps: number): string {
  const whole = Math.floor(bps / 100);
  const frac = bps % 100;
  return frac === 0 ? `${whole}` : `${whole}.${String(frac).padStart(2, '0').replace(/0$/, '')}`;
}
