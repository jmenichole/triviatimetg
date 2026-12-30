// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Closes question q: reveal, eliminate (last one right), then next question or results.
import { deps } from '../lib/deps.js';
import { closeQuestion, failGame } from '../lib/engine.js';

export default async function ({ gameId, q }) {
  try {
    await closeQuestion(deps, gameId, q);
  } catch (e) {
    console.error('closeQuestion', gameId, q, e);
    await failGame(deps, gameId, 'closeQuestion threw').catch(() => undefined);
  }
}
