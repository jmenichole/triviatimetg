// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// All user-facing copy. HTML parse mode; everything dynamic goes through esc().

import { formatCountdown } from './bigGame';
import { Config, Settings } from './config';
import { bpsToPercent, formatAmount } from './money';
import { Award, PotBreakdown } from './pot';
import { Standing } from './scoring';

export const FREE_TO_PLAY = 'Free to play. No purchase necessary.';

/** Player-facing name of the sponsored free game (internally "big"). Game titles start with it. */
export const OPEN_TAB = 'Open Tab';

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function at(username: string): string {
  return `@${esc(username)}`;
}

export function money(micro: number, token: string): string {
  return `${formatAmount(micro)} ${esc(token)}`;
}

/** Ready-to-copy tip line the admin sends from the vault account. */
export function tipLine(username: string, micro: number, token: string): string {
  return `/tip ${formatAmount(micro)} ${token} @${username}`;
}

export function splitsText(bps: number[]): string {
  const names = ['1st', '2nd', '3rd'];
  return bps.map((b, i) => `${names[i]} ${bpsToPercent(b)}%`).join(', ');
}

/** Collapsed-by-default detail (Telegram expandable blockquote, HTML parse mode). Cannot be nested. */
export function more(lines: string[]): string {
  return `<blockquote expandable>${lines.join('\n')}</blockquote>`;
}

/** The legal notice. Word for word; tests pin it. */
export const ADULTS_ONLY =
  '<b>18+ only. Void where prohibited.</b> This is a skill contest: the winner is decided by score and speed, never by chance.';

/**
 * /rules and the Rules button. A short summary, then one section per game: a header, at most three short
 * visible lines, and the detail in a collapsed blockquote. `extraSections` (Degens Against Decency) go
 * before "How it plays".
 */
export function rulesText(
  s: Settings,
  c: Pick<Config, 'vaultUsername' | 'token' | 'bigGameTag'>,
  extraSections: string[] = [],
): string {
  const vault = esc(c.vaultUsername || 'VAULT');
  const token = esc(c.token);
  const summary = [
    '<b>Degen Arena: Trivia</b>',
    'Trivia for the chronically online. Most right answers wins, fastest time breaks ties.',
    ADULTS_ONLY,
  ].join('\n');
  const paid = [
    '<b>Paid rounds</b>',
    `Entry: ${money(s.entryPriceMicro, c.token)} = 1 entry. Paste in the group:`,
    `<code>/tip ${formatAmount(s.entryPriceMicro)} ${token} @${vault}</code>`,
    `Starts at a ${money(s.minPotMicro, c.token)} pot.`,
    more([
      'That tip is your entry. The bot credits it from the wallet bot’s confirmation in this group. Nothing else to do.',
      'One entry is used per round; extra credit carries over. /balance shows yours.',
      `Pot = all entries${s.cutBps > 0 ? ` minus a ${bpsToPercent(s.cutBps)}% house cut` : ' (no house cut)'}. A round starts once the pot reaches ${money(s.minPotMicro, c.token)}.`,
      'Entry rounds use general trivia, or one alternate topic an admin sets with /settopic.',
      'Cancelled round, or nobody gets one right: entries are refunded in the group.',
    ]),
  ].join('\n');
  const big = [
    `<b>${OPEN_TAB} (free)</b>`,
    `<b>${FREE_TO_PLAY}</b>`,
    'Sponsors pick up the tab. You rush in.',
    more([
      `Anyone can sponsor the prize pool by tipping the vault with <code>${esc(c.bigGameTag)}</code> in the tip:`,
      `<code>/tip AMOUNT ${token} @${vault} ${esc(c.bigGameTag)}</code>`,
      `When the pool reaches ${money(s.bigMinMicro, c.token)}, a game is announced with a ${Math.round(s.bigCountdownMs / 60000)}-minute countdown. Anyone in the group can join with the Join button.`,
      `Funders choose the topic by adding it to that tip, for example <code>${esc(c.bigGameTag)} Science</code>. Topics from every funder are combined. If nobody names one, the game is general trivia.`,
      'Sponsor tips are donations to the prize pool only. They never buy entries, extra answers, or any advantage. Sponsors play free like everyone else.',
      `Prizes: ${splitsText(s.bigSplitsBps)}.`,
      `No winner, or cancelled: the pool carries over to the next ${OPEN_TAB}.`,
    ]),
  ].join('\n');
  const how = [
    '<b>How it plays</b>',
    `${s.questionsPerRound} questions, ${Math.round(s.questionMs / 1000)}s each. First tap counts.`,
    more([
      'Only players in the game can answer, one answer per question, first tap counts.',
      'Score = correct answers. Ties are broken by total answer time (fastest wins; an unanswered question counts as the full timer).',
      'If players are still tied to the millisecond, the prize is split evenly. You need at least one correct answer to win a prize.',
      'The winner is paid in the group from the vault account. The wallet bot’s confirmation in the group marks it paid. The winner does nothing after the round. The bot has no wallet. Telegram username required.',
    ]),
  ].join('\n');
  return [summary, paid, big, ...extraSections, how].join('\n\n');
}

