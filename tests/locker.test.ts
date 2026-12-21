// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Personal locker: a player's own coins, not a loan. Faucet drips come only from opted-in donations.
import { describe, expect, it } from 'vitest';
import { TriviaBot } from '../src/bot';
import { Settings } from '../src/config';
import { loadConfig } from '../src/config';
import { Store } from '../src/db';
import { confirmOutgoing, faucetAvailable, faucetPool, lockerOf, requestDraw, requestDrip, routeConfirmedTip } from '../src/locker';
import { loadQuestions } from '../src/questions';
import { tipLine } from '../src/texts';
import { parseTipCommand, parseTipConfirmation } from '../src/tipParser';

const settings: Settings = {
  entryPriceMicro: 250_000,
  minPotMicro: 1_000_000,
  cutBps: 0,
  autoStart: true,
  questionsPerRound: 10,
  questionMs: 15_000,
  payoutDecimals: 2,
  bigMinMicro: 50_000_000,
  bigCountdownMs: 600_000,
  bigSplitsBps: [10000],
  paidTopic: 'general',
};

const NOW = 1_700_000_000_000;
const DRIP = 100_000;

function tip(sender: string, amountMicro: number, extra: { tagged?: boolean; dadTagged?: boolean; lockerTagged?: boolean; faucetTagged?: boolean } = {}) {
  return { sender, recipient: 'vault', amountMicro, token: 'USDC', tagged: false, ...extra };
}

function credit(store: Store, sender: string, amountMicro: number, key: string, now = NOW) {
  return routeConfirmedTip(store, settings, tip(sender, amountMicro, { lockerTagged: true }), key, 'direct', now);
}

describe('locker credit', () => {
  it('credits a confirmed tip to the sender only', () => {
    const store = Store.open(':memory:');
    store.addBalance('bob', 250_000);
    const out = credit(store, 'alice', 1_000_000, 'c1');
    expect(out).toMatchObject({ dest: 'locker', outcome: { status: 'credit', sender: 'alice', amountMicro: 1_000_000, balanceMicro: 1_000_000 } });
    expect(lockerOf(store, 'alice').balanceMicro).toBe(1_000_000);
    expect(lockerOf(store, 'bob').balanceMicro).toBe(0);
    expect(store.balance('alice')).toBe(0);
    expect(store.balance('bob')).toBe(250_000);
    expect(faucetPool(store)).toBe(0);
    expect(credit(store, 'alice', 1_000_000, 'c1')).toMatchObject({ dest: 'locker', outcome: { status: 'duplicate' } });
    expect(lockerOf(store, 'alice').balanceMicro).toBe(1_000_000);
  });

  it('reads the sender from the wallet confirmation, and a later tip adds to that balance', () => {
    const parsed = parseTipConfirmation('@Alice tipped @vault 1.25 USDC #locker', {
      vaultUsername: 'vault',
      token: 'USDC',
      lockerTag: '#locker',
      faucetTag: '#faucet',
    });
    expect(parsed).toMatchObject({ sender: 'alice', recipient: 'vault', amountMicro: 1_250_000, lockerTagged: true, faucetTagged: false, tagged: false });
    const store = Store.open(':memory:');
    routeConfirmedTip(store, settings, parsed!, 'p1', 'direct', NOW);
    const again = parseTipConfirmation('@alice sent 0.50 USDC to @vault #locker', {
      vaultUsername: 'vault',
      token: 'USDC',
      lockerTag: '#locker',
      faucetTag: '#faucet',
    });
    routeConfirmedTip(store, settings, again!, 'p2', 'direct', NOW);
    expect(lockerOf(store, 'alice').balanceMicro).toBe(1_750_000);
    expect(lockerOf(store, 'vault').balanceMicro).toBe(0);
  });

  it('keeps an untagged tip and an Open Tab tip on the trivia ledger', () => {
    const store = Store.open(':memory:');
    const entry = routeConfirmedTip(store, settings, tip('alice', 250_000), 'e1', 'direct', NOW);
    expect(entry).toMatchObject({ dest: 'trivia', outcome: { status: 'entry', balanceMicro: 250_000 } });
    expect(lockerOf(store, 'alice').hasAccount).toBe(false);
    const sponsor = routeConfirmedTip(store, settings, tip('alice', 50_000_000, { tagged: true }), 's1', 'direct', NOW);
    expect(sponsor).toMatchObject({ dest: 'trivia', outcome: { status: 'sponsor' } });
    expect(store.poolBalance()).toBe(50_000_000);
    const dad = routeConfirmedTip(store, settings, tip('bea', 3_000_000, { dadTagged: true }), 'dad1', 'direct', NOW);
    expect(dad).toMatchObject({ dest: 'trivia', outcome: { status: 'dad_sponsor' } });
    expect(store.dadPoolBalance()).toBe(3_000_000);
    expect(lockerOf(store, 'alice').balanceMicro).toBe(0);
    expect(lockerOf(store, 'bea').hasAccount).toBe(false);
    expect(faucetPool(store)).toBe(0);
  });

  it('lets a pending Open Tab tag beat a pending locker tag on an untagged confirmation', () => {
    const store = Store.open(':memory:');
    store.addPendingTag('alice', 1_000_000, NOW, null, 'big');
    store.addPendingTag('alice', 1_000_000, NOW, null, 'locker');
    const out = routeConfirmedTip(store, settings, tip('alice', 1_000_000), 'mix', 'direct', NOW + 1_000);
    expect(out).toMatchObject({ dest: 'trivia', outcome: { status: 'sponsor' } });
    expect(store.poolBalance()).toBe(1_000_000);
    expect(lockerOf(store, 'alice').hasAccount).toBe(false);
  });

  it('uses a remembered #locker command when the confirmation text drops the tag', () => {
    const cmd = parseTipCommand('/tip 2 USDC @vault #locker', {
      vaultUsername: 'vault',
      token: 'USDC',
      lockerTag: '#locker',
      faucetTag: '#faucet',
    });
    expect(cmd).toMatchObject({ amountMicro: 2_000_000, lockerTagged: true, faucetTagged: false, tagged: false });
    const store = Store.open(':memory:');
    store.addPendingTag('alice', 2_000_000, NOW, null, 'locker');
    const out = routeConfirmedTip(store, settings, tip('alice', 2_000_000), 'm1', 'direct', NOW + 1_000);
    expect(out).toMatchObject({ dest: 'locker', outcome: { status: 'credit', balanceMicro: 2_000_000 } });
    expect(store.balance('alice')).toBe(0);
  });
});

