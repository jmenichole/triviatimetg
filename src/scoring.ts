// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Pure scoring: score = correct answers; tiebreak = lower total answer time. No randomness, ever.

export interface AnswerRecord {
  username: string;
  qIndex: number;
  correct: boolean;
  ms: number; // time from question posted to answer received
}

export interface Standing {
  username: string;
  score: number;
  totalMs: number;
  answered: number;
}

/**
 * Build standings for a round.
 * - Only the first answer per player per question counts (callers enforce this too).
 * - Total time = sum of answer times on every question; an unanswered question counts as the
 *   full timer, so skipping never makes anyone "faster".
 */
export function computeStandings(
  players: string[],
  answers: AnswerRecord[],
  questionCount: number,
  timerMs: number,
): Standing[] {
  const byPlayer = new Map<string, Map<number, AnswerRecord>>();
  for (const p of players) byPlayer.set(p, new Map());
  for (const a of answers) {
    const m = byPlayer.get(a.username);
    if (!m || a.qIndex < 0 || a.qIndex >= questionCount || m.has(a.qIndex)) continue;
    m.set(a.qIndex, { ...a, ms: Math.max(0, Math.min(a.ms, timerMs)) });
  }
  const standings: Standing[] = [];
  for (const [username, m] of byPlayer) {
    let score = 0;
    let totalMs = 0;
    for (let q = 0; q < questionCount; q++) {
      const a = m.get(q);
      if (a) {
        totalMs += a.ms;
        if (a.correct) score++;
      } else {
        totalMs += timerMs;
      }
    }
    standings.push({ username, score, totalMs, answered: m.size });
  }
  return standings.sort(compareStandings);
}

/** Higher score first, then lower total time. Equal standings compare 0 (username only orders display). */
export function compareStandings(a: Standing, b: Standing): number {
  if (a.score !== b.score) return b.score - a.score;
  if (a.totalMs !== b.totalMs) return a.totalMs - b.totalMs;
  return a.username.localeCompare(b.username); // display order only; ties split the prize
}

export function sameRank(a: Standing, b: Standing): boolean {
  return a.score === b.score && a.totalMs === b.totalMs;
}

/** Group sorted standings into exact-tie groups (same score AND same total ms). */
export function groupTies(sorted: Standing[]): Standing[][] {
  const groups: Standing[][] = [];
  for (const s of sorted) {
    const last = groups[groups.length - 1];
    if (last && sameRank(last[0], s)) last.push(s);
    else groups.push([s]);
  }
  return groups;
}

export interface AnswerGateState {
  active: boolean;
  currentQ: number;
  open: boolean;
  players: ReadonlySet<string>;
  answered: ReadonlySet<string>; // who already answered the current question
}

export type AnswerGateResult = 'ok' | 'not_player' | 'closed' | 'stale' | 'already';

/** Decide whether an answer attempt is accepted. Only registered players, one answer per question. */
export function canAnswer(state: AnswerGateState, username: string | undefined, qIndex: number): AnswerGateResult {
  if (!state.active) return 'closed';
  if (!username || !state.players.has(username.toLowerCase())) return 'not_player';
  if (qIndex !== state.currentQ) return 'stale';
  if (!state.open) return 'closed';
  if (state.answered.has(username.toLowerCase())) return 'already';
  return 'ok';
}
