// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Big Game: a sponsored freeroll. Sponsor tips only fund the prize pool. Joining is free for
// everyone in the group (sponsors included) and never depends on any payment or balance.

export type BigPhase = 'idle' | 'countdown' | 'running';

export interface BigTriggerInput {
  poolMicro: number;
  minMicro: number;
  phase: BigPhase;
  otherGameRunning: boolean; // a paid round is in progress; the Big Game waits for it to finish
}

/** The Big Game is announced once the sponsor pool reaches the minimum and nothing else is running. */
export function shouldTriggerBigGame(i: BigTriggerInput): boolean {
  if (i.minMicro <= 0) return false;
  return i.phase === 'idle' && !i.otherGameRunning && i.poolMicro >= i.minMicro;
}

/** How much more the pool needs (0 when ready). */
export function poolShortfall(poolMicro: number, minMicro: number): number {
  return Math.max(0, minMicro - poolMicro);
}

export type JoinResult = 'joined' | 'already' | 'closed' | 'no_username';

/**
 * Free-join lobby. Deliberately has no access to balances, tips or sponsor records: there is no
 * input through which money could buy a seat, a second seat, or any advantage.
 */
export class BigGameLobby {
  private readonly players = new Map<string, number>(); // username -> telegram user id
  private open = true;

  join(userId: number, username: string | undefined): JoinResult {
    if (!this.open) return 'closed';
    if (!username) return 'no_username';
    const key = username.toLowerCase();
    if (this.players.has(key)) return 'already';
    this.players.set(key, userId);
    return 'joined';
  }

  close(): void {
    this.open = false;
  }

  isOpen(): boolean {
    return this.open;
  }

  count(): number {
    return this.players.size;
  }

  has(username: string | undefined): boolean {
    return !!username && this.players.has(username.toLowerCase());
  }

  usernames(): string[] {
    return [...this.players.keys()];
  }

  entries(): Array<[string, number]> {
    return [...this.players.entries()];
  }
}

export function formatCountdown(msLeft: number): string {
  const s = Math.max(0, Math.ceil(msLeft / 1000));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}