/** Visible part of a rules message: blockquotes removed, tags stripped, entities decoded. For tests. */
export function visibleText(html: string): string {
  return html
    .replace(/<blockquote[^>]*>[\s\S]*?<\/blockquote>/g, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export function potText(p: PotBreakdown, s: Settings, entrants: string[], token: string, autoStart: boolean): string {
  const lines = [
    `<b>Pot:</b> ${money(p.potMicro, token)}${p.cutMicro > 0 ? ` (gross ${money(p.grossMicro, token)}, house cut ${money(p.cutMicro, token)})` : ''}`,
    `<b>Entrants (${entrants.length}):</b> ${entrants.length ? entrants.map(at).join(', ') : 'nobody yet'}`,
    `Minimum to start: ${money(s.minPotMicro, token)}${p.potMicro >= s.minPotMicro && p.entrants > 0 ? ' (ready)' : ''}`,
    `Entry: ${money(s.entryPriceMicro, token)}. ${autoStart ? 'Auto start is on.' : 'An admin starts the round with /startround.'}`,
  ];
  return lines.join('\n');
}

export function bigAnnouncementText(opts: {
  roundId: number;
  poolMicro: number;
  token: string;
  msLeft: number;
  joined: number;
  splitsBps: number[];
  questions: number;
  topic?: string;
}): string {
  const lines = [
    `<b>${OPEN_TAB}</b>`,
    `<b>${FREE_TO_PLAY}</b>`,
    'Someone else picked up the tab. The chronically online may now sweat.',
    '',
    `<b>Prize pool: ${money(opts.poolMicro, opts.token)}</b> (${splitsText(opts.splitsBps)})`,
  ];
  if (opts.topic) lines.push(`Topic: <b>${esc(opts.topic)}</b>`);
  lines.push(
    'Tap Join. Anyone in the group can play.',
    '',
    `Starts in <b>${formatCountdown(opts.msLeft)}</b>`,
    `Joined: ${opts.joined}`,
    `${opts.questions} questions. Score by correct answers, ties by speed. Skill contest, 18+ only, void where prohibited.`,
    `<i>${OPEN_TAB} #${opts.roundId}. The pool was donated by sponsors; sponsors get no advantage.</i>`,
  );
  return lines.join('\n');
}

export function leaderboardText(title: string, standings: Standing[], totalQ: number, limit = 10): string {
  if (!standings.length) return `<b>${esc(title)}</b>\nNobody played. Tough crowd.`;
  const rows = standings.slice(0, limit).map((s, i) => {
    const m = `${i + 1}.`;
    return `${m} ${at(s.username)}: ${s.score}/${totalQ} · ${(s.totalMs / 1000).toFixed(3)}s`;
  });
  return [`<b>${esc(title)}</b>`, ...rows].join('\n');
}

/** Round result. Amounts only: the vault pays in the group, and the wallet confirmation marks it paid. */
export function payoutBlock(roundId: number, awards: Award[], token: string, kind: 'prize' | 'refund'): string {
  if (!awards.length) return '';
  const header = kind === 'prize' ? `<b>Paid in the group · round #${roundId}</b>` : `<b>Refunded in the group · round #${roundId}</b>`;
  const lines = awards.map((a) => `${at(a.username)}: ${money(a.amountMicro, token)}`);
  const foot =
    kind === 'prize'
      ? 'The vault account pays that in this group. The wallet confirmation here marks it paid.'
      : 'The vault account refunds that in this group. The wallet confirmation here marks it paid.';
  return [header, ...lines, foot].join('\n');
}
