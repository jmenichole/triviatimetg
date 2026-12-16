// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// The Mini App home screen: one card per game with a short how-to, a status line, the key fact,
// and the one action that makes sense right now. Pure: the bot gathers the numbers, this writes the copy.
// Plain text only (the client sets textContent). House rules: no emoji, say entry, legal lines exact.

import { formatCountdown } from './bigGame';
import { DAD_NAME } from './dadTexts';
import { formatAmount } from './money';
import { ADULTS_ONLY, FREE_TO_PLAY, OPEN_TAB, splitsText, tipLine, visibleText } from './texts';

export type HomeGameId = 'trivia' | 'opentab' | 'dad';
export type HomeStatus = 'live' | 'lobby' | 'countdown' | 'idle';
export type StartKind = 'trivia' | 'test' | 'opentab' | 'dad';
export const START_KINDS: readonly StartKind[] = ['trivia', 'test', 'opentab', 'dad'];

export const STATUS_LABEL: Record<HomeStatus, string> = {
  live: 'Live now',
  lobby: 'Lobby open',
  countdown: 'Countdown',
  idle: 'Not running',
};

/** The home screen's legal line: the /rules notice, word for word, minus the bold tags. */
export const HOME_LEGAL = visibleText(ADULTS_ONLY);

export const START_LABEL: Record<StartKind, string> = {
  trivia: 'Start trivia round',
  test: 'Test round (free)',
  opentab: `Start ${OPEN_TAB}`,
  dad: `Start ${DAD_NAME}`,
};

export interface HomeAction {
  /** join: POST the game's join API, then open it. open: show the game screen. */
  kind: 'join' | 'open';
  /** Which join API the client calls: trivia and Open Tab share /api/join, DA&D has /api/dad/join. */
  api: 'trivia' | 'dad';
  label: string;
}

export interface HomeAdmin {
  starts: { kind: StartKind; label: string }[];
  note: string | null;
}

export interface HomeCard {
  id: HomeGameId;
  name: string;
  free: boolean;
  howTo: string[];
  status: HomeStatus;
  statusLabel: string;
  /** One line under the status. When countdownMs is set the client ticks "Starts in m:ss" itself. */
  detail: string;
  countdownMs: number | null;
  facts: string[];
  /** Trivia only: how to get an entry, exactly as the bot says it in the group. */
  pay: { line: string; code: string; note: string } | null;
  /** Free games: "Free to play. No purchase necessary." */
  legal: string | null;
  action: HomeAction | null;
  /** Present only for admins of the bound group. */
  admin?: HomeAdmin;
}

export interface HomeView {
  legal: string;
  isAdmin: boolean;
  cards: HomeCard[];
}

export interface HomeInput {
  token: string;
  vaultUsername: string;
  hasUsername: boolean;
  isAdmin: boolean;
  /** True while any game (trivia, Open Tab countdown or game, DA&D) is in progress. */
  busy: boolean;
  trivia: {
    entryPriceMicro: number;
    minPotMicro: number;
    potMicro: number;
    entrants: number;
    autoStart: boolean;
    /** Paid round auto start pending: ms until it fires. */
    autoStartInMs: number | null;
    myEntries: number | null;
    live: null | {
      title: string;
      test: boolean;
      phase: 'lobby' | 'question' | 'reveal' | 'done';
      qIndex: number;
      total: number;
      players: number;
      potMicro: number | null;
      eligible: boolean;
      canJoin: boolean;
      nextInMs: number | null;
    };
  };
  openTab: {
    poolMicro: number;
    minMicro: number;
    splitsBps: number[];
    countdownMin: number;
    lobby: null | { msLeft: number; joined: number; poolMicro: number; iJoined: boolean };
    live: null | { title: string; players: number; poolMicro: number | null; eligible: boolean; canJoin: boolean };
  };
  dad: {
    poolMicro: number;
    target: number;
    live: null | { phase: string; players: number; round: number; canJoin: boolean; isPlayer: boolean };
  };
}

const amt = (micro: number, token: string) => `${formatAmount(micro)} ${token}`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const BUSY_NOTE = 'Another game is running. Starts unlock when it ends.';

