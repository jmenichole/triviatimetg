// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// All user-facing copy. HTML parse mode; everything dynamic goes through esc().
// Rules: no emoji anywhere. Short lines. Every round is free; nobody buys an entry.
// Legal and money lines stay plain.

import { BRAND_NAME } from './brand.js';
import { QUESTION_MAX, QUESTION_MIN, SPONSOR_OPTIONS } from './config.js';
import { formatAmount } from './money.js';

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
/** The note that marks a prize pot tip: "tiltgamesprizepot", built from the brand so a rename follows. */
export const POT_NOTE = `${BRAND_NAME.toLowerCase().replace(/[^a-z0-9]/g, '')}prizepot`;

/**
 * The exact Cwallet command a player or sponsor pastes in the game group: `/tip AMOUNT TOKEN @vault [#NOTE]`.
 * Format per Cwallet's help: /tip Amount Token @User1 @UserN #NOTES (optional). Pot tips carry
 * `#<POT_NOTE>`; sponsor funding carries no note. The note is a hint, never a requirement: Cwallet's
 * confirmation may not echo it, so the bot still matches a tip by who forwards it (and their open
 * sponsor game, if any). Returns null while no vault is set, so nobody gets told to tip a placeholder.
 */
export function tipCommand(micro, s, note = '') {
  const vault = String(s.vaultUsername ?? '').trim().replace(/^@/, '');
  if (!vault) return null;
  return `/tip ${formatAmount(micro)} ${s.token} @${vault}${note ? ` #${note}` : ''}`;
}

/** The command as a Telegram code span: one tap copies it. Falls back to a plain line with no vault. */
export function copyBlock(micro, s, note = '') {
  const cmd = tipCommand(micro, s, note);
  return cmd ? `<code>${esc(cmd)}</code>` : 'No vault set yet, so hold that thought. An admin needs to /set vault first.';
}

/** The pot tip line, ready to copy. */
export function potCopyBlock(s) {
  return copyBlock(s.potTipMicro, s, POT_NOTE);
}

/** Pot tip copy for the Mini App. Null when there is nothing to copy yet. */
export function potCopy(s) {
  const command = tipCommand(s.potTipMicro, s, POT_NOTE);
  return command ? { command } : null;
}

function more(lines) {
  return `<blockquote expandable>${lines.join('\n')}</blockquote>`;
}

export const WIN_MODE_LABEL = { top: 'Top score splits', top3: 'Top 3 split', last: 'Winner takes all' };
export const TIE_RULE_LABEL = { split: 'Split it', fastest: 'Fastest takes all' };

export function sponsorCredit(g) {
  return g.sponsorUsername ? `Sponsored by ${at(g.sponsorUsername)}. Say thanks.` : `Sponsored by ${esc(g.sponsorName || 'a legend')}. Say thanks.`;
}

