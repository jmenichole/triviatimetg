// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Pure parsers for Cwallet (@cctip_bot) tip confirmations.
//
// Real formats seen from Cwallet. Both are SENDER + a head word, then one TOKEN +AMOUNT RECIPIENT
// line per recipient:
//
//   @Serina99 tipped:            (group confirmation for `/tip 1 USDT @MiaEricson`, Dec 2026)
//   USDT +1 @MiaEricson
//
//   jmenichole tip details:      (earlier live message, Dec 2026; no @ handles)
//
//   USDC +10 Skaccii
//
// `/tip 1 USDT @a @b` tips each user, so Cwallet lists one line per recipient. We return every line;
// the vault helpers below pick the line that matters and ignore the rest.
// Names may be carried as message entities (mention / text_mention), so entities win when present,
// and the plain text is the fallback. The older guessed shapes ("@a tipped @b 1 USDC") stay as fallbacks.
//
// Notes: Cwallet's /tip takes an optional #NOTE after the recipients ("/tip 10 USDC @vault #tiltgamesprizepot").
// The confirmation may or may not echo it, on the tip line or on a line of its own, so notes are read
// tolerantly (every #tag, plus a "Note: x" line) and returned as `notes`. Callers never require one.
//
// Bots cannot see other bots' messages, so players FORWARD the confirmation to the bot. Only a
// forward whose origin is the wallet bot (or a message sent via it) is trusted: see isTrustedWalletMessage.

import { parseAmount } from './money.js';

const USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;

/** A party in a tip: whatever we could learn. Any field may be null. */
function party(name, entity) {
  const raw = (name ?? '').trim().replace(/^@/, '');
  const p = { name: raw || null, username: null, id: null };
  if (entity?.type === 'text_mention' && entity.user) {
    p.id = entity.user.id ?? null;
    p.username = entity.user.username ? entity.user.username.toLowerCase() : null;
    if (!p.name) p.name = entity.user.first_name ?? null;
  } else if (entity?.type === 'mention') {
    p.username = raw.toLowerCase();
  } else if (/^\s*@[A-Za-z0-9_]{1,32}\s*$/.test(name ?? '')) {
    // Written as an @handle in the text: that is a username, however short.
    p.username = raw.toLowerCase();
  } else if (USERNAME_RE.test(raw)) {
    // Plain text that looks like a username: keep it as a candidate. Display names can look like this too.
    p.username = raw.toLowerCase();
  }
  return p;
}

/** The entity that covers [start, end) of the text, if any (entity offsets are UTF-16, like JS strings). */
function entityIn(entities, start, end) {
  if (!Array.isArray(entities)) return null;
  for (const e of entities) {
    if (e.type !== 'mention' && e.type !== 'text_mention') continue;
    const es = e.offset;
    const ee = e.offset + e.length;
    if (es < end && ee > start) return e;
  }
  return null;
}

