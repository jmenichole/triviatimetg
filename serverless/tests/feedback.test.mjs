// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// /feedback: inline text or a DM prompt, forwarded to the bot admins by DM only, 3 per hour per user.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as E from '../tgcloud/lib/engine.js';
import { handleCommand } from '../tgcloud/lib/commands.js';
import { FEEDBACK_LIMIT, FEEDBACK_PROMPT, FEEDBACK_THANKS } from '../tgcloud/lib/texts.js';
import { harness, user } from './harness.mjs';

const GROUP = -1001;
const ADMIN = 900;
const gmsg = (from, text) => ({ message_id: 1, date: 1, chat: { id: GROUP, type: 'supergroup' }, from, text });
const dmsg = (from, text) => ({ message_id: 1, date: 1, chat: { id: from.id, type: 'private' }, from, text });

async function setup() {
  const h = harness({ admins: [ADMIN] });
  await h.store.setGroup(GROUP);
  return h;
}

test('/feedback TEXT: admins get it by DM, the player gets "Got it. Thanks.", and it is stored', async () => {
  const h = await setup();
  const ann = user(11, 'ann');
  await handleCommand(h.deps, gmsg(ann, '/feedback timer <feels> short'));
  assert.equal(h.api.sent(GROUP).pop(), FEEDBACK_THANKS);
  assert.equal(FEEDBACK_THANKS, 'Got it. Thanks.');
  const admin = h.api.sent(ADMIN).pop();
  assert.match(admin, /Feedback<\/b> from @ann/);
  assert.match(admin, /timer &lt;feels&gt; short/);
  assert.deepEqual(h.store._st.feedback.map((f) => [f.userId, f.text]), [[11, 'timer <feels> short']]);
});

test('/feedback alone: in DM it prompts and takes the next message; in the group it hands over a DM button', async () => {
  const h = await setup();
  const ann = user(11, 'ann');
  await handleCommand(h.deps, gmsg(ann, '/feedback'));
  const g = h.api.calls.filter((c) => c.method === 'sendMessage' && c.params.chat_id === GROUP).pop().params;
  assert.deepEqual(g.reply_markup.inline_keyboard[0][0], { text: 'Feedback', url: 'https://t.me/tilt_test_bot?start=feedback' });
  await handleCommand(h.deps, dmsg(ann, '/start feedback'));
  assert.equal(h.api.sent(11).pop(), FEEDBACK_PROMPT);
  assert.equal(await E.feedbackReply(h.deps, dmsg(ann, '/rules')), null, 'commands are not feedback');
  assert.equal(await E.feedbackReply(h.deps, dmsg(ann, 'add a crypto topic')), FEEDBACK_THANKS);
  assert.match(h.api.sent(ADMIN).pop(), /add a crypto topic/);
  assert.equal(await E.feedbackReply(h.deps, dmsg(ann, 'just chatting now')), null, 'only the one message after the prompt');
});

test('rate limit: 3 per hour per user, then a short no; the window resets; nothing ever posts in the group', async () => {
  const h = await setup();
  const ann = user(11, 'ann');
  for (let i = 0; i < 3; i++) assert.equal(await E.submitFeedback(h.deps, ann, `idea ${i}`), FEEDBACK_THANKS);
  assert.equal(await E.submitFeedback(h.deps, ann, 'idea 4'), FEEDBACK_LIMIT);
  assert.equal(await E.submitFeedback(h.deps, user(12, 'bo'), 'mine'), FEEDBACK_THANKS);
  h.clock.advance(3600_000 + 1);
  assert.equal(await E.submitFeedback(h.deps, ann, 'idea 5'), FEEDBACK_THANKS);
  assert.equal(h.store._st.feedback.length, 5);
  const h2 = harness({ admins: [] });
  await h2.store.setGroup(GROUP);
  await E.submitFeedback(h2.deps, ann, 'no admins reachable');
  assert.equal(h2.api.sent(GROUP).length, 0);
});
