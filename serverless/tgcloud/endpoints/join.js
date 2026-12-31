// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Mini App: take a seat in the lobby. Same checks as the Join button.
import { EndpointError } from 'sdk';
import { deps } from '../lib/deps.js';
import { joinGame, playerView } from '../lib/engine.js';

export default async function (input, ctx) {
  const gameId = Number(input?.gameId);
  if (!Number.isInteger(gameId) || gameId <= 0) throw new EndpointError('Which game?', { code: 'BAD_GAME' });
  const r = await joinGame(deps, gameId, ctx.initData.user);
  return { ok: r.code === 'ok' || r.code === 'already', code: r.code, message: r.text, state: await playerView(deps, ctx.initData.user, gameId) };
}