function triviaCard(i: HomeInput): HomeCard {
  const t = i.trivia;
  const tok = i.token;
  const card: HomeCard = {
    id: 'trivia',
    name: 'Trivia',
    free: false,
    howTo: ['Tip the vault. That tip is your entry.', 'Most right answers wins. Fastest breaks ties.', 'Winner takes the pot.'],
    status: 'idle',
    statusLabel: '',
    detail: '',
    countdownMs: null,
    facts: [],
    pay: {
      line: `Entry: ${amt(t.entryPriceMicro, tok)}. Paste in the group:`,
      code: tipLine(i.vaultUsername || 'VAULT', t.entryPriceMicro, tok),
      note: 'The bot credits it from the wallet bot’s confirmation. Nothing else to do.',
    },
    legal: null,
    action: null,
  };
  const live = t.live;
  if (live && live.phase !== 'done') {
    card.status = live.phase === 'lobby' ? 'lobby' : 'live';
    if (live.test) {
      card.detail = live.phase === 'lobby' ? 'Test round. First question soon.' : `Test round. Q${live.qIndex + 1}/${live.total}.`;
      card.facts = ['Free. No pot, no payouts.', `${plural(live.players, 'player')} in`];
    } else {
      card.detail = live.phase === 'lobby' ? `${live.title}. First question soon.` : `${live.title}. Q${live.qIndex + 1}/${live.total}.`;
      card.facts = [live.potMicro !== null ? `Pot: ${amt(live.potMicro, tok)}` : '', `${plural(live.players, 'player')}`].filter(Boolean);
    }
    if (live.eligible) card.action = { kind: 'open', api: 'trivia', label: 'Open game' };
    else if (live.canJoin) card.action = { kind: 'join', api: 'trivia', label: 'Join free' };
    else if (!live.test) card.facts.push('Entrants only. Grab an entry for the next one.');
  } else if (t.autoStartInMs !== null) {
    card.status = 'countdown';
    card.detail = 'Pot is ready. Last call for entries.';
    card.countdownMs = t.autoStartInMs;
    card.facts = [`Pot: ${amt(t.potMicro, tok)}`, plural(t.entrants, 'entrant')];
  } else {
    card.status = 'idle';
    card.detail = t.autoStart ? `Starts itself once the pot hits ${amt(t.minPotMicro, tok)}.` : `An admin starts it once the pot hits ${amt(t.minPotMicro, tok)}.`;
    card.facts = [`Pot: ${amt(t.potMicro, tok)}`, plural(t.entrants, 'entrant')];
  }
  if (t.myEntries !== null) card.facts.push(`You: ${plural(t.myEntries, 'entry', 'entries')}`);
  if (i.isAdmin) {
    if (i.busy) card.admin = { starts: [], note: BUSY_NOTE };
    else {
      const ready = t.entrants > 0 && t.potMicro >= t.minPotMicro;
      card.admin = {
        starts: [...(ready ? [{ kind: 'trivia' as const, label: START_LABEL.trivia }] : []), { kind: 'test', label: START_LABEL.test }],
        note: ready ? null : `Paid round needs ${amt(Math.max(0, t.minPotMicro - t.potMicro), tok)} more in the pot.`,
      };
    }
  }
  card.statusLabel = STATUS_LABEL[card.status];
  return card;
}

