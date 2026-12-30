// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// All money is integer micro-units (1 USDC = 1,000,000 micro). No float ever touches a balance.

export const MICRO = 1_000_000;

/** "0.25", "1,000.5", "50", ".5" -> micro-units, or null if invalid. */
export function parseAmount(input) {
  if (input === null || input === undefined) return null;
  let cleaned = String(input).trim().replace(/^\$/, '').replace(/,/g, '');
  if (cleaned.startsWith('.')) cleaned = '0' + cleaned;
  const m = /^(\d{1,12})(?:\.(\d+))?$/.exec(cleaned);
  if (!m) return null;
  const fracRaw = m[2] ?? '';
  if (fracRaw.length > 6 && /[1-9]/.test(fracRaw.slice(6))) return null;
  return Number(m[1]) * MICRO + Number((fracRaw + '000000').slice(0, 6));
}

/** micro -> "1.50", "0.25", "10.00", "0.125". At least 2 decimals. */
export function formatAmount(micro) {
  const neg = micro < 0;
  const abs = Math.abs(micro);
  const whole = Math.floor(abs / MICRO);
  let frac = String(abs % MICRO).padStart(6, '0').replace(/0+$/, '');
  if (frac.length < 2) frac = frac.padEnd(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

/** Floor micro to N decimals (2 = whole cents). */
export function floorToDecimals(micro, decimals = 2) {
  const d = Math.max(0, Math.min(6, Math.floor(decimals)));
  const unit = 10 ** (6 - d);
  return Math.floor(micro / unit) * unit;
}

/** micro * bps / 10000, floored, in BigInt so big pools cannot overflow. */
export function mulBps(micro, bps) {
  return Number((BigInt(micro) * BigInt(bps)) / 10000n);
}

/** "7" or "2.5" or "7%" -> basis points (1% = 100). */
export function percentToBps(input) {
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(String(input).trim().replace(/%$/, ''));
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
}

export function bpsToPercent(bps) {
  const whole = Math.floor(bps / 100);
  const frac = bps % 100;
  return frac === 0 ? `${whole}` : `${whole}.${String(frac).padStart(2, '0').replace(/0$/, '')}`;
}
