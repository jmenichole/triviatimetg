// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Mini App: what this player may see right now. Never includes an open question's answer.
import { deps } from '../lib/deps.js';
import { playerView } from '../lib/engine.js';

export default async function (input, ctx) {
  const user = ctx.initData.user;
  const hint = /^g(\d+)$/.exec(String(input?.startParam ?? ctx.initData.start_param ?? ''));
  return await playerView(deps, user, hint ? Number(hint[1]) : null);
}