function stripFormatting(text) {
  return String(text)
    .replace(/[*`~|]/g, '')
    .replace(/(^|\s)_+/g, '$1')
    .replace(/_+(?=\s|$)/g, '');
}

const DETAILS_HEAD = /^\s*(.+?)\s+(?:tip\s+details|tipped)\s*:?\s*$/i;
const DETAILS_LINE = /^\s*\$?([A-Za-z]{2,10})\s*\+\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s+(.+?)\s*$/;
const HASHTAG = /(^|\s)#([A-Za-z0-9_]{1,64})/g;
const NOTE_LINE = /^\s*(?:notes?|memo|message)\s*:\s*#?([A-Za-z0-9_]{1,64})\s*$/i;

/** Drop " #tag" words from a line, so an echoed note never sticks to the recipient's name. */
function withoutTags(line) {
  return line.replace(HASHTAG, '$1').replace(/\s+$/, '');
}

/** Every note on the confirmation, lowercase, no '#': all #tags plus "Note: x" lines. */
export function parseNotes(text) {
  const out = new Set();
  for (const m of String(text ?? '').matchAll(HASHTAG)) out.add(m[2].toLowerCase());
  for (const line of String(text ?? '').split('\n')) {
    const m = NOTE_LINE.exec(line);
    if (m) out.add(m[1].toLowerCase());
  }
  return [...out];
}

/**
 * Parse Cwallet's confirmation ("X tipped:" or "X tip details:", then TOKEN +AMOUNT RECIPIENT lines).
 * Works on the raw text (entities need raw offsets).
 * Returns { format: 'details', sender, tips: [{ recipient, amountMicro, token }] } or null.
 * With exactly one line, recipient/amountMicro/token are also set at the top level.
 * Any line with a zero or unreadable amount makes the whole message unreadable.
 */
export function parseTipDetails(text, entities) {
  if (!text) return null;
  const lines = [];
  let pos = 0;
  for (const line of String(text).split('\n')) {
    lines.push({ line, start: pos });
    pos += line.length + 1;
  }
  const nonEmpty = lines.filter((l) => l.line.trim());
  if (nonEmpty.length < 2) return null;
  const head = DETAILS_HEAD.exec(nonEmpty[0].line);
  if (!head) return null;
  const tipLines = nonEmpty.slice(1).map((l) => ({ ...l, line: withoutTags(l.line) })).filter((l) => DETAILS_LINE.test(l.line));
  if (!tipLines.length) return null;

  const senderName = head[1];
  const senderStart = nonEmpty[0].start + nonEmpty[0].line.indexOf(senderName);
  const sender = party(stripFormatting(senderName), entityIn(entities, senderStart, senderStart + senderName.length));
  const tips = [];
  for (const body of tipLines) {
    const m = DETAILS_LINE.exec(body.line);
    const amountMicro = parseAmount(m[2]);
    if (amountMicro === null || amountMicro <= 0) return null;
    const recName = m[3];
    const recStart = body.start + body.line.lastIndexOf(recName);
    const recipient = party(stripFormatting(recName), entityIn(entities, recStart, recStart + recName.length));
    tips.push({ recipient, amountMicro, token: m[1].toUpperCase() });
  }
  return withSingle({ format: 'details', sender, tips });
}

/** Mirror a lone tip line onto the top level, for callers that only ever expect one. */
function withSingle(t) {
  if (t.tips.length === 1) Object.assign(t, t.tips[0]);
  return t;
}

// ---- legacy guessed shapes, kept as fallbacks ----
const USER = '@([A-Za-z0-9_]{3,32})';
const AMT = '([0-9][0-9,]*(?:\\.[0-9]+)?)';
const TOK = '\\$?([A-Za-z]{2,10})';
const LEGACY = [
  { re: new RegExp(`${USER}\\s+(?:has\\s+|just\\s+)?(?:tipped|sent|gave)\\s+${USER}\\s+${AMT}\\s*${TOK}`, 'i'), s: 1, r: 2, a: 3, t: 4 },
  { re: new RegExp(`${USER}\\s+(?:has\\s+|just\\s+)?(?:tipped|sent|gave)\\s+${AMT}\\s*${TOK}\\s+to\\s+${USER}`, 'i'), s: 1, a: 2, t: 3, r: 4 },
  { re: new RegExp(`${USER}\\s+(?:has\\s+)?(?:received|got)\\s+${AMT}\\s*${TOK}\\s+from\\s+${USER}`, 'i'), r: 1, a: 2, t: 3, s: 4 },
  { re: new RegExp(`${USER}\\s*(?:->|=>|\\u2192)\\s*${USER}\\s*[:\\-]?\\s*${AMT}\\s*${TOK}`, 'i'), s: 1, r: 2, a: 3, t: 4 },
];

export function parseLegacy(text) {
  if (!text) return null;
  const clean = stripFormatting(text).replace(/\s+/g, ' ').trim();
  if (/\b(each|rain|airdrop|split among|grab)\b/i.test(clean)) return null;
  for (const p of LEGACY) {
    const m = p.re.exec(clean);
    if (!m) continue;
    const amountMicro = parseAmount(m[p.a]);
    if (amountMicro === null || amountMicro <= 0) return null;
    const s = m[p.s].toLowerCase();
    const r = m[p.r].toLowerCase();
    return withSingle({
      format: 'legacy',
      sender: { name: s, username: s, id: null },
      tips: [{ recipient: { name: r, username: r, id: null }, amountMicro, token: m[p.t].toUpperCase() }],
    });
  }
  return null;
}

/** Any supported confirmation: the real Cwallet formats first, then the legacy shapes. */
export function parseAnyTip(text, entities) {
  if (!text) return null;
  if (/\b(rain|airdrop)\b/i.test(text)) return null;
  const t = parseTipDetails(text, entities) ?? parseLegacy(text);
  return t ? { ...t, notes: parseNotes(text) } : null;
}

function norm(s) {
  return String(s ?? '').trim().replace(/^@/, '').toLowerCase();
}

/** Does this party match one of the names/ids we know for an account? */
export function partyMatches(p, { username, names = [], id } = {}) {
  if (!p) return false;
  if (id && p.id && Number(p.id) === Number(id)) return true;
  const u = norm(username);
  const candidates = new Set([u, ...names.map(norm)].filter(Boolean));
  if (!candidates.size) return false;
  return candidates.has(norm(p.username)) || candidates.has(norm(p.name));
}

/**
 * A tip TO the vault (a prize pot tip or a sponsor funding). opts: { vaultUsername, vaultNames, vaultId, token }.
 * In a multi-recipient tip only the line to the vault counts; lines to anyone else are ignored.
 * Returns { format, sender, recipient, amountMicro, token, recipientCount, notes } or null when there is not
 * exactly one line in the right token to the vault (or the vault is the sender).
 */
export function parseVaultDeposit(text, entities, opts) {
  const t = parseAnyTip(text, entities);
  if (!t) return null;
  const vault = { username: opts.vaultUsername, names: opts.vaultNames ?? [], id: opts.vaultId };
  const token = String(opts.token ?? 'USDC').toUpperCase();
  if (partyMatches(t.sender, vault)) return null;
  const mine = t.tips.filter((x) => x.token === token && partyMatches(x.recipient, vault));
  if (mine.length !== 1) return null;
  return { format: t.format, sender: t.sender, ...mine[0], recipientCount: t.tips.length, notes: t.notes ?? [] };
}

/**
 * A tip FROM the vault to players (prizes or refunds being paid). Same shapes, other direction.
 * Returns { format, sender, tips: [...], and the single-line fields when there is one } or null.
 * Lines in another token, or back to the vault, are dropped.
 */
export function parseVaultPayout(text, entities, opts) {
  const t = parseAnyTip(text, entities);
  if (!t) return null;
  const vault = { username: opts.vaultUsername, names: opts.vaultNames ?? [], id: opts.vaultId };
  const token = String(opts.token ?? 'USDC').toUpperCase();
  if (!partyMatches(t.sender, vault)) return null;
  const tips = t.tips.filter((x) => x.token === token && !partyMatches(x.recipient, vault));
  if (!tips.length) return null;
  return withSingle({ format: t.format, sender: t.sender, tips });
}

/**
 * Is this message really from the wallet bot? Trusted when:
 *  - it was sent by the wallet bot or via it (inline), or
 *  - it is a forward whose origin user is the wallet bot (Telegram sets forward_origin; users cannot fake it).
 * Hidden-user forwards are NOT trusted: anyone can name an account "Cwallet".
 * Returns { trusted, originDate, forwarded }.
 */
export function isTrustedWalletMessage(msg, walletBot) {
  const w = norm(walletBot);
  if (!msg || !w) return { trusted: false };
  const o = msg.forward_origin;
  if (o) {
    if (o.type === 'user' && o.sender_user?.is_bot && norm(o.sender_user.username) === w) return { trusted: true, originDate: o.date, forwarded: true };
    return { trusted: false };
  }
  if (norm(msg.from?.username) === w || norm(msg.via_bot?.username) === w) return { trusted: true, originDate: msg.date, forwarded: false };
  return { trusted: false };
}

/** Did the person who forwarded this actually send the tip? */
export function forwarderIsSender(from, tip) {
  if (!from || !tip) return false;
  return partyMatches(tip.sender, {
    id: from.id,
    username: from.username,
    names: [from.first_name, [from.first_name, from.last_name].filter(Boolean).join(' ')].filter(Boolean),
  });
}

/** Stable dedupe key: the confirmation's original send time + an FNV-1a hash of its normalized text. */
export function tipDedupeKey(originDateUnix, text) {
  let h = 0x811c9dc5;
  const s = stripFormatting(text).replace(/\s+/g, ' ').trim();
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${originDateUnix}:${h.toString(16)}`;
}
