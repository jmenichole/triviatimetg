// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Every minute (tgcloud.jsonc schedule): recover missed lobby timers, refund stalled games,
// expire stale drafts, open the next queued game.
import { deps } from '../lib/deps.js';
import { sweep } from '../lib/engine.js';

export default async function () {
  await sweep(deps);
}
