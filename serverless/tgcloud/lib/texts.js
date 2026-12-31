// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// All user-facing copy. HTML parse mode; everything dynamic goes through esc().
// Rules: no emoji anywhere. Short lines. Players get an "entry", never anything else.
// Legal and money lines stay plain.

import { BRAND_NAME } from './brand.js';
import { QUESTION_MAX, QUESTION_MIN } from './config.js';
import { bpsToPercent, formatAmount } from './money.js';

export const FREE_TO_PLAY = 'Free to play. No purchase necessary.';
export const ADULTS_ONLY = '18+ only. Void where prohibited. Skill contest: score and speed decide it, never chance.';

export function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
export function at(username) {
  return username ? `@${esc(username)}` : 'someone';
}
export function money(micro, token = 'USDC') {
  return `${formatAmount(micro)} ${esc(token)}`;
}
/** Ready-to-copy line the admin sends from the vault account. */
export function tipLine(username, micro, token = 'USDC') {
  return `/tip ${formatAmount(micro)} ${token} @${username}`;
}
/**
 * The exact Cwallet command a player or sponsor pastes in the game group: `/tip AMOUNT TOKEN @vault`.
 * Format per Cwallet's docs and bot menu: /tip TokenAmount TokenName @username. No memo or tag: the
 * bot matches a tip by who forwards the confirmation (and their open sponsor game, if any), not by text.
 * Returns null while no vault is set, so nobody gets told to tip a placeholder.
 */
export function tipCommand(micro, s) {
  const vault = String(s.vaultUsername ?? '').trim().replace(/^@/, '');
  if (!vault) return null;
  return `/tip ${formatAmount(micro)} ${s.token} @${vault}`;
}

/** The command as a Telegram code span: one tap copies it. Falls back to a plain line with no vault. */
export function copyBlock(micro, s) {
  const cmd = tipCommand(micro, s);
  return cmd ? `<code>${esc(cmd)}</code>` : 'No vault set yet, so hold that thought. An admin needs to /set vault first.';
}

/** Entry copy for the Mini App "How it works" card. Null when there is nothing to copy yet. */
export function entryCopy(s) {
  const command = tipCommand(s.entryPriceMicro, s);
  return command ? { price: money(s.entryPriceMicro, s.token), command } : null;
}

function more(lines) {
  return `<blockquote expandable>${lines.join('\n')}</blockquote>`;
}

export const WIN_MODE_LABEL = { top: 'Top score', last: 'Last one right' };
export const TIE_RULE_LABEL = { split: 'Split it', fastest: 'Fastest takes all' };

export function sponsorCredit(g) {
  return g.sponsorUsername ? `Sponsored by ${at(g.sponsorUsername)}. Say thanks.` : `Sponsored by ${esc(g.sponsorName || 'a legend')}. Say thanks.`;
}

export function winModeLine(g) {
  if (g.winMode === 'last') return `Last one right. Miss once, you're out. If everyone left misses: ${TIE_RULE_LABEL[g.tieRule].toLowerCase()}.`;
  return 'Top score. Everyone tied for the top splits it.';
}

export function secs(s) {
  return Math.round(s.questionMs / 1000);
}

/** /start in DM with no payload. */
export function welcomeText(s) {
  return [
    `<b>${BRAND_NAME}</b>`,
    'Trivia for the chronically online. Most right wins. Fastest breaks ties.',
    `Sponsor a free game from ${money(s.sponsorMinMicro, s.token)}: /sponsor`,
    `Paid round entry is ${money(s.entryPriceMicro, s.token)}: /entry`,
    FREE_TO_PLAY,
    ADULTS_ONLY,
  ].join('\n');
}

/** The pinned how-to-play post in the game group. Short on purpose. */
export function welcomePostText(s) {
  return [
    `<b>${BRAND_NAME}</b>: trivia for people who should be doing something else.`,
    '',
    '<b>How to play</b>',
    `Lobby drops, tap Join. ${secs(s)}s per question. First tap counts.`,
    'Most right wins. Fastest breaks ties. Winners get paid in USDC.',
    `Paid round entry, tap to copy and paste here: ${copyBlock(s.entryPriceMicro, s)}`,
    `Got ${money(s.sponsorMinMicro, s.token)}+? Tap Sponsor and be a legend.`,
    '',
    `<b>${FREE_TO_PLAY}</b>`,
    ADULTS_ONLY,
  ].join('\n');
}

