// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Confused player helper. A group message (not a command) that reads like a player lost on how the
// bot works gets one short threaded answer. No paid API: plain-code NLP.
//   1. normalize: lowercase, slang, repeated letters, @mentions, light stemming, typo fixes
//   2. score every intent from weighted regex features; an intent needs one anchor to score at all
//   3. fire only at or above a confidence threshold, on question-ish messages or ones that name the
//      bot or the game, outside a running game, with per-user-per-intent and group cooldowns.
// The classifier (normalize, classify) is pure. maybeHelp() is the I/O wrapper the message handler calls.

import * as E from './engine.js';
import * as T from './texts.js';

/** At or above: answer. */
export const HIGH = 1.0;
/** At or above (and question-ish): answer plus a "Not it? /rules" line. Below: say nothing. */
export const MEDIUM = 0.7;
/** One answer per intent per user in this window. */
export const USER_COOLDOWN_S = 10 * 60;
/** At most one helper answer in the group in this window. */
export const GROUP_COOLDOWN_S = 60;
/** Longer than this is a story, not a question. */
const MAX_LEN = 220;

// ---------------------------------------------------------------- normalize

const SLANG = {
  u: 'you', ya: 'you', yu: 'you', ur: 'your', youre: 'you are', r: 'are', y: 'why', n: 'and',
  wen: 'when', wn: 'when', whn: 'when', wher: 'where', wheres: 'where is', whens: 'when is', whers: 'where is', whats: 'what is', wats: 'what is', wat: 'what', wut: 'what', hw: 'how', howd: 'how do', hows: 'how is',
  im: 'i am', ive: 'i have', id: 'i would', cant: 'can not', dont: 'do not', doesnt: 'does not', didnt: 'did not', isnt: 'is not', wont: 'will not', aint: 'is not', havent: 'have not', hasnt: 'has not', wasnt: 'was not',
  tf: '', wtf: 'what', ffs: '', pls: 'please', plz: 'please', plss: 'please', bruh: '', bro: '', fr: '', ngl: '', lol: '', lmao: '', lmfao: '', yo: '', ok: '', okay: '', pleas: 'please',
  idk: 'i do not know', rn: 'now', tho: 'though', thru: 'through', ppl: 'people', sum1: 'someone', any1: 'anyone', some1: 'someone',
  wanna: 'want to', gonna: 'going to', gotta: 'got to', lemme: 'let me', gimme: 'give me', dis: 'this', da: 'the', dat: 'that', ma: 'my', mah: 'my', mi: 'my', b4: 'before', '2day': 'today', '2nite': 'tonight', tn: 'tonight', tonite: 'tonight',
  payed: 'paid', sended: 'sent', signup: 'sign up', howto: 'how to', qs: 'questions', q: 'question', secs: 'seconds', sec: 'seconds', mins: 'minutes', min: 'minutes',
  cc: 'cwallet', cctip: 'cwallet', cctipbot: 'cwallet', cctip_bot: 'cwallet', cwalet: 'cwallet', cwallett: 'cwallet', usdt: 'usdc',
};

/** Words the typo fixer may snap to. Short words are left alone: too easy to mangle. */
const VOCAB = [
  'join', 'play', 'playing', 'enter', 'entry', 'entries', 'participate', 'lobby', 'game', 'games', 'round', 'rounds', 'trivia',
  'tipped', 'tip', 'tips', 'sent', 'paid', 'credit', 'credited', 'balance', 'showing', 'counted', 'missing', 'forward', 'forwarded', 'receipt',
  'when', 'start', 'starts', 'starting', 'next', 'tonight',
  'sponsor', 'sponsoring', 'host', 'hosting', 'prize', 'fund',
  'payout', 'payouts', 'winnings', 'winner', 'winners', 'withdraw', 'cash',
  'free', 'cost', 'costs', 'price', 'charge',
  'questions', 'question', 'timer', 'seconds', 'minutes', 'answer',
  'cwallet', 'wallet', 'usdc', 'deposit', 'crypto',
  'where', 'what', 'how', 'does', 'work', 'works', 'please', 'help', 'confused', 'explain', 'anyone', 'someone', 'bot', 'still', 'nothing',
];
const VOCAB_SET = new Set(VOCAB);
/** Real words one edit away from a vocab word. Never "fix" these. */
const KEEP = new Set(['time', 'times', 'there', 'then', 'them', 'thing', 'things', 'anything', 'nothing', 'here', 'were', 'went', 'want', 'wants', 'till', 'tell', 'pain', 'plan', 'says', 'said', 'stay', 'star', 'stat', 'stats', 'cast', 'case', 'cost', 'host', 'post', 'most', 'lost', 'joke', 'jokes', 'sure', 'hard', 'free', 'tired', 'wallets', 'winner', 'enter', 'outer', 'other', 'water', 'later', 'never', 'ever']);