describe('overpay', () => {
  it('adds a tip that is larger than a pending draw, instead of rejecting the extra', () => {
    const store = Store.open(':memory:');
    credit(store, 'alice', 1_000_000, 'o1');
    credit(store, 'bob', 5_000_000, 'o2');
    const draw = requestDraw(store, 'alice', 400_000, 'USDC');
    expect(draw).toMatchObject({ status: 'ok', amountMicro: 400_000 });
    const extra = credit(store, 'alice', 2_000_000, 'o3');
    expect(extra).toMatchObject({ dest: 'locker', outcome: { status: 'credit', amountMicro: 2_000_000, balanceMicro: 3_000_000 } });
    expect(lockerOf(store, 'alice')).toMatchObject({ balanceMicro: 3_000_000, reservedMicro: 400_000, availableMicro: 2_600_000 });
    expect(lockerOf(store, 'bob').balanceMicro).toBe(5_000_000);
    const settled = confirmOutgoing(store, 'Vault', { sender: 'vault', recipient: 'Alice', amountMicro: 400_000 }, 'pay-1');
    expect(settled).toMatchObject({ status: 'draw', username: 'alice', amountMicro: 400_000, balanceMicro: 2_600_000 });
    expect(lockerOf(store, 'alice').availableMicro).toBe(2_600_000);
    expect(lockerOf(store, 'bob').balanceMicro).toBe(5_000_000);
    expect(store.balance('alice')).toBe(0);
    expect(store.balance('bob')).toBe(0);
  });
});