/** /adminhelp. */
export function adminHelpText() {
  return [
    '<b>Admin cheat sheet</b>',
    '/settings: button menu for the common stuff',
    '/set KEY VALUE: everything else (/set with no key lists keys)',
    '/welcome: post and pin the how-to-play post',
    '/testround: free test game, no prize',
    '/startround: start a paid round',
    '/cancelgame ID: cancel a game, refunds get queued',
    '/fund ID: mark a sponsor game paid (check the vault first)',
    '/credit @user AMOUNT: add entry credit by hand',
    '/pending: unpaid payout lines',
    '/markpaid ID or /markpaid gGAME: mark payouts sent',
    '/setup: make this the game group',
    '/chatid: this chat\'s id',
  ].join('\n');
}

/** /rules: the scannable version. The long one lives behind a button and /rules full. */
export function rulesText(s) {
  return [
    `<b>${BRAND_NAME}: Trivia</b>`,
    `Most right wins. Fastest breaks ties. ${secs(s)}s per question.`,
    `<b>${ADULTS_ONLY}</b>`,
    '',
    '<b>Sponsored games</b>',
    `<b>${FREE_TO_PLAY}</b>`,
    `Someone puts up ${money(s.sponsorMinMicro, s.token)}+. You play for it.`,
    `Under ${s.minPlayers} players and the sponsor gets it all back.`,
    'Be that someone: /sponsor. It hands you your exact /tip line.',
    '',
    '<b>Paid rounds</b>',
    `Entry: ${money(s.entryPriceMicro, s.token)}. Paste this in the group:`,
    `${copyBlock(s.entryPriceMicro, s)} (tap it to copy)`,
    "Then forward Cwallet's reply to me. That's your receipt.",
    '',
    'An admin pays winners from the vault. Fine print: /rules full',
  ].join('\n');
}

/** /rules full: everything. */
export function rulesFullText(s) {
  return [
    `<b>${BRAND_NAME}: Trivia</b>`,
    'Most right answers wins. Fastest time breaks ties.',
    `<b>${ADULTS_ONLY}</b>`,
    '',
    '<b>Sponsored games (free)</b>',
    `<b>${FREE_TO_PLAY}</b>`,
    `Someone puts up ${money(s.sponsorMinMicro, s.token)}+. You play for it. /sponsor to be that someone.`,
    more([
      'Sponsor picks: win mode, max players, 5-20 questions, topic.',
      'Top score: everyone tied for the top score splits.',
      "Last one right: miss once and you're out. If everyone left misses the same one, the sponsor's tie rule decides: split, or fastest takes all.",
      `At least ${s.minPlayers} players or it's off and the sponsor gets a full refund.`,
      `Min ${money(s.winnerFloorMicro, s.token)} per winner. If a split would go under that, the fastest tied players take it.`,
      `House cut is ${bpsToPercent(s.cutBps)}%, and on sponsored games the sponsor decides if it applies.`,
      'One seat per Telegram account. Brand new accounts sit this one out.',
      'Sponsor money only funds the prize. It buys no seat, no answers, no edge.',
    ]),
    '',
    '<b>Paid rounds</b>',
    `Entry: ${money(s.entryPriceMicro, s.token)}. Paste this in the group:`,
    `${copyBlock(s.entryPriceMicro, s)} (tap it to copy)`,
    more([
      'Then forward the Cwallet confirmation to me. Bots cannot see other bots, so the forward is your receipt.',
      `Starts at a ${money(s.minPotMicro, s.token)} pot. Pot = entries minus ${bpsToPercent(s.cutBps)}% house cut.`,
      'One entry per round per account. Extra credit carries over. /balance shows yours.',
      'Nobody gets one right, or it gets cancelled: entries are refunded.',
    ]),
    '',
    '<b>How it plays</b>',
    `${Math.round(s.questionMs / 1000)}s per question. First tap counts. No take-backs.`,
    'Winners are paid from the vault by an admin. The bot never touches money. Telegram username required.',
  ].join('\n');
}