/** Damerau-Levenshtein (optimal string alignment), capped: returns max+1 once it is out of reach. */
export function editDistance(a, b, max = 2) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      rowMin = Math.min(rowMin, d[i][j]);
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length][b.length];
}

function fixTypo(tok) {
  if (VOCAB_SET.has(tok) || KEEP.has(tok) || tok.length < 4 || /\d/.test(tok)) return tok;
  for (const suf of ['s', 'es', 'ed', 'ing']) {
    if (tok.endsWith(suf) && VOCAB_SET.has(tok.slice(0, -suf.length))) return tok.slice(0, -suf.length);
  }
  const max = tok.length >= 7 ? 2 : 1;
  let best = null;
  let bestD = max + 1;
  let ties = 0;
  for (const w of VOCAB) {
    // Typos keep their first letter far more often than not; requiring it kills most false fixes.
    if (w.length < 4 || w[0] !== tok[0]) continue;
    const dist = editDistance(tok, w, max);
    if (dist < bestD) { best = w; bestD = dist; ties = 0; } else if (dist === bestD) ties++;
  }
  return best && bestD <= max && ties === 0 ? best : tok;
}

/**
 * Text -> { text, tokens, question, mentionsBot, mentionsOther }. `text` is the normalized string the
 * intent features run on: single spaces, lowercase ascii words, "@bot" for the bot, "@user" for others.
 */
