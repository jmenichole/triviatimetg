// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Isolated, pure parsers for @cctip_bot tip confirmations and players' own /tip commands.
//
// IMPORTANT: the confirmation patterns below are best guesses. The real @cctip_bot message
// format MUST be confirmed against live output before going live (see README). Add or adjust
// patterns in CONFIRMATION_PATTERNS and add the real string to tests/tipParser.test.ts.

import { parseAmount } from './money';

export interface ParsedTip {
  sender: string; // lowercase username, no @
  recipient: string; // lowercase username, no @
  amountMicro: number;
  token: string; // uppercase
  tagged: boolean; // message contained the Big Game tag
  topic?: string | null; // category named after the tag, if any
  dadTagged?: boolean; // message contained the Degens Against Decency sponsor tag (and not the Big Game tag)
  lockerTagged?: boolean; // personal locker deposit. Not a sponsor tag and not a faucet donation.
  faucetTagged?: boolean; // opted-in faucet donation. Never set on a normal locker or entry tip.
}

export interface ParseOptions {
  vaultUsername: string;
  token?: string; // default USDC
  tag?: Tags; // Open Tab sponsor tag(s); default #opentab and #biggame
  dadTag?: string; // Degens Against Decency sponsor tag, e.g. #dad. Unset: never matched.
  lockerTag?: string; // Personal locker tag, e.g. #locker. Unset: never matched.
  faucetTag?: string; // Faucet donation tag, e.g. #faucet. Unset: never matched.
}

const USER = '@([A-Za-z0-9_]{3,32})';
const AMT = '([0-9][0-9,]*(?:\\.[0-9]+)?)';
const TOK = '\\$?([A-Za-z]{2,10})';

type Pattern = { re: RegExp; sender: number; recipient: number; amount: number; token: number };

// Each pattern captures sender, recipient, amount, token. Order matters: first match wins.
const CONFIRMATION_PATTERNS: Pattern[] = [
  // "@alice tipped @vault 0.25 USDC" / "@alice has sent @vault 0.25 USDC"
  {
    re: new RegExp(`${USER}\\s+(?:has\\s+|just\\s+)?(?:tipped|sent|gave)\\s+${USER}\\s+${AMT}\\s*${TOK}`, 'i'),
    sender: 1, recipient: 2, amount: 3, token: 4,
  },
  // "@alice tipped 0.25 USDC to @vault" / "@alice sent 0.25 USDC to @vault"
  {
    re: new RegExp(`${USER}\\s+(?:has\\s+|just\\s+)?(?:tipped|sent|gave)\\s+${AMT}\\s*${TOK}\\s+to\\s+${USER}`, 'i'),
    sender: 1, amount: 2, token: 3, recipient: 4,
  },
  // "@vault received 0.25 USDC from @alice"
  {
    re: new RegExp(`${USER}\\s+(?:has\\s+)?(?:received|got)\\s+${AMT}\\s*${TOK}\\s+from\\s+${USER}`, 'i'),
    recipient: 1, amount: 2, token: 3, sender: 4,
  },
  // "@alice → @vault: 0.25 USDC" / "@alice -> @vault 0.25 USDC"
  {
    re: new RegExp(`${USER}\\s*(?:→|->|=>|➡️?)\\s*${USER}\\s*[:\\-]?\\s*${AMT}\\s*${TOK}`, 'i'),
    sender: 1, recipient: 2, amount: 3, token: 4,
  },
];

