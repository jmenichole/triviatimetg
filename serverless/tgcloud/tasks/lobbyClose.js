// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Lobby timer ran out: start the game, or cancel and refund if under the player minimum.
import { deps } from '../lib/deps.js';
import { closeLobby, failGame } from '../lib/engine.js';

export default async function ({ gameId }) {
  try {
    await closeLobby(deps, gameId);
  } catch (e) {
    console.error('lobbyClose', gameId, e);
    await failGame(deps, gameId, 'lobbyClose threw').catch(() => undefined);
  }
}