export function winModeLine(g) {
  if (g.winMode === 'last') return `Last one standing. Miss once, you're out. If everyone left misses: ${TIE_RULE_LABEL[g.tieRule].toLowerCase()}.`;
  if (g.winMode === 'top3') return 'Top 3 split it. Score first, speed breaks ties.';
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
    'Every round is free. The prize pot is whatever people tip the vault: /pot',
    `Sponsor a game from ${money(s.sponsorMinMicro, s.token)}: /sponsor`,
    'Bug or idea: /feedback',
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
    'Every round is free. Most right wins. Fastest breaks ties.',
    `Winner takes the prize pot. Grow it, tap to copy and paste here: ${potCopyBlock(s)}`,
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
    '/startround: start a free round for the prize pot',
    '/cancelgame ID: cancel a game, refunds get queued',
    '/fund ID: mark a sponsor game paid (check the vault first)',
    '/credit AMOUNT: add to the prize pot by hand (a tip I missed)',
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
    `<b>${FREE_TO_PLAY}</b> Every round.`,
    '',
    '<b>Prize pot</b>',
    'Tips to the vault build the pot. Winner takes it. Empty pot: play for glory.',
    `${potCopyBlock(s)} (tap it to copy)`,
    "Then forward Cwallet's reply to me. That's your receipt.",
    '',
    '<b>Sponsored games</b>',
    `Someone puts up ${money(s.sponsorMinMicro, s.token)}+. You play for it. Be that someone: /sponsor`,
    `Under ${s.minPlayers} players and the sponsor gets it all back.`,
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
    `<b>${FREE_TO_PLAY}</b> Every round, every game. No entry, no house cut.`,
    '',
    '<b>Free rounds and the prize pot</b>',
    `An admin starts a round. ${s.paidQuestions} questions, top score takes the pot, ties split.`,
    `Grow the pot: ${potCopyBlock(s)} (tap it to copy)`,
    more([
      'Then forward the Cwallet confirmation to me. Bots cannot see other bots, so the forward is your receipt.',
      'Tips to the vault that are not funding a sponsor game go in the pot. The #note is nice, not required.',
      'Tipping buys nothing: no seat, no answers, no edge.',
      'The pot rolls into the next round. Nobody gets one right, or it gets cancelled: it stays put.',
      'Empty pot: the round runs anyway, for glory.',
    ]),
    '',
    '<b>Sponsored games</b>',
    `Someone puts up ${money(s.sponsorMinMicro, s.token)}+. You play for it. /sponsor to be that someone.`,
    more([
      'Sponsor picks: topic, length, how winners get paid, prize.',
      'Top score splits: everyone tied for the top score splits.',
      'Top 3 split: the top 3 on score, then speed, split it.',
      "Winner takes all: miss once and you're out. If everyone left misses the same one, the fastest takes it.",
      `At least ${s.minPlayers} players or it's off and the sponsor gets a full refund.`,
      `Min ${money(s.winnerFloorMicro, s.token)} per winner. If a split would go under that, the fastest tied players take it.`,
      'One seat per Telegram account. Brand new accounts sit this one out.',
      'Sponsor money only funds the prize. It buys no seat, no answers, no edge.',
    ]),
    '',
    '<b>How it plays</b>',
    `${Math.round(s.questionMs / 1000)}s per question. First tap counts. No take-backs.`,
    'Winners are paid from the vault by an admin. The bot never touches money. Telegram username required.',
  ].join('\n');
}

/** One plain line per payout answer, shown under the question. */
export const PAY_EXPLAIN = {
  last: "Winner takes all: miss once, you're out. Last one standing gets it.",
  top3: 'Top 3 split: best three scores share it.',
  top: 'Top score splits: everyone tied for the top score shares it.',
};

/** The sponsor interview, one question per message edit. step: topic | length | pay | amount. */
export function sponsorStepText(step, s) {
  const head = '<b>Sponsor a game</b>';
  const def = (list) => list.find((x) => x.def)?.label;
  switch (step) {
    case 'topic':
      return [head, '1 of 4: Topic? Default: General.'].join('\n');
    case 'length':
      return [head, `2 of 4: How long? Default: ${def(SPONSOR_OPTIONS.lengths)}.`].join('\n');
    case 'pay':
      return [head, '3 of 4: How should winners get paid? Default: Top score splits.', '', PAY_EXPLAIN.last, PAY_EXPLAIN.top3, PAY_EXPLAIN.top].join('\n');
    case 'amount':
      return [head, `4 of 4: Prize? Min ${money(s.sponsorMinMicro, s.token)}.`, 'Tap one, or just type an amount here, like <code>37</code>.', 'Nothing moves until you tip.'].join('\n');
    default:
      return head;
  }
}

/** The summary card before the sponsor confirms. */
export function sponsorSummaryText(setup, pv, s, topicLabel) {
  return [
    '<b>Your game</b>',
    `Topic: ${esc(topicLabel)}`,
    `Length: ${pv.questions} questions${pv.questions < setup.questionCount ? ` (topic only has ${pv.questions})` : ''}`,
    `Payout: ${WIN_MODE_LABEL[setup.winMode] ?? WIN_MODE_LABEL.top}`,
    `Prize: ${money(pv.prizeMicro, s.token)}. All of it. No house cut.`,
    `Under ${s.minPlayers} players: full refund.`,
    'Confirm, then you tip. Nothing moves until you do.',
  ].join('\n');
}

export const ADMIN_CHECKING = 'Checking an admin is online to pay winners right after. Up to 5 min. Nothing is charged yet.';
export const ADMIN_ONLINE = "<b>Admin's online. Prizes get paid right after the round.</b>";
export const ADMIN_OFFLINE = 'No admin online right now. Try again in a bit, or DM @jmenichole on Telegram or jmenichole on Discord. Nothing was charged.';

/** DM to the admins when a sponsor confirms. */
export function adminOnlineAsk(g, s, topicLabel) {
  const who = g.sponsorUsername ? at(g.sponsorUsername) : esc(g.sponsorName || 'A sponsor');
  return `${who} wants a ${money(g.amountMicro, s.token)} ${esc(topicLabel)} game. Online to pay winners right after?`;
}