function stripFormatting(text: string): string {
  // Underscores are legal inside usernames, so only strip ones used as italic markers at word edges.
  // (Telegram usernames cannot start or end with an underscore.)
  return text
    .replace(/[*`~|]/g, '')
    .replace(/(^|\s)_+/g, '$1')
    .replace(/_+(?=\s|$)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** One tag or several (the Open Tab tag plus aliases). */
export type Tags = string | readonly string[];

const DEFAULT_TAGS: readonly string[] = ['#opentab', '#biggame'];

/** Locker and faucet tags never override an Open Tab or DA&D tag. Faucet wins over locker when both are present. */
function personalTags(clean: string, opts: ParseOptions, tagged: boolean, dadTagged: boolean): { lockerTagged: boolean; faucetTagged: boolean } {
  const faucetTagged = !tagged && !dadTagged && !!opts.faucetTag && hasTag(clean, opts.faucetTag);
  const lockerTagged = !tagged && !dadTagged && !faucetTagged && !!opts.lockerTag && hasTag(clean, opts.lockerTag);
  return { lockerTagged, faucetTagged };
}

function tagList(tags: Tags): readonly string[] {
  return typeof tags === 'string' ? [tags] : tags;
}

function tagBody(tag: string): string {
  return (tag.startsWith('#') ? tag.slice(1) : tag).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function hasTag(text: string, tags: Tags): boolean {
  return tagList(tags).some((tag) => new RegExp(`(^|[^A-Za-z0-9_])#${tagBody(tag)}(?![A-Za-z0-9_])`, 'i').test(text));
}

/** Word after the big-game tag, with or without a second #. Null when the tip is not tagged. */
export function topicAfterTag(text: string, tags: Tags): string | null {
  for (const tag of tagList(tags)) {
    if (!hasTag(text, tag)) continue;
    const m = new RegExp(`#${tagBody(tag)}\\b\\s+#?([A-Za-z][A-Za-z-]{0,31})`, 'i').exec(text);
    if (m) return m[1].toLowerCase();
  }
  return null;
}

/**
 * Parse a tip confirmation posted by @cctip_bot. Returns null unless it is a single tip, in the
 * configured token, addressed to the configured vault username.
 */
export function parseTipConfirmation(text: string, opts: ParseOptions): ParsedTip | null {
  if (!text) return null;
  const vault = opts.vaultUsername.replace(/^@/, '').toLowerCase();
  const token = (opts.token ?? 'USDC').toUpperCase();
  const tag = opts.tag ?? DEFAULT_TAGS;
  const clean = stripFormatting(text);

  // Multi-recipient / rain / airdrop style messages are never credited automatically.
  if (/\b(each|rain|airdrop|split among|grab)\b/i.test(clean)) return null;

  for (const p of CONFIRMATION_PATTERNS) {
    const m = p.re.exec(clean);
    if (!m) continue;
    const sender = m[p.sender].toLowerCase();
    const recipient = m[p.recipient].toLowerCase();
    const tok = m[p.token].toUpperCase();
    const amountMicro = parseAmount(m[p.amount]);
    if (amountMicro === null || amountMicro <= 0) return null;
    if (tok !== token) return null;
    if (recipient !== vault) return null;
    if (sender === vault) return null; // vault paying out is not an entry
    const tagged = hasTag(clean, tag);
    const dadTagged = !tagged && !!opts.dadTag && hasTag(clean, opts.dadTag);
    const personal = personalTags(clean, opts, tagged, dadTagged);
    return { sender, recipient, amountMicro, token: tok, tagged, topic: tagged ? topicAfterTag(clean, tag) : null, dadTagged, ...personal };
  }
  return null;
}

/**
 * Parse a confirmation of the vault paying a player. Same shapes as an entry tip, opposite direction.
 * Entry tips and rains return null so they stay on the entry path.
 */
export function parseVaultPayout(text: string, opts: ParseOptions): ParsedTip | null {
  if (!text) return null;
  const vault = opts.vaultUsername.replace(/^@/, '').toLowerCase();
  const token = (opts.token ?? 'USDC').toUpperCase();
  const clean = stripFormatting(text);
  if (/\b(each|rain|airdrop|split among|grab)\b/i.test(clean)) return null;

  for (const p of CONFIRMATION_PATTERNS) {
    const m = p.re.exec(clean);
    if (!m) continue;
    const sender = m[p.sender].toLowerCase();
    const recipient = m[p.recipient].toLowerCase();
    const tok = m[p.token].toUpperCase();
    const amountMicro = parseAmount(m[p.amount]);
    if (amountMicro === null || amountMicro <= 0) return null;
    if (tok !== token) return null;
    if (sender !== vault || recipient === vault) return null;
    return { sender, recipient, amountMicro, token: tok, tagged: false, topic: null };
  }
  return null;
}

export interface ParsedTipCommand {
  recipient: string;
  amountMicro: number;
  token: string;
  tagged: boolean;
  topic: string | null;
  dadTagged: boolean;
  lockerTagged: boolean;
  faucetTagged: boolean;
}

/**
 * Parse a player's own command, e.g. "/tip 50 USDC @vault #biggame" or "/tip@cctip_bot @vault 50 USDC".
 * Used only to remember the #biggame intent so the matching confirmation is routed to the sponsor pool.
 */
export function parseTipCommand(text: string, opts: ParseOptions): ParsedTipCommand | null {
  if (!text) return null;
  const vault = opts.vaultUsername.replace(/^@/, '').toLowerCase();
  const token = (opts.token ?? 'USDC').toUpperCase();
  const tag = opts.tag ?? DEFAULT_TAGS;
  const clean = stripFormatting(text);
  const head = /^\/tip(?:@[A-Za-z0-9_]+)?\s+(.*)$/i.exec(clean);
  if (!head) return null;
  const rest = head[1];
  const a = new RegExp(`^${AMT}\\s*${TOK}\\s+${USER}`, 'i').exec(rest);
  const b = new RegExp(`^${USER}\\s+${AMT}\\s*${TOK}`, 'i').exec(rest);
  let amountStr: string, tok: string, recipient: string;
  if (a) [amountStr, tok, recipient] = [a[1], a[2], a[3]];
  else if (b) [recipient, amountStr, tok] = [b[1], b[2], b[3]];
  else return null;
  const amountMicro = parseAmount(amountStr);
  if (amountMicro === null || amountMicro <= 0) return null;
  if (tok.toUpperCase() !== token || recipient.toLowerCase() !== vault) return null;
  const tagged = hasTag(clean, tag);
  const dadTagged = !tagged && !!opts.dadTag && hasTag(clean, opts.dadTag);
  const personal = personalTags(clean, opts, tagged, dadTagged);
  return { recipient: recipient.toLowerCase(), amountMicro, token: tok.toUpperCase(), tagged, topic: tagged ? topicAfterTag(clean, tag) : null, dadTagged, ...personal };
}

/** Stable key used to make sure the same confirmation is never credited twice. */
/** True when this group message is from the wallet bot, or was sent via that bot. */
export function isGroupWalletMessage(fromUsername: string | undefined, viaBotUsername: string | undefined, walletUsername: string): boolean {
  const wallet = walletUsername.replace(/^@/, '').toLowerCase();
  if (!wallet) return false;
  return fromUsername?.replace(/^@/, '').toLowerCase() === wallet || viaBotUsername?.replace(/^@/, '').toLowerCase() === wallet;
}

export function tipDedupeKey(originDateUnix: number, text: string): string {
  // FNV-1a 32-bit over the normalized text; combined with Telegram's original send time.
  let h = 0x811c9dc5;
  const s = stripFormatting(text);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${originDateUnix}:${h.toString(16)}`;
}