export function sponsorAmountText(s) {
  return [
    '<b>Sponsor a game</b>',
    'Step 1 of 3: how much are you putting up?',
    `Tap one, or type <code>/sponsor 37</code> (min ${money(s.sponsorMinMicro, s.token)}).`,
    'Nothing gets charged until you send the tip yourself.',
  ].join('\n');
}

export function sponsorSetupText(setup, pv, s, topicLabel) {
  const lines = [
    `<b>Sponsor a game: ${money(setup.amountMicro, s.token)}</b>`,
    'Step 1 of 3: pick your settings. Tap to change.',
    '',
    `Mode: <b>${WIN_MODE_LABEL[setup.winMode]}</b>`,
  ];
  if (setup.winMode === 'last') lines.push(`If everyone left misses: <b>${TIE_RULE_LABEL[setup.tieRule]}</b>`);
  lines.push(
    `Max players: <b>${setup.maxPlayers}</b>`,
    `Questions: <b>${pv.questions}</b>${pv.questions < setup.questionCount ? ` (topic only has ${pv.questions})` : ''}`,
    `Topic: <b>${esc(topicLabel)}</b>`,
    `House cut ${bpsToPercent(s.cutBps)}%: <b>${setup.applyCut ? 'on' : 'off'}</b>`,
    '',
    `<b>Prize after cut: ${money(pv.prizeMicro, s.token)}</b>${pv.cutMicro ? ` (cut ${money(pv.cutMicro, s.token)})` : ''}`,
    'Looks right? Tap Fund it. Nothing moves until you tip.',
  );
  return lines.join('\n');
}

export function fundText(g, s) {
  return [
    `<b>Game #${g.id} is locked. Prize after cut: ${money(g.prizeMicro, s.token)}.</b>`,
    '',
    '<b>Step 2 of 3: pay.</b> Tap to copy, paste it in the game group:',
    copyBlock(g.amountMicro, s),
    '',
    '<b>Step 3 of 3: prove it.</b> Cwallet answers with "tipped" and your amount.',
    'Forward that message to me, right here in this DM.',
    'Forward it. No copy-paste, no screenshots. Those can be faked.',
    '',
    'The lobby opens the second I see it.',
    `Stuck? An admin can check the vault and /fund ${g.id}.`,
  ].join('\n');
}

/** The "Get an entry" button label, everywhere it shows. */
export const GET_ENTRY = 'Get an entry';

/** True when this Telegram user is the vault account (tipping yourself is refused by the parser). */
export function isVault(from, s) {
  const vault = String(s.vaultUsername ?? '').trim().replace(/^@/, '').toLowerCase();
  return !!vault && String(from?.username ?? '').toLowerCase() === vault;
}

export const VAULT_SELF = "You're the vault. Use a second account to test entries, or /set minpot 1 and a test round.";

/**
 * Paid-round entry card (/entry, the Get an entry button, /start entry). Three steps, the copy line
 * alone on its own line. `inGroup`: step 2 says "here" in the group, names the group in a DM.
 */
export function entryText(s, { inGroup = false } = {}) {
  return [
    `<b>Paid round entry: ${money(s.entryPriceMicro, s.token)}</b>`,
    '1. Tap the line below. It copies.',
    copyBlock(s.entryPriceMicro, s),
    `2. Paste it ${inGroup ? 'here' : 'in the game group'} and send. Cwallet replies "tipped".`,
    '3. Forward that reply to me in DM. Done.',
  ].join('\n');
}

/** One short nudge under /balance, /play and "pot needs X" when the person has no entry. */
export const NO_ENTRY_LINE = 'No entry yet. Tap Get an entry.';

/** A forward that is not from the wallet bot, or a pasted copy of a confirmation. */
export function walletHint(kind, s) {
  const fix = 'Already deleted it? Ping an admin: they can /credit you for an entry or /fund your sponsor game.';
  if (kind === 'copied') {
    return [
      'That looks copy-pasted. I only count the real thing.',
      `Find Cwallet's "tipped" message, long-press it, Forward, pick me.`,
      fix,
    ].join('\n');
  }
  return [
    `That forward isn't from @${esc(s.walletBot)}, so I can't count it.`,
    `Forward Cwallet's own "tipped" message, not someone's repost of it.`,
    fix,
  ].join('\n');
}