describe('draw', () => {
  it('posts the same /tip line as a winner payout and reserves the amount', () => {
    const store = Store.open(':memory:');
    credit(store, 'alice', 1_000_000, 'd1');
    const draw = requestDraw(store, 'alice', 400_000, 'USDC');
    expect(draw).toMatchObject({ status: 'ok', username: 'alice', amountMicro: 400_000 });
    if (draw.status !== 'ok') throw new Error('expected draw');
    expect(draw.tipLine).toBe(tipLine('alice', 400_000, 'USDC'));
    expect(draw.tipLine).toBe('/tip 0.40 USDC @alice');
    expect(lockerOf(store, 'alice')).toMatchObject({ balanceMicro: 1_000_000, reservedMicro: 400_000, availableMicro: 600_000 });
  });

  it('rejects a draw above available balance and does not reserve it', () => {
    const store = Store.open(':memory:');
    credit(store, 'alice', 1_000_000, 'd2');
    credit(store, 'bob', 50_000, 'd3');
    expect(requestDraw(store, 'alice', 1_000_001, 'USDC')).toMatchObject({ status: 'over', availableMicro: 1_000_000 });
    expect(requestDraw(store, 'alice', 0, 'USDC')).toMatchObject({ status: 'amount' });
    expect(lockerOf(store, 'alice')).toMatchObject({ balanceMicro: 1_000_000, reservedMicro: 0, availableMicro: 1_000_000 });
    expect(lockerOf(store, 'bob').balanceMicro).toBe(50_000);
    expect(faucetPool(store)).toBe(0);
  });

  it('rejects a second draw while one is pending', () => {
    const store = Store.open(':memory:');
    credit(store, 'alice', 1_000_000, 'd4');
    expect(requestDraw(store, 'alice', 200_000, 'USDC').status).toBe('ok');
    expect(requestDraw(store, 'alice', 100_000, 'USDC')).toMatchObject({ status: 'pending', reservedMicro: 200_000 });
    expect(lockerOf(store, 'alice').reservedMicro).toBe(200_000);
    expect(requestDraw(store, 'bob', 100_000, 'USDC')).toMatchObject({ status: 'over', availableMicro: 0 });
    expect(lockerOf(store, 'alice').balanceMicro).toBe(1_000_000);
  });

  it('drops the balance only when the vault tip is confirmed, once', () => {
    const store = Store.open(':memory:');
    credit(store, 'alice', 1_000_000, 'd5');
    credit(store, 'bob', 250_000, 'd6');
    requestDraw(store, 'alice', 400_000, 'USDC');
    expect(confirmOutgoing(store, 'vault', { sender: 'vault', recipient: 'alice', amountMicro: 500_000 }, 'wrong')).toMatchObject({ status: 'none' });
    expect(lockerOf(store, 'alice').balanceMicro).toBe(1_000_000);
    expect(confirmOutgoing(store, 'vault', { sender: 'alice', recipient: 'alice', amountMicro: 400_000 }, 'not-vault')).toMatchObject({ status: 'none' });
    const settled = confirmOutgoing(store, 'vault', { sender: 'vault', recipient: 'alice', amountMicro: 400_000 }, 'ok');
    expect(settled).toMatchObject({ status: 'draw', balanceMicro: 600_000 });
    expect(confirmOutgoing(store, 'vault', { sender: 'vault', recipient: 'alice', amountMicro: 400_000 }, 'ok')).toMatchObject({ status: 'duplicate' });
    expect(lockerOf(store, 'alice')).toMatchObject({ balanceMicro: 600_000, reservedMicro: 0, availableMicro: 600_000 });
    expect(lockerOf(store, 'bob').balanceMicro).toBe(250_000);
    expect(store.pendingPayouts()).toEqual([]);
    expect(store.balance('alice')).toBe(0);
  });
});