export function normalize(raw, botUsername = '') {
  let s = String(raw ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  s = s.replace(/https?:\/\/\S+/g, ' ').replace(/[\u2018\u2019\u02bc`]/g, "'");
  const bot = String(botUsername ?? '').toLowerCase().replace(/^@/, '');
  let mentionsBot = false;
  let mentionsOther = false;
  s = s.replace(/@([a-z0-9_]{3,})/g, (_, name) => {
    if (bot && name === bot) { mentionsBot = true; return ' @bot '; }
    if (name === 'cctip_bot') return ' cwallet ';
    mentionsOther = true;
    return ' @user ';
  });
  const question = /\?/.test(s);
  s = s.replace(/'/g, '').replace(/(.)\1{2,}/g, '$1$1');
  const raws = s.split(/[^a-z0-9@$.]+/).map((t) => t.replace(/^\.+|\.+$/g, '')).filter(Boolean);
  const tokens = [];
  for (let i = 0; i < raws.length; i++) {
    const t = raws[i];
    if (t.startsWith('@')) { tokens.push(t); continue; }
    // Players call it many things; the bot only ever says "entry". "buy" + "in" (split or joined) is one.
    if (t === 'buy' && /^ins?$/.test(raws[i + 1] ?? '')) { tokens.push('entry'); i++; continue; }
    if (/^buy(ins?)$/.test(t)) { tokens.push('entry'); continue; }
    const has = (k) => Object.prototype.hasOwnProperty.call(SLANG, k);
    const squeezed = t.replace(/(.)\1+/g, '$1'); // "wenn" -> "wen"
    const mapped = has(t) ? SLANG[t] : has(squeezed) ? SLANG[squeezed] : fixTypo(t);
    if (mapped) tokens.push(...mapped.split(' '));
  }
  return { text: tokens.join(' '), tokens, question, mentionsBot, mentionsOther };
}

// ---------------------------------------------------------------- intents

const W = (re, w) => ({ re, w });

/**
 * Each intent: `anchors` (one must match or the score is 0) and weighted `features` (each counts once).
 * Order is the tie-break: earlier wins a tie.
 */
export const INTENTS = [
  {
    id: 'entry_missing',
    anchors: [/\b(tipped|sent|paid|tip|tips|forwarded)\b/, /\b(entry|entries|credit|balance)\b.*\b(not|missing|gone|zero|0)\b/],
    features: [
      W(/\b(i|i have|i just|just|already|i already)\b( \w+){0,2} (tipped|sent|paid|forwarded)\b/, 0.5),
      W(/\b(tipped|sent|paid)\b/, 0.3),
      W(/\b(where|where is|not|no|did not|never|missing|still|nothing|zero)\b( \w+){0,4} (entry|entries|credit|credited|balance|show|showing|count|counted|registered|went through|go through|through)\b/, 0.6),
      W(/\b(entry|entries|credit|balance|tip)\b( \w+){0,3} (missing|gone|not|did not|zero|0|nothing)\b/, 0.5),
      W(/\b(says|shows|showing|balance is|still)( \w+){0,2} (0|zero|nothing|no|0.00)\b/, 0.6),
      W(/\b(vault|cwallet|usdc|0\.25)\b/, 0.2),
    ],
  },
  {
    id: 'free',
    anchors: [/\bfree\b/, /\b(have|need|got) to pay\b/, /\b(cost|costs|charge) (anything|money|me)\b/, /\bdoes (it|this|that) cost\b/],
    features: [
      W(/\b(is|does|are) (it|this|that|the game|trivia|the games|games|playing)( \w+){0,1} free\b/, 0.8),
      W(/\bfree to play\b/, 0.6),
      W(/\b(do|does|will) (i|we|you|it)( \w+){0,2} (have|need|got) to pay\b/, 1.0),
      W(/\b(cost|costs|charge) (anything|money|me)\b|\bdoes (it|this|that) cost\b/, 0.9),
      W(/\bfree\b/, 0.2),
    ],
  },
  {
    id: 'payouts',
    anchors: [/\b(payout|payouts|winnings|withdraw|cash out)\b/, /\bget(ting)? (my )?(paid|money|prize|winnings)\b/, /\b(winner|winners|won|win)\b/, /\bpaid out\b/],
    features: [
      W(/\b(when|how)( \w+){0,4} (get|getting|be|am|are|do)( \w+){0,2} (paid|paid out)\b/, 1.0),
      W(/\b(payout|payouts|winnings)\b/, 0.6),
      W(/\bwhere( is)?( \w+){0,2} (my )?(winnings|prize|money|payout)\b/, 0.6),
      W(/\b(i won|we won|winners?|won)\b/, 0.3),
      W(/\b(how|when) (do|does|are)( \w+){0,2} (payout|payouts|winners?|prizes?)\b/, 0.5),
      W(/\b(withdraw|cash out)\b/, 0.8),
    ],
  },
  {
    id: 'sponsor',
    anchors: [/\b(sponsor|sponsoring|host|hosting)\b/, /\bput up( \w+){0,2} (prize|money|pot|usdc)\b/, /\bfund (a|my|the) (game|round)\b/],
    features: [
      W(/\b(sponsor|sponsoring)\b/, 0.7),
      W(/\b(how|can|want to|wanna|could|where)\b( \w+){0,4} (sponsor|host|put up|fund)\b/, 0.5),
      W(/\b(host|hosting)( \w+){0,2} (game|round|trivia)\b/, 0.6),
      W(/\bput up( \w+){0,2} (prize|money|pot|usdc)\b/, 0.8),
      W(/\bfund (a|my|the) (game|round)\b/, 0.7),
    ],
  },
  {
    id: 'timer',
    anchors: [/\bhow many questions?\b/, /\b(timer|seconds)\b/, /\bhow (long|much time)\b( \w+){0,4} (question|answer|per|each|get|to)\b/],
    features: [
      W(/\bhow many questions?\b/, 1.0),
      W(/\bhow (long|much time)\b( \w+){0,5} (question|answer|per|each)\b/, 1.0),
      W(/\bhow (long|much time) (do|does) (we|i|you) (get|have)\b/, 0.8),
      W(/\b(timer|seconds)\b/, 0.4),
      W(/\b(is there|what is)( a| the)? timer\b/, 0.6),
      W(/\b(question|questions|round|game)\b/, 0.2),
    ],
  },
  {
    id: 'round_start',
    anchors: [/\b(when|what time|how long|next)\b( \w+){0,5} (round|game|games|trivia|start|starts|starting|playing|lobby|play)\b/, /\bwhen\b$/, /\bpot\b/],
    features: [
      W(/\bwhen\b( \w+){0,5} (round|game|trivia|lobby|start|starts|starting|playing|play)\b/, 0.9),
      W(/\bwhat time\b( \w+){0,4} (round|game|trivia|start)\b/, 0.9),
      W(/\bhow long\b( \w+){0,3} (until|till|before)\b( \w+){0,3} (round|game|start)\b/, 0.9),
      W(/\bnext (round|game)\b/, 0.4),
      W(/\bhow (does|do)( the)? pot work\b|\bwhat is the pot\b|\bhow big is the pot\b|\bwhere is the pot\b/, 0.9),
      W(/\b(start|starts|starting|kick off)\b/, 0.2),
      W(/\b(pot|tonight|today|now)\b/, 0.1),
    ],
  },
  {
    id: 'cwallet',
    anchors: [/\b(cwallet|usdc|wallet|crypto)\b/],
    features: [
      W(/\b(what|who) (is|are)( the| this)? (cwallet|wallet)\b/, 1.0),
      W(/\b(where|how)\b( \w+){0,5} (get|buy|deposit|add|load|fund)\b( \w+){0,3} (usdc|crypto|cwallet|wallet)\b/, 1.0),
      W(/\b(set up|setup|make|create|open)( \w+){0,2} (cwallet|wallet)\b/, 0.8),
      W(/\bcwallet\b/, 0.4),
      W(/\b(usdc|wallet|crypto)\b/, 0.2),
    ],
  },
  {
    id: 'pay_entry',
    anchors: [/\b(pay|entry|entries|buy|price|cost)\b/, /\btip command\b/, /\bhow (do|can) (i|we|you)( \w+){0,2} tip\b/, /\bhow much\b( \w+){0,3} (it|entry|round|play|to play|is it)\b/],
    features: [
      W(/\bhow (do|can|would) (i|we|you)( \w+){0,2} (pay|buy an? entry|get an? entry|get entry|entry|tip)\b/, 1.0),
      W(/\bhow much\b( \w+){0,3} (entry|is it|to play|to enter|round|per entry|does it cost)\b/, 1.0),
      W(/\b(pay|paying) for( \w+){0,2} (entry|round|game)\b/, 0.8),
      W(/\b(what|whats|which)\b( \w+){0,3} (tip command|command)\b|\btip command\b/, 0.9),
      W(/\b(entry|price|cost)\b/, 0.4),
      W(/\bpaid round\b/, 0.3),
    ],
  },
  {
    id: 'join',
    anchors: [/\b(join|play|enter|participate|sign up|get in|in on|how( does)? (this|it|the bot|the game)( \w+){0,1} works?)\b/],
    features: [
      W(/\b(how|where|can|could|may|wanna|want to)\b( \w+){0,4} (join|play|enter|participate|sign up|get in|in on)\b/, 1.0),
      W(/\bhow (does|do)( \w+){0,2} (this|it|the bot|the game|trivia|bot)( \w+){0,1} work\b/, 1.0),
      W(/\b(join|play|enter|get in)\b/, 0.3),
      W(/\b(lobby|game|round|trivia|bot|@bot)\b/, 0.2),
      W(/\bhow much\b/, -1.0),
      // "can you play music": asking a person to do something, not asking how to join.
      W(/\b(can|could|will|would|do) you (play|join|enter)\b(?! (this|it|the game|trivia|a round|the round))/, -1.0),
    ],
  },
];

/** "Is this a question at all?" Question mark, a question opener, or a plea for help. */
export function isQuestionish(n) {
  if (n.question) return true;
  if (/^(how|what|when|where|why|who|which|can|could|do|does|did|is|are|am|any|anyone|someone|so|wait|um|uh|yo|i am confused|please)\b/.test(n.text)) return true;
  return /\b(help|confused|lost|explain|i do not know|how do|how does|how to|where is|where do|what is|what do|when is|when does|when do|anyone know)\b/.test(n.text);
}

const GAME_WORDS = /\b(@bot|bot|game|games|trivia|round|rounds|pot|entry|entries|lobby|sponsor|payout|payouts|prize|winnings|vault|cwallet|usdc|tilt|tip|tips|tipped)\b/;
export function mentionsGame(n) {
  return n.mentionsBot || GAME_WORDS.test(n.text);
}

/**
 * Best intent for a message, or null. Returns { intent, score, confidence: 'high'|'medium', n }.
 * Pure: no I/O, no addressing or cooldown checks (maybeHelp does those).
 */
export function classify(raw, botUsername = '') {
  const text = String(raw ?? '');
  if (!text.trim() || text.length > MAX_LEN) return null;
  const n = normalize(text, botUsername);
  // One word only counts as a question when it has a question mark ("sponsor?").
  const single = n.tokens.length < 2;
  if (single && !n.mentionsBot && !n.question) return null;
  const qish = isQuestionish(n);
  const game = mentionsGame(n);
  if (!qish && !game) return null;
  let best = null;
  for (const intent of INTENTS) {
    if (!intent.anchors.some((re) => re.test(n.text))) continue;
    let score = 0;
    for (const f of intent.features) if (f.re.test(n.text)) score += f.w;
    if (score <= 0.2) continue;
    if (qish) score += 0.2;
    if (n.mentionsBot) score += 0.2;
    if (single && n.question) score += 0.3;
    if (!best || score > best.score + 1e-9) best = { intent: intent.id, score: Math.round(score * 100) / 100 };
  }
  if (!best) return null;
  if (best.score >= HIGH) return { ...best, confidence: 'high', n };
  // Medium answers only for real questions, never on a stray keyword.
  if (best.score >= MEDIUM && qish) return { ...best, confidence: 'medium', n };
  return null;
}

// ---------------------------------------------------------------- the handler side

function isGroup(chat) {
  return chat?.type === 'group' || chat?.type === 'supergroup';
}

/** Facts the round_start answer needs: the pot and whether something is on right now. */
async function roundContext(deps) {
  const st = await E.paidRoundStatus(deps);
  const lobby = (await deps.store.findGames({ status: ['lobby'] })).length > 0;
  return { potMicro: st.pot.prizeMicro, entries: st.eligible.length, ready: st.ready, lobby };
}

/**
 * Group message handler hook. Sends one threaded answer and returns the intent id, or returns null
 * (and sends nothing) for anything that should be ignored.
 */
export async function maybeHelp(deps, msg) {
  if (!msg?.from || msg.from.is_bot || !isGroup(msg.chat)) return null;
  if (msg.forward_origin || msg.via_bot) return null;
  const text = msg.text ?? msg.caption ?? '';
  if (!text || text.startsWith('/')) return null;
  const bot = await deps.botUsername().catch(() => '');
  const hit = classify(text, bot);
  if (!hit) return null;

  // Addressing: talking to someone else is not talking to me.
  const replyTo = msg.reply_to_message?.from;
  const repliedToBot = !!replyTo?.is_bot && !!bot && String(replyTo.username ?? '').toLowerCase() === String(bot).toLowerCase();
  const addressed = hit.n.mentionsBot || repliedToBot;
  if (!addressed && (hit.n.mentionsOther || (replyTo && !replyTo.is_bot && Number(replyTo.id) !== Number(msg.from.id)))) return null;

  const s = await E.settings(deps);
  if (s.helperOn === false) return null;
  const group = await deps.store.getGroup();
  if (!group || Number(group) !== Number(msg.chat.id)) return null;
  // Never talk over a game: answers and reveals land in the same chat.
  if ((await deps.store.findGames({ status: ['running', 'starting'] })).length) return null;
  if (!addressed && (await E.isAdmin(deps, msg.from.id))) return null;

  const userKey = `helper:u:${msg.from.id}:${hit.intent}`;
  const groupKey = `helper:g:${msg.chat.id}`;
  if ((await deps.store.cooldownActive(userKey)) || (await deps.store.cooldownActive(groupKey))) return null;
  if (!(await deps.store.claimCooldown(groupKey, GROUP_COOLDOWN_S))) return null;
  await deps.store.claimCooldown(userKey, USER_COOLDOWN_S);

  const ctx = hit.intent === 'round_start' ? await roundContext(deps) : {};
  let body = T.helperText(hit.intent, s, ctx);
  if (hit.confidence === 'medium') body += '\nNot it? /rules';
  const extra = {};
  if (hit.intent === 'entry_missing' || hit.intent === 'pay_entry') {
    const dm = await E.botLink(deps, hit.intent === 'pay_entry' ? 'entry' : '');
    if (dm) extra.reply_markup = { inline_keyboard: [[{ text: 'Open DM', url: dm }]] };
  }
  try {
    await deps.api.sendMessage({
      chat_id: msg.chat.id,
      text: body,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
      ...extra,
    });
  } catch (e) {
    console.warn('helper reply failed', e?.description ?? e?.message);
  }
  return hit.intent;
}
