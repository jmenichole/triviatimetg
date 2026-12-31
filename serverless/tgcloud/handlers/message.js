// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Every message: commands, and forwarded Cwallet confirmations (bots cannot see other bots'
// messages, so players forward the Cwallet "tipped" confirmation to the bot).

import { api } from 'sdk';
import { handleCommand } from '../lib/commands.js';
import { deps } from '../lib/deps.js';
import { feedbackReply, handleWalletMessage, sponsorTypedAmount, walletHintFor } from '../lib/engine.js';
import { maybeHelp } from '../lib/helper.js';

export default async function (message) {
  if (!message?.from || message.from.is_bot) return;
  const text = message.text ?? message.caption ?? '';
  if (!text) return;

  const walletReply = await handleWalletMessage(deps, message);
  if (walletReply !== null) {
    await api.sendMessage({ chat_id: message.chat.id, text: walletReply, parse_mode: 'HTML', reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true } }).catch(() => undefined);
    return;
  }
  if (text.startsWith('/')) {
    await handleCommand(deps, message);
    return;
  }
  // DM only: the message after a /feedback prompt is the feedback.
  const fb = await feedbackReply(deps, message);
  if (fb) {
    await api.sendMessage({ chat_id: message.chat.id, text: fb, parse_mode: 'HTML' }).catch(() => undefined);
    return;
  }
  // DM only: a number typed during sponsor setup is the prize amount.
  if (await sponsorTypedAmount(deps, message)) return;
  // Group only: a player who sounds lost about the bot gets one short threaded answer (lib/helper.js).
  if (await maybeHelp(deps, message).catch((e) => { console.warn('helper failed', e?.message); return null; })) return;
  // DM only: a forward or a pasted confirmation I can't trust gets told what to do instead of silence.
  const hint = await walletHintFor(deps, message);
  if (hint) await api.sendMessage({ chat_id: message.chat.id, text: hint, parse_mode: 'HTML' }).catch(() => undefined);
}