describe('faucet', () => {
  it('takes an opted-in donation and leaves locker balances alone', () => {
    const store = Store.open(':memory:');
    credit(store, 'bob', 5_000_000, 'f0');
    const parsed = parseTipConfirmation('@carol tipped @vault 1.5 USDC #faucet', {
      vaultUsername: 'vault',
      token: 'USDC',
      lockerTag: '#locker',
      faucetTag: '#faucet',
    });
    expect(parsed).toMatchObject({ sender: 'carol', faucetTagged: true, lockerTagged: false });
    const out = routeConfirmedTip(store, settings, parsed!, 'f1', 'direct', NOW);
    expect(out).toMatchObject({ dest: 'faucet', outcome: { status: 'donation', sender: 'carol', amountMicro: 1_500_000, poolMicro: 1_500_000 } });
    expect(lockerOf(store, 'carol').hasAccount).toBe(false);
    expect(lockerOf(store, 'bob').balanceMicro).toBe(5_000_000);
    expect(store.balance('carol')).toBe(0);
    expect(store.balance('bob')).toBe(0);
    expect(faucetPool(store)).toBe(1_500_000);
    const personal = credit(store, 'carol', 700_000, 'f2');
    expect(personal).toMatchObject({ dest: 'locker' });
    expect(faucetPool(store)).toBe(1_500_000);
    expect(lockerOf(store, 'carol').balanceMicro).toBe(700_000);
  });

  it('remembers a #faucet command and does not treat it as a locker credit or an entry', () => {
    const cmd = parseTipCommand('/tip 0.25 USDC @vault #faucet', {
      vaultUsername: 'vault',
      token: 'USDC',
      lockerTag: '#locker',
      faucetTag: '#faucet',
    });
    expect(cmd).toMatchObject({ faucetTagged: true, lockerTagged: false, tagged: false, dadTagged: false });
    const store = Store.open(':memory:');
    store.addPendingTag('erin', 250_000, NOW, null, 'faucet');
    const out = routeConfirmedTip(store, settings, tip('erin', 250_000), 'f3', 'direct', NOW + 5_000);
    expect(out).toMatchObject({ dest: 'faucet', outcome: { status: 'donation', poolMicro: 250_000 } });
    expect(lockerOf(store, 'erin').hasAccount).toBe(false);
    expect(store.balance('erin')).toBe(0);
  });

  it('lets a rinsed locker claim one drip, then rejects until the locker is zero again', () => {
    const store = Store.open(':memory:');
    credit(store, 'alice', 1_000_000, 'r1');
    credit(store, 'bob', 9_000_000, 'r2');
    routeConfirmedTip(store, settings, tip('carol', 500_000, { faucetTagged: true }), 'r3', 'direct', NOW);
    requestDraw(store, 'alice', 1_000_000, 'USDC');
    confirmOutgoing(store, 'vault', { sender: 'vault', recipient: 'alice', amountMicro: 1_000_000 }, 'rinse');
    expect(lockerOf(store, 'alice')).toMatchObject({ balanceMicro: 0, availableMicro: 0, hasAccount: true });

    const claim = requestDrip(store, 'alice', 'USDC', DRIP);
    expect(claim).toMatchObject({ status: 'ok', username: 'alice', amountMicro: DRIP });
    if (claim.status !== 'ok') throw new Error('expected drip');
    expect(claim.tipLine).toBe(tipLine('alice', DRIP, 'USDC'));
    expect(faucetPool(store)).toBe(500_000);
    expect(faucetAvailable(store)).toBe(400_000);
    expect(lockerOf(store, 'alice').balanceMicro).toBe(0);
    expect(lockerOf(store, 'bob').balanceMicro).toBe(9_000_000);

    expect(requestDrip(store, 'alice', 'USDC', DRIP)).toMatchObject({ status: 'pending' });
    const settled = confirmOutgoing(store, 'vault', { sender: 'vault', recipient: 'alice', amountMicro: DRIP }, 'drip-1');
    expect(settled).toMatchObject({ status: 'drip', username: 'alice', amountMicro: DRIP, poolMicro: 400_000 });
    expect(lockerOf(store, 'alice').balanceMicro).toBe(0);
    expect(lockerOf(store, 'bob').balanceMicro).toBe(9_000_000);
    expect(store.balance('alice')).toBe(0);
    expect(store.balance('bob')).toBe(0);
    expect(faucetPool(store)).toBe(400_000);

    expect(requestDrip(store, 'alice', 'USDC', DRIP)).toMatchObject({ status: 'locked' });
    credit(store, 'alice', 200_000, 'r4');
    expect(requestDrip(store, 'alice', 'USDC', DRIP)).toMatchObject({ status: 'balance', availableMicro: 200_000 });
    requestDraw(store, 'alice', 200_000, 'USDC');
    confirmOutgoing(store, 'vault', { sender: 'vault', recipient: 'alice', amountMicro: 200_000 }, 'rinse-2');
    expect(requestDrip(store, 'alice', 'USDC', DRIP)).toMatchObject({ status: 'ok', amountMicro: DRIP });
    expect(lockerOf(store, 'bob').balanceMicro).toBe(9_000_000);
  });

  it('rejects a claim when the player still has a balance', () => {
    const store = Store.open(':memory:');
    credit(store, 'alice', 10_000, 'b1');
    routeConfirmedTip(store, settings, tip('donor', 1_000_000, { faucetTagged: true }), 'b2', 'direct', NOW);
    expect(requestDrip(store, 'alice', 'USDC', DRIP)).toMatchObject({ status: 'balance', availableMicro: 10_000 });
    expect(faucetPool(store)).toBe(1_000_000);
    expect(faucetAvailable(store)).toBe(1_000_000);
    expect(lockerOf(store, 'alice').balanceMicro).toBe(10_000);
  });

  it('rejects a claim when the pool is empty or too small, and never pulls locker coins', () => {
    const store = Store.open(':memory:');
    credit(store, 'alice', 1_000_000, 'e1');
    credit(store, 'bob', 4_000_000, 'e2');
    requestDraw(store, 'alice', 1_000_000, 'USDC');
    confirmOutgoing(store, 'vault', { sender: 'vault', recipient: 'alice', amountMicro: 1_000_000 }, 'e3');
    expect(requestDrip(store, 'alice', 'USDC', DRIP)).toMatchObject({ status: 'empty' });
    expect(lockerOf(store, 'bob').balanceMicro).toBe(4_000_000);
    expect(faucetPool(store)).toBe(0);
    routeConfirmedTip(store, settings, tip('donor', 50_000, { faucetTagged: true }), 'e4', 'direct', NOW);
    expect(requestDrip(store, 'alice', 'USDC', DRIP)).toMatchObject({ status: 'short', poolAvailableMicro: 50_000, dripMicro: DRIP });
    expect(faucetPool(store)).toBe(50_000);
    expect(lockerOf(store, 'alice').balanceMicro).toBe(0);
    expect(lockerOf(store, 'bob').balanceMicro).toBe(4_000_000);
    expect(store.balance('bob')).toBe(0);
  });

  it('rejects a player who has never had a locker', () => {
    const store = Store.open(':memory:');
    routeConfirmedTip(store, settings, tip('donor', 1_000_000, { faucetTagged: true }), 'n1', 'direct', NOW);
    expect(requestDrip(store, 'newbie', 'USDC', DRIP)).toMatchObject({ status: 'no_locker' });
    expect(faucetPool(store)).toBe(1_000_000);
  });
});

