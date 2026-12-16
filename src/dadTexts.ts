// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Copy for Degens Against Decency. HTML parse mode; card text and usernames always go through esc().
// House rules: no emoji, short lines, say entry (never the other word). Players never pay: free to play.

import { at, esc, FREE_TO_PLAY, money, more } from './texts';
import { DAD_MAX_PLAYERS, DAD_MIN_PLAYERS } from './dadGame';

export const DAD_NAME = 'Degens Against Decency';

/** The prize line: the sponsored pool, or bragging rights when it is empty. */
export function dadPrizeLine(poolMicro: number, token: string): string {
  return poolMicro > 0 ? `Prize: ${money(poolMicro, token)}, sponsored.` : 'Prize: bragging rights.';
}

/** How to sponsor the prize. Donation only: it never buys a seat or an edge. */
export function dadSponsorLine(c: { token: string; vaultUsername: string; dadTag: string }): string {
  return `Sponsor the prize: <code>/tip 5 ${esc(c.token)} @${esc(c.vaultUsername || 'VAULT')} ${esc(c.dadTag)}</code>`;
}

/** The Degens Against Decency section of /rules: two visible lines, the rest collapsed. */
export function dadRulesBlock(o: { target: number; poolMicro: number; token: string; vaultUsername: string; dadTag: string }): string {
  return [
    `<b>${DAD_NAME} (free)</b>`,
    `<b>${FREE_TO_PLAY}</b> ${dadPrizeLine(o.poolMicro, o.token)}`,
    more([
      'No entry, no pot, no house cut.',
      `${DAD_MIN_PLAYERS} to ${DAD_MAX_PLAYERS} players. Your hand lives in the Mini App. Nobody else sees it.`,
      'Each round one player judges. Everyone else plays their funniest card.',
      'The judge sees the answers with no names and picks one. That card gets 1 point.',
      `Judge rotates every round. First to ${o.target} points wins.`,
      `Sponsors tip the vault with <code>${esc(o.dadTag)}</code>. Donation only: it never buys a seat or an edge.`,
      `<code>/tip AMOUNT ${esc(o.token)} @${esc(o.vaultUsername || 'VAULT')} ${esc(o.dadTag)}</code>`,
      'A sponsored prize is paid in the group from the vault. Exact tie splits it.',
    ]),
  ].join('\n');
}

export function dadLobbyText(o: {
  players: string[];
  target: number;
  secondsLeft: number;
  poolMicro: number;
  token: string;
  vaultUsername: string;
  dadTag: string;
}): string {
  const lines = [
    `<b>${DAD_NAME}</b>`,
    FREE_TO_PLAY,
    dadPrizeLine(o.poolMicro, o.token),
    `First to ${o.target} points wins. ${DAD_MIN_PLAYERS} to ${DAD_MAX_PLAYERS} players.`,
    `Tap Join. Starts in ${Math.max(0, o.secondsLeft)}s.`,
    `In (${o.players.length}): ${o.players.length ? o.players.map(at).join(', ') : 'nobody yet'}`,
    dadSponsorLine(o),
  ];
  return lines.join('\n');
}

export function dadRoundText(o: { round: number; judge: string; prompt: string; seconds: number; submitted: number; expected: number }): string {
  return [
    `<b>Round ${o.round}.</b> Judge: ${at(o.judge)}`,
    '',
    `<b>${esc(o.prompt)}</b>`,
    '',
    `Open your hand and play a card. ${o.seconds}s.`,
    `${o.submitted} of ${o.expected} answers in.`,
  ].join('\n');
}

export function dadJudgingText(o: { judge: string; prompt: string; entries: string[]; seconds: number }): string {
  return [
    `<b>${at(o.judge)}, pick the funniest.</b>`,
    esc(o.prompt),
    '',
    ...o.entries.map((e, i) => `${i + 1}. ${esc(e)}`),
    '',
    `${o.seconds}s or nobody scores.`,
  ].join('\n');
}

export function dadScoresText(scores: { username: string; score: number }[]): string {
  return ['<b>Scores</b>', ...scores.map((s) => `${at(s.username)} ${s.score}`)].join('\n');
}

export function dadWinText(o: { text: string; winner: string; scores: { username: string; score: number }[] }): string {
  return [`<b>Winner:</b> ${esc(o.text)}`, `Played by ${at(o.winner)}. +1`, '', dadScoresText(o.scores)].join('\n');
}

export const DAD_NO_ANSWERS = 'Nobody played a card. Next round.';
export const DAD_JUDGE_TIMEOUT = 'Judge went AFK. Nobody scores. Next round.';
export const DAD_GHOSTED = 'Two dead rounds in a row. Game over.';
export const DAD_CANCELLED = `<b>${DAD_NAME} cancelled.</b> Nobody paid to play, so nothing to refund.`;
export const DAD_NEEDS_MINIAPP =
  `${DAD_NAME} needs the Mini App so hands stay secret. Turn on Mini App mode (set PUBLIC_URL), then try again.`;

export function dadNotEnoughText(n: number): string {
  return `Only ${n} joined. Need ${DAD_MIN_PLAYERS}. Game off. Rally the group and try again.`;
}

export function dadFinalText(o: { winners: string[]; points: number }): string {
  if (!o.winners.length) return `<b>${DAD_NAME} is over.</b> Nobody scored. Impressive, honestly.`;
  if (o.winners.length === 1) return `<b>${at(o.winners[0])} wins ${DAD_NAME}.</b> ${o.points} point${o.points === 1 ? '' : 's'}. Least decent person here.`;
  return `<b>Tie: ${o.winners.map(at).join(', ')}.</b> ${o.points} point${o.points === 1 ? '' : 's'} each. Equally indecent.`;
}

export function dadJoinToast(r: 'joined' | 'already' | 'full' | 'no_username' | 'closed'): string {
  return {
    joined: "You're in. Hand drops when it starts.",
    already: "You're already in. Relax.",
    full: `Table's full. ${DAD_MAX_PLAYERS} max.`,
    no_username: 'Set a Telegram username to play.',
    closed: 'Joining is closed.',
  }[r];
}
