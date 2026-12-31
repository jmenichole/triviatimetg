// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Pure scoring. Score = correct answers. Speed = total answer time, where an unanswered question
// counts as the full timer, so skipping never makes anyone "faster". No randomness decides a winner.

/**
 * players: [{ userId, username, joinedAt? }]
 * answers: [{ userId, qIndex, correct, ms }]
 * Returns standings sorted by score desc, totalMs asc, joinedAt asc (display/tiebreak order).
 * Only the first answer per player per question counts; ms is clamped to [0, timerMs].
 */
export function computeStandings(players, answers, questionCount, timerMs) {
  const byPlayer = new Map();
  for (const p of players) byPlayer.set(String(p.userId), { p, seen: new Map() });
  for (const a of answers) {
    const e = byPlayer.get(String(a.userId));
    if (!e || a.qIndex < 0 || a.qIndex >= questionCount || e.seen.has(a.qIndex)) continue;
    e.seen.set(a.qIndex, { correct: !!a.correct, ms: Math.max(0, Math.min(Number(a.ms) || 0, timerMs)) });
  }
  const out = [];
  for (const { p, seen } of byPlayer.values()) {
    let score = 0;
    let totalMs = 0;
    for (let q = 0; q < questionCount; q++) {
      const a = seen.get(q);
      if (a) {
        totalMs += a.ms;
        if (a.correct) score++;
      } else totalMs += timerMs;
    }
    out.push({ userId: p.userId, username: p.username, joinedAt: p.joinedAt ?? 0, score, totalMs, answered: seen.size });
  }
  return out.sort(compareStandings);
}

export function compareStandings(a, b) {
  if (a.score !== b.score) return b.score - a.score;
  return compareSpeed(a, b);
}

/** Fastest first: lower total time, then whoever joined first, then user id. Deterministic. */
export function compareSpeed(a, b) {
  if (a.totalMs !== b.totalMs) return a.totalMs - b.totalMs;
  if ((a.joinedAt ?? 0) !== (b.joinedAt ?? 0)) return (a.joinedAt ?? 0) - (b.joinedAt ?? 0);
  return String(a.userId).localeCompare(String(b.userId));
}

/** Everyone tied for the top score (score > 0). Top-score mode: they all split. */
export function topScoreGroup(standings) {
  const eligible = standings.filter((s) => s.score > 0);
  if (!eligible.length) return [];
  const top = Math.max(...eligible.map((s) => s.score));
  return eligible.filter((s) => s.score === top);
}

/**
 * Last-one-right elimination, applied when question qIndex closes.
 * alive: userIds still in. correctIds: userIds who got qIndex right. isLast: no questions after this.
 * Returns { alive, done, finalists, reason }:
 *  - someone right, more than one left, more questions: continue with the right ones.
 *  - exactly one right: done, that player is the finalist ('last_standing').
 *  - nobody alive got it right: done, all alive are finalists ('all_missed'); host tie rule applies.
 *  - several right on the last question: done, they are finalists ('out_of_questions'); tie rule applies.
 */
export function eliminationStep(alive, correctIds, isLast) {
  const right = new Set([...correctIds].map(String));
  const survivors = alive.filter((id) => right.has(String(id)));
  if (survivors.length === 0) return { alive, done: true, finalists: alive.slice(), reason: 'all_missed' };
  if (survivors.length === 1) return { alive: survivors, done: true, finalists: survivors, reason: 'last_standing' };
  if (isLast) return { alive: survivors, done: true, finalists: survivors, reason: 'out_of_questions' };
  return { alive: survivors, done: false, finalists: [], reason: 'continue' };
}

/**
 * Answer gate for one attempt. Returns 'ok' | 'not_player' | 'eliminated' | 'stale' | 'closed' | 'already' | 'invalid'.
 */
export function answerGate({ isPlayer, isAlive, phase, currentQ, qIndex, openedAtMs, nowMs, timerMs, alreadyAnswered, option, optionCount }) {
  if (!isPlayer) return 'not_player';
  if (!isAlive) return 'eliminated';
  if (qIndex !== currentQ) return 'stale';
  if (phase !== 'question') return 'closed';
  const ms = nowMs - openedAtMs;
  if (ms < 0 || ms > timerMs) return 'closed';
  if (alreadyAnswered) return 'already';
  if (!Number.isInteger(option) || option < 0 || option >= optionCount) return 'invalid';
  return 'ok';
}