export function unreadableTip(s) {
  const vault = esc(s.vaultUsername || 'VAULT');
  return [
    "Couldn't read that as a tip to the vault.",
    `It has to be one ${esc(s.token)} tip to @${vault}. No rains, no other coins.`,
    'Looks right and still no dice? An admin can /fund your game or /credit your entry.',
  ].join('\n');
}

export function lobbyText(g, s, joined, secondsLeft, topicLabel) {
  return [
    `<b>${BRAND_NAME}: Game #${g.id}</b>`,
    `<b>${FREE_TO_PLAY}</b>`,
    `<b>Prize: ${money(g.prizeMicro, s.token)}</b>`,
    sponsorCredit(g),
    '',
    winModeLine(g),
    `${g.questionCount} questions. ${Math.round(s.questionMs / 1000)}s each. Topic: ${esc(topicLabel)}.`,
    `Joined: ${joined}/${g.maxPlayers}. Need ${s.minPlayers}.`,
    secondsLeft > 0 ? `Starts in about ${Math.max(1, Math.ceil(secondsLeft / 60))} min, or when it fills.` : 'Starting.',
    `<i>${ADULTS_ONLY}</i>`,
  ].join('\n');
}

export function paidStartText(g, s, players) {
  return [
    `<b>${BRAND_NAME}: Paid round #${g.id}</b>`,
    `Pot: ${money(g.prizeMicro, s.token)} (${players} entr${players === 1 ? 'y' : 'ies'}, ${bpsToPercent(s.cutBps)}% cut)`,
    `${g.questionCount} questions. ${Math.round(s.questionMs / 1000)}s each. Top score wins, speed breaks ties.`,
  ].join('\n');
}

export const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

export function questionText(g, q, index, footer) {
  const opts = q.options.map((o, k) => `${LETTERS[k]}. ${esc(o)}`).join('\n');
  return `<b>Game #${g.id} · Q${index + 1}/${g.questionCount}</b>\n${esc(q.q)}\n\n${opts}\n\n${footer}`;
}

export function revealFooter(q, correctCount, extra) {
  return [`Answer: <b>${LETTERS[q.answer]}. ${esc(q.options[q.answer])}</b> · ${correctCount} got it`, extra].filter(Boolean).join('\n');
}

export function resultText(g, s, standings, awards, note) {
  const rows = standings.slice(0, 10).map((r, i) => `${i + 1}. ${at(r.username)}: ${r.score}/${g.playedCount ?? g.questionCount} · ${(r.totalMs / 1000).toFixed(2)}s`);
  const lines = [`<b>Game #${g.id}: results</b>`, ...rows, ''];
  if (awards.length) {
    lines.push('<b>Winners</b>', ...awards.map((a) => `${at(a.username)}: ${money(a.amountMicro, s.token)}`));
    if (note) lines.push(note);
    lines.push('Payout is on its way from the vault.');
  } else {
    lines.push(note || 'Nobody got one right. Brutal.');
  }
  if (g.kind === 'sponsored') lines.push('', sponsorCredit(g));
  return lines.join('\n');
}

export function paidPostText(g, s, awards) {
  const lines = [`<b>Game #${g.id}: paid</b>`, ...awards.map((a) => `${at(a.username)}: ${money(a.amountMicro, s.token)}`)];
  if (g.kind === 'sponsored') lines.push(sponsorCredit(g));
  return lines.join('\n');
}

export function adminPayoutText(g, payouts, s) {
  if (!payouts.length) return '';
  const kind = payouts[0].kind === 'refund' ? 'Refund' : 'Payout';
  return [
    `<b>${kind} lines · game #${g.id}</b>`,
    'Send from the vault, then /markpaid each id (or forward the Cwallet confirmation):',
    ...payouts.map((p) => `#${p.id} <code>${esc(tipLine(p.username, p.amountMicro, s.token))}</code>`),
  ].join('\n');
}

export function cancelledText(g, reason, s) {
  const why = {
    not_enough: `Not enough players. Need ${s.minPlayers}. Game #${g.id} is off.`,
    admin: `Game #${g.id} got cancelled by an admin.`,
    no_winner: `Nobody got one right in game #${g.id}.`,
  }[reason] || `Game #${g.id} is off.`;
  const lines = [why];
  if (g.kind === 'sponsored') lines.push(`${at(g.sponsorUsername)} gets a full refund. Classy of you to try.`);
  if (g.kind === 'paid') lines.push('Entries are refunded.');
  return lines.join('\n');
}