function openTabCard(i: HomeInput): HomeCard {
  const o = i.openTab;
  const tok = i.token;
  const short = Math.max(0, o.minMicro - o.poolMicro);
  const card: HomeCard = {
    id: 'opentab',
    name: OPEN_TAB,
    free: true,
    howTo: ['Sponsors fill the pool. You play free.', `Starts itself at ${amt(o.minMicro, tok)}, after a ${o.countdownMin}-min countdown.`, `Prizes: ${splitsText(o.splitsBps)}.`],
    status: 'idle',
    statusLabel: '',
    detail: '',
    countdownMs: null,
    facts: [],
    pay: null,
    legal: FREE_TO_PLAY,
    action: null,
  };
  if (o.live) {
    card.status = 'live';
    card.detail = `${o.live.title} is live.`;
    card.facts = [o.live.poolMicro !== null ? `Pool: ${amt(o.live.poolMicro, tok)}` : '', plural(o.live.players, 'player')].filter(Boolean);
    if (o.live.eligible) card.action = { kind: 'open', api: 'trivia', label: 'Open game' };
    else if (o.live.canJoin) card.action = { kind: 'join', api: 'trivia', label: 'Join free' };
  } else if (o.lobby) {
    card.status = 'countdown';
    card.detail = o.lobby.iJoined ? 'You’re in. Don’t wander off.' : 'Join now. It’s free.';
    card.countdownMs = o.lobby.msLeft;
    card.facts = [`Pool: ${amt(o.lobby.poolMicro, tok)}`, `${o.lobby.joined} joined`];
    if (!o.lobby.iJoined && i.hasUsername) card.action = { kind: 'join', api: 'trivia', label: 'Join free' };
  } else {
    card.status = 'idle';
    card.detail = short > 0 ? `Needs ${amt(short, tok)} more to start.` : 'Pool is full. Starts when the current game ends.';
    card.facts = [`Pool: ${amt(o.poolMicro, tok)} / ${amt(o.minMicro, tok)}`];
  }
  if (i.isAdmin) {
    if (i.busy) card.admin = { starts: [], note: BUSY_NOTE };
    else if (short > 0) card.admin = { starts: [], note: `Start unlocks at ${amt(o.minMicro, tok)}. Needs ${amt(short, tok)} more.` };
    else card.admin = { starts: [{ kind: 'opentab', label: START_LABEL.opentab }], note: null };
  }
  card.statusLabel = STATUS_LABEL[card.status];
  return card;
}

function dadCard(i: HomeInput): HomeCard {
  const d = i.dad;
  const prize = d.poolMicro > 0 ? `Prize: ${amt(d.poolMicro, i.token)}, sponsored` : 'Prize: bragging rights';
  const card: HomeCard = {
    id: 'dad',
    name: DAD_NAME,
    free: true,
    howTo: ['Get a hand. Play your funniest card.', 'A rotating judge picks one. No names.', `First to ${d.target} points wins.`],
    status: 'idle',
    statusLabel: '',
    detail: '',
    countdownMs: null,
    facts: [prize],
    pay: null,
    legal: FREE_TO_PLAY,
    action: null,
  };
  if (d.live && d.live.phase === 'lobby') {
    card.status = 'lobby';
    card.detail = d.live.isPlayer ? 'You’re in. Waiting on the rest.' : 'Lobby is open. Get in.';
    card.facts.push(`${d.live.players} joined`);
    if (d.live.isPlayer) card.action = { kind: 'open', api: 'dad', label: 'Open game' };
    else if (d.live.canJoin) card.action = { kind: 'join', api: 'dad', label: 'Join free' };
  } else if (d.live) {
    card.status = 'live';
    card.detail = `Round ${d.live.round}.${d.live.isPlayer ? '' : ' Players only.'}`;
    card.facts.push(plural(d.live.players, 'player'));
    if (d.live.isPlayer) card.action = { kind: 'open', api: 'dad', label: 'Open game' };
  } else {
    card.detail = 'An admin opens the lobby.';
  }
  if (i.isAdmin) {
    if (i.busy) card.admin = { starts: [], note: BUSY_NOTE };
    else if (i.trivia.autoStartInMs !== null) card.admin = { starts: [], note: 'A paid round is about to start. Run this after it.' };
    else card.admin = { starts: [{ kind: 'dad', label: START_LABEL.dad }], note: null };
  }
  card.statusLabel = STATUS_LABEL[card.status];
  return card;
}

export function buildHome(i: HomeInput): HomeView {
  return { legal: HOME_LEGAL, isAdmin: i.isAdmin, cards: [triviaCard(i), openTabCard(i), dadCard(i)] };
}

/** "Starts in 4:32", for tests and anyone rendering server side. */
export function countdownLine(ms: number): string {
  return `Starts in ${formatCountdown(ms)}`;
}