export function fundText(g, s) {
  return [
    `<b>Game #${g.id} is locked. Prize: ${money(g.prizeMicro, s.token)}.</b>`,
    '',
    '<b>Step 2 of 3: pay.</b> Tap to copy, paste it in the game group:',
    copyBlock(g.amountMicro, s),
    '',
    '<b>Step 3 of 3: prove it.</b> Cwallet answers with "tipped" and your amount.',
    'Forward that message to me, right here in this DM.',
    'Forward it. No copy-paste, no screenshots. Those can be faked.',
    '',
    'The lobby opens the second I see it, and you get a Start button.',
    `Stuck? An admin can check the vault and /fund ${g.id}.`,
  ].join('\n');
}

/** The "Tip the pot" button label, everywhere it shows. */
export const TIP_POT = 'Tip the pot';

/** True when this Telegram user is the vault account (tipping yourself is refused by the parser). */
export function isVault(from, s) {
  const vault = String(s.vaultUsername ?? '').trim().replace(/^@/, '').toLowerCase();
  return !!vault && String(from?.username ?? '').toLowerCase() === vault;
}

export const VAULT_SELF = "You're the vault. Tipping yourself does nothing. Use a second account to test the pot.";

/** Every round is free. Said wherever someone goes looking for an entry. */
export const NO_ENTRY_NEEDED = 'No entry needed. Every round is free.';

/**
 * Prize pot card (/pot, the Tip the pot button, /start pot). The copy line alone on its own line.
 * `inGroup`: step 2 says "here" in the group, names the group in a DM.
 */
export function potText(s, potMicro, { inGroup = false } = {}) {
  return [
    `<b>Prize pot: ${money(potMicro, s.token)}</b>`,
    potMicro > 0 ? 'Next round winner takes it.' : 'Empty. Next round is for glory.',
    `${NO_ENTRY_NEEDED} Want to grow the pot? Any amount:`,
    '1. Tap the line below. It copies. Change the amount if you like.',
    potCopyBlock(s),
    `2. Paste it ${inGroup ? 'here' : 'in the game group'} and send. Cwallet replies "tipped".`,
    '3. Forward that reply to me in DM. Done.',
  ].join('\n');
}

