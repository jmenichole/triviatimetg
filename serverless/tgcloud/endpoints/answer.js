// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Mini App: one answer. The server times it; the first tap is the only tap.
import { EndpointError } from 'sdk';
import { deps } from '../lib/deps.js';
import { playerView, submitAnswer } from '../lib/engine.js';
import { answerToast } from '../lib/texts.js';

export default async function (input, ctx) {
  const gameId = Number(input?.gameId);
  const q = Number(input?.q);
  const option = Number(input?.option);
  if (![gameId, q, option].every(Number.isInteger)) throw new EndpointError('Bad answer.', { code: 'BAD_INPUT' });
  const code = await submitAnswer(deps, gameId, ctx.initData.user, q, option);
  return { ok: code === 'ok', code, message: answerToast(code, option), state: await playerView(deps, ctx.initData.user, gameId) };
}