describe('locker commands stay private', () => {
  const ADMIN = 7;
  const PLAYER = 8;
  const OTHER = 9;
  const GROUP = -100123;

  function setup() {
    const config = loadConfig({
      BOT_TOKEN: '1:test',
      ADMIN_IDS: String(ADMIN),
      VAULT_USERNAME: 'vault',
      GROUP_CHAT_ID: String(GROUP),
      CCTIP_BOT_USERNAME: 'cctip_bot',
    });
    const store = Store.open(':memory:');
    const tb = new TriviaBot(config, store, loadQuestions('data/questions.json'));
    const calls: { method: string; payload: Record<string, unknown> }[] = [];
    tb.bot.botInfo = { id: 1, is_bot: true, first_name: 'Degen Arena', username: 'arena_bot' } as never;
    tb.bot.api.config.use(async (_prev, method, payload) => {
      calls.push({ method, payload: payload as Record<string, unknown> });
      const result = method === 'sendMessage' ? { message_id: calls.length, date: 0, chat: { id: GROUP, type: 'supergroup' } } : true;
      return { ok: true, result } as never;
    });
    let updateId = 0;
    const groupChat = { id: GROUP, type: 'supergroup' as const, title: 'Arena' };
    const wallet = async (text: string, date: number) => {
      await tb.bot.handleUpdate({
        update_id: ++updateId,
        message: {
          message_id: 5000 + updateId,
          date,
          chat: groupChat,
          from: { id: 99, is_bot: true, first_name: 'Cwallet', username: 'cctip_bot' },
          text,
        },
      } as never);
    };
    const say = async (userId: number, text: string, inGroup = true) => {
      const entities = text.startsWith('/') ? [{ type: 'bot_command', offset: 0, length: text.split(' ')[0].length }] : undefined;
      await tb.bot.handleUpdate({
        update_id: ++updateId,
        message: {
          message_id: 1000 + updateId,
          date: 10 + updateId,
          chat: inGroup ? groupChat : { id: userId, type: 'private', first_name: 'U' },
          from: { id: userId, is_bot: false, first_name: 'U', username: `user${userId}` },
          text,
          entities,
        },
      } as never);
    };
    const sent = () => calls.filter((c) => c.method === 'sendMessage').map((c) => ({ chatId: c.payload.chat_id, text: String(c.payload.text ?? '') }));
    const groupTexts = () => sent().filter((m) => m.chatId === GROUP).map((m) => m.text);
    return { tb, store, wallet, say, sent, groupTexts };
  }

  it('hides the balance in the trivia group and draws only in private', async () => {
    const t = setup();
    await t.wallet('@user8 tipped @vault 1.00 USDC #locker', 100);
    expect(lockerOf(t.store, 'user8').balanceMicro).toBe(1_000_000);
    expect(t.store.balance('user8')).toBe(0);
    expect(t.groupTexts().join('\n')).not.toContain('1.00');
    await t.say(PLAYER, '/locker');
    expect(t.sent().at(-1)?.text).toContain('private chat');
    expect(t.sent().at(-1)?.text).not.toContain('1.00');
    await t.say(PLAYER, '/draw 0.40');
    expect(lockerOf(t.store, 'user8').availableMicro).toBe(1_000_000);
    await t.say(PLAYER, '/locker', false);
    expect(t.sent().at(-1)?.text).toContain('1.00 USDC');
    expect(t.sent().at(-1)?.text.toLowerCase()).toContain('not a loan');
    expect(t.sent().at(-1)?.chatId).toBe(PLAYER);
    await t.say(PLAYER, '/draw 0.40', false);
    expect(t.sent().at(-1)?.text).toContain('/tip 0.40 USDC @user8');
    expect(t.sent().at(-1)?.chatId).toBe(PLAYER);
    expect(t.groupTexts().join('\n')).not.toContain('/tip 0.40');
    expect(lockerOf(t.store, 'user8').availableMicro).toBe(600_000);
    await t.say(OTHER, '/draw 0.10', false);
    expect(lockerOf(t.store, 'user8').balanceMicro).toBe(1_000_000);
    await t.wallet('@vault tipped @user8 0.40 USDC', 101);
    expect(lockerOf(t.store, 'user8').balanceMicro).toBe(600_000);
    expect(t.groupTexts().join('\n')).not.toContain('0.60');
    expect(t.store.balance('user8')).toBe(0);
    expect(t.store.balance('user9')).toBe(0);
  });

  it('treats a plain tip in private as that sender locker deposit', async () => {
    const t = setup();
    await t.tb.bot.handleUpdate({
      update_id: 50,
      message: {
        message_id: 50,
        date: 300,
        chat: { id: PLAYER, type: 'private', first_name: 'U' },
        from: { id: 99, is_bot: true, first_name: 'Cwallet', username: 'cctip_bot' },
        text: '@user8 tipped @vault 2 USDC',
      },
    } as never);
    expect(lockerOf(t.store, 'user8').balanceMicro).toBe(2_000_000);
    expect(t.store.balance('user8')).toBe(0);
    expect(t.groupTexts().join('\n')).not.toContain('2.00');
  });

  it('does not turn a normal locker tip or a trivia entry into a faucet donation', async () => {
    const t = setup();
    await t.wallet('@user8 tipped @vault 0.25 USDC', 200);
    expect(t.store.balance('user8')).toBe(250_000);
    expect(lockerOf(t.store, 'user8').hasAccount).toBe(false);
    expect(faucetPool(t.store)).toBe(0);
    await t.wallet('@user9 tipped @vault 0.80 USDC #faucet', 201);
    expect(faucetPool(t.store)).toBe(800_000);
    expect(lockerOf(t.store, 'user9').hasAccount).toBe(false);
    expect(t.store.balance('user9')).toBe(0);
    expect(t.store.balance('user8')).toBe(250_000);
  });
});
