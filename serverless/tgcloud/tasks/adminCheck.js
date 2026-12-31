// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// No admin answered the "online to pay winners?" check in time: tell the sponsor, charge nothing.
import { deps } from '../lib/deps.js';
import { adminCheckTimeout } from '../lib/engine.js';

export default async function ({ gameId }) {
  try {
    await adminCheckTimeout(deps, gameId);
  } catch (e) {
    console.error('adminCheck', gameId, e);
  }
}