/** A forward that is not from the wallet bot, or a pasted copy of a confirmation. */
export function walletHint(kind, s) {
  const fix = 'Already deleted it? Ping an admin: they can /credit the pot or /fund your sponsor game.';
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
    'Looks right and still no dice? An admin can /fund your game or /credit the pot.',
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

/** Lobby post for a free pot round. */
export function potLobbyText(g, s, joined, secondsLeft, topicLabel) {
  return [
    `<b>${BRAND_NAME}: Round #${g.id}</b>`,
    `<b>${FREE_TO_PLAY}</b>`,
    g.prizeMicro > 0 ? `<b>Prize pot: ${money(g.prizeMicro, s.token)}</b>` : '<b>Prize pot: empty. Playing for glory.</b>',
    `${g.questionCount} questions. ${secs(s)}s each. Topic: ${esc(topicLabel)}. Top score wins, ties split.`,
    `Joined: ${joined}. Need ${s.minPlayers}.`,
    secondsLeft > 0 ? `Starts in about ${Math.max(1, Math.ceil(secondsLeft / 60))} min.` : 'Starting.',
    `<i>${ADULTS_ONLY}</i>`,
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
  const lines = [`<b>FINAL SCORE · Game #${g.id}</b>`, ...rows, ''];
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

/**
 * The payout as Cwallet lines the admin copies once. Same amount for everyone: one multi-user line,
 * `/tip 5.00 USDC @a @b @c`. Different amounts: one line per amount.
 */
export function payoutTipLines(payouts, s) {
  const byAmount = new Map();
  for (const p of payouts) {
    if (!byAmount.has(p.amountMicro)) byAmount.set(p.amountMicro, []);
    byAmount.get(p.amountMicro).push(p.username);
  }
  return [...byAmount].map(([micro, names]) => `/tip ${formatAmount(micro)} ${s.token} ${names.map((n) => `@${n}`).join(' ')}`);
}

export function adminPayoutText(g, payouts, s) {
  if (!payouts.length) return '';
  const kind = payouts[0].kind === 'refund' ? 'Refund' : 'Payout';
  return [
    `<b>${kind} · game #${g.id}</b>`,
    'Send from the vault, tap to copy:',
    ...payoutTipLines(payouts, s).map((l) => `<code>${esc(l)}</code>`),
    `Then forward the Cwallet confirmation to me, or /markpaid g${g.id}.`,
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
  if (g.kind === 'pot') lines.push('The pot stays put for the next round.');
  return lines.join('\n');
}

export function crashText(g) {
  const lines = [`Game #${g.id} broke on our end. That one's on us.`];
  if (g.kind === 'sponsored') {
    lines.push(`${at(g.sponsorUsername)} gets a full refund.`);
    lines.push('Run it back once it is fixed: /sponsor');
  } else if (g.kind === 'pot') lines.push('The pot stays put for the next round.');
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
  switch (intent) {
    case 'join':
      return s.mode === 'miniapp'
        ? 'When a lobby drops, tap Play on it (or /play) and hit Join. Every round is free.'
        : 'When a lobby drops in here, tap Join, then tap your answers. Every round is free.';
    case 'pay_entry':
      return [
        `${NO_ENTRY_NEEDED} Want to grow the prize pot? Tap to copy, paste it here, send:`,
        potCopyBlock(s),
        `Then forward Cwallet's "tipped" reply to me in DM. That's your receipt.`,
      ].join('\n');
    case 'entry_missing':
      return [
        "I can't see Cwallet's messages, so a tip only counts once you show me.",
        `Forward Cwallet's "tipped" reply to me in DM, then check /pot.`,
        'Did that and still nothing? An admin can /credit the pot.',
      ].join('\n');
    case 'round_start': {
      const lines = [];
      if (ctx.lobby) lines.push('A lobby is open right now. Tap Join on it.');
      lines.push('Free rounds start when an admin kicks one off.');
      if (ctx.potMicro !== undefined) lines.push(ctx.potMicro > 0 ? `Prize pot right now: ${money(ctx.potMicro, s.token)}. Winner takes it. /pot` : 'Pot is empty, so the next one is for glory. Grow it: /pot');
      lines.push('Sponsored games start when someone sponsors one: /sponsor');
      return lines.join('\n');
    }
    case 'sponsor':
      return `Put up ${money(s.sponsorMinMicro, s.token)} or more and the group plays for it, free. /sponsor walks you through it and hands you your exact /tip line. Under ${s.minPlayers} players, you get it all back.`;
    case 'payouts':
      return `Winners get paid in ${esc(s.token)} from the vault. An admin sends it with Cwallet after results post. Not instant, not automatic. No house cut. Nothing after a while? Ping an admin.`;
    case 'free':
      return `Yes. ${FREE_TO_PLAY} Every round. The prize pot comes from tips: /pot`;
    case 'timer':
      return `${secs(s)}s per question, first tap counts. Free rounds are ${s.paidQuestions} questions. Sponsored games run ${QUESTION_MIN}-${QUESTION_MAX}, the lobby post says how many.`;
    case 'cwallet':
      return `Cwallet is the Telegram wallet bot the tips run through: @${esc(s.walletBot)}. Start it and it walks you through adding ${esc(s.token)}. Not financial advice, just plumbing.`;
    default:
      return 'Quick version: /rules';
  }
}

// ---------------------------------------------------------------- sponsor start and feedback

export function sponsorStartText(g, s) {
  const mins = Math.max(1, Math.round(s.lobbySeconds / 60));
  return [
    `<b>Game #${g.id}: lobby is open in the group.</b>`,
    `Tap Start once ${s.minPlayers}+ are in. Or it starts on its own in about ${mins} min.`,
    `Under ${s.minPlayers} by then: full refund.`,
  ].join('\n');
}

export const FEEDBACK_PROMPT = 'Type it. Bug, idea, complaint. One message, I pass it to the admins.';
export const FEEDBACK_THANKS = 'Got it. Thanks.';
export const FEEDBACK_LIMIT = "That's plenty for one hour. Try again later.";
export const FEEDBACK_GROUP = 'Tap below and tell me in DM. Or <code>/feedback your idea here</code>.';

export function feedbackAdminText(from, text) {
  const who = from?.username ? `@${esc(from.username)}` : esc(from?.first_name || 'someone');
  return [`<b>Feedback</b> from ${who} (<code>${esc(from?.id ?? '')}</code>)`, esc(String(text).slice(0, 3000))].join('\n');
}