export function crashText(g) {
  const lines = [`Game #${g.id} broke on our end. That one's on us.`];
  if (g.kind === 'sponsored') {
    lines.push(`${at(g.sponsorUsername)} gets a full refund.`);
    lines.push('Run it back once it is fixed: /sponsor');
  } else if (g.kind === 'paid') lines.push('Entries are refunded.');
  return lines.join('\n');
}

export function seatRefusal(code) {
  return {
    bot: 'Bots sit this one out.',
    no_username: 'Set a Telegram username first. Payouts need one.',
    too_new: 'This account is too new to play. Sorry, anti-farm rule.',
    already: "You're already in.",
    full: 'Lobby is full.',
    closed: 'Lobby is closed.',
  }[code] || 'Nope.';
}

export function answerToast(code, option) {
  return {
    ok: `Locked in: ${LETTERS[option] ?? '?'}. No take-backs.`,
    not_player: "You're not in this game.",
    eliminated: "You're out. Spectate with dignity.",
    stale: 'Time is up for that one.',
    closed: 'Time is up for that one.',
    already: 'You already answered.',
    invalid: 'Invalid option.',
  }[code] || 'Nope.';
}

// ---------------------------------------------------------------- confused player helper

/**
 * One short answer per helper intent (lib/helper.js). Every number comes from settings `s`;
 * `ctx` carries live facts (round_start: potMicro, entries, ready, lobby).
 */
export function helperText(intent, s, ctx = {}) {
  const entry = money(s.entryPriceMicro, s.token);
  switch (intent) {
    case 'join':
      return s.mode === 'miniapp'
        ? `When a lobby drops, tap Play on it (or /play) and hit Join. Sponsored games are free. Paid rounds need a ${entry} entry: /entry`
        : `When a lobby drops in here, tap Join, then tap your answers. Sponsored games are free. Paid rounds need a ${entry} entry: /entry`;
    case 'pay_entry':
      return [
        `Entry is ${entry}. Tap the line to copy, paste it here, send:`,
        copyBlock(s.entryPriceMicro, s),
        `Then forward Cwallet's "tipped" reply to me in DM. That's your receipt.`,
      ].join('\n');
    case 'entry_missing':
      return [
        "I can't see Cwallet's messages, so a tip only counts once you show me.",
        `Forward Cwallet's "tipped" reply to me in DM, then check /balance.`,
        'Did that and still nothing? An admin can /credit you.',
      ].join('\n');
    case 'round_start': {
      const lines = [];
      if (ctx.lobby) lines.push('A lobby is open right now. Tap Join on it.');
      lines.push(`Paid round can start once the prize pot hits ${money(s.minPotMicro, s.token)}. An admin kicks it off.`);
      if (ctx.potMicro !== undefined) lines.push(`Pot right now: ${money(ctx.potMicro, s.token)} from ${ctx.entries ?? 0} entr${ctx.entries === 1 ? 'y' : 'ies'}. Get one: /entry`);
      lines.push('Sponsored games start when someone sponsors one: /sponsor');
      return lines.join('\n');
    }
    case 'sponsor':
      return `Put up ${money(s.sponsorMinMicro, s.token)} or more and the group plays for it, free. /sponsor walks you through it and hands you your exact /tip line. Under ${s.minPlayers} players, you get it all back.`;
    case 'payouts':
      return `Winners get paid in ${esc(s.token)} from the vault. An admin sends it with Cwallet after results post. Not instant, not automatic. House cut is ${bpsToPercent(s.cutBps)}% on paid rounds, sponsor's call on sponsored games. Nothing after a while? Ping an admin.`;
    case 'free':
      return `Sponsored games are free. ${FREE_TO_PLAY} Paid rounds take a ${entry} entry: /entry`;
    case 'timer':
      return `${secs(s)}s per question, first tap counts. Paid rounds are ${s.paidQuestions} questions. Sponsored games run ${QUESTION_MIN}-${QUESTION_MAX}, the lobby post says how many.`;
    case 'cwallet':
      return `Cwallet is the Telegram wallet bot the tips run through: @${esc(s.walletBot)}. Start it and it walks you through adding ${esc(s.token)}. Not financial advice, just plumbing.`;
    default:
      return 'Quick version: /rules';
  }
}
