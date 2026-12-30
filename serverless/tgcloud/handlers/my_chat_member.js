// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Added to a group: adopt it as the game group if none is set and the person who added the bot is
// the owner (or a saved admin). Any other group gets a polite no.

import { api } from 'sdk';
import { BRAND_NAME } from '../lib/brand.js';
import { deps } from '../lib/deps.js';
import { settings } from '../lib/engine.js';
import { PLAYER_COMMANDS, ADMIN_COMMANDS } from '../lib/commands.js';

export default async function (update) {
  const chat = update.chat;
  if (chat.type !== 'group' && chat.type !== 'supergroup') return;
  const now = update.new_chat_member?.status;
  if (now !== 'member' && now !== 'administrator') return;
  const s = await settings(deps);
  const group = await deps.store.getGroup();
  if (group && Number(group) === Number(chat.id)) return;
  const by = update.from;
  const owner = String(by?.username ?? '').toLowerCase() === String(s.ownerUsername).toLowerCase() || s.adminIds.map(Number).includes(Number(by?.id));
  if (group || !owner) {
    await api.sendMessage({ chat_id: chat.id, text: `${BRAND_NAME} runs in one group only. This is not it.` }).catch(() => undefined);
    return;
  }
  await deps.store.setGroup(chat.id);
  await api.setMyCommands({ commands: PLAYER_COMMANDS }).catch(() => undefined);
  await api.setMyCommands({ commands: ADMIN_COMMANDS, scope: { type: 'chat_administrators', chat_id: chat.id } }).catch(() => undefined);
  const tip = now === 'administrator' ? '' : '\nMake me an admin so I can pin lobbies.';
  await api.sendMessage({ chat_id: chat.id, text: `${BRAND_NAME} is set up here. /rules for how it works.${tip}` }).catch(() => undefined);
}
