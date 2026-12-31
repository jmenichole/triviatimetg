// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Opens question q and queues its close. The runtime has no timers, so every wait is a task.
import { deps } from '../lib/deps.js';
import { failGame, openQuestion } from '../lib/engine.js';

export default async function ({ gameId, q }) {
  try {
    await openQuestion(deps, gameId, q);
  } catch (e) {
    console.error('openQuestion', gameId, q, e);
    await failGame(deps, gameId, 'openQuestion threw').catch(() => undefined);
  }
}
