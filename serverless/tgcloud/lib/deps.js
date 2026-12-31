// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Wires the engine to the platform. The only lib module (with store.js) that imports 'sdk'.

import { api, cache, tasks } from 'sdk';
import { store } from './store.js';

async function botUsername() {
  let name = null;
  try {
    name = await cache.get('bot:username');
  } catch {
    /* cache can miss */
  }
  if (!name) {
    const me = await api.getMe();
    name = me.username;
    try {
      await cache.set('bot:username', name, { ttl: 86400 });
    } catch {
      /* fine */
    }
  }
  return name;
}

export const deps = { store, api, tasks, now: () => Date.now(), botUsername };
