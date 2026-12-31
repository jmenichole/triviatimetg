// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Test doubles: an in-memory store with the same methods as tgcloud/lib/store.js, a fake Bot API
// that records calls, a manual task queue, and a clock we move by hand.

export function memStore(clock) {
  const st = { settings: {}, group: null, welcome: null, users: new Map(), tips: new Set(), games: new Map(), players: [], answers: [], payouts: [], ids: { game: 0, player: 0, payout: 0 } };
  const clone = (x) => (x === null || x === undefined ? x : JSON.parse(JSON.stringify(x)));
  return {
    _st: st,
    async getSettings() { return clone(st.settings); },
    async saveSettings(p) { st.settings = { ...st.settings, ...p }; return clone(st.settings); },
    async getGroup() { return st.group; },
    async setGroup(id) { st.group = id; },
    async getWelcome() { return clone(st.welcome); },
    async cooldownActive(key) { const until = st.cooldowns?.get(key); return until !== undefined && until > clock.now(); },
    async claimCooldown(key, seconds) {
      st.cooldowns ??= new Map();
      const until = st.cooldowns.get(key);
      if (until !== undefined && until > clock.now()) return false;
      st.cooldowns.set(key, clock.now() + seconds * 1000);
      return true;
    },
    async setWelcome(ref) { st.welcome = clone(ref); },
    async getLastFinished() { return clone(st.lastFinished ?? null); },
    async setLastFinished(ref) { st.lastFinished = clone(ref); },
    async upsertUser({ id, username, name }) {
      const u = st.users.get(id) ?? { id, balanceMicro: 0 };
      st.users.set(id, { ...u, username, name, updatedAt: clock.now() });
    },
    async getUser(id) { return clone(st.users.get(id) ?? null); },
    async getUserByUsername(n) { return clone([...st.users.values()].find((u) => u.username === String(n).replace(/^@/, '').toLowerCase()) ?? null); },
    async getSeenQuestions(chatId, topic) { return clone((st.seen ??= new Map()).get(`${chatId}:${topic}`) ?? []); },
    async setSeenQuestions(chatId, topic, ids) { (st.seen ??= new Map()).set(`${chatId}:${topic}`, clone(ids)); },
    async getPot() { return st.pot ?? 0; },
    async addPot(d) { st.pot = (st.pot ?? 0) + d; return st.pot; },
    async saveFeedback(e) { (st.feedback ??= []).push(clone(e)); },
    async countFeedback(userId, windowSeconds) {
      st.fbCount ??= new Map();
      const cur = st.fbCount.get(userId);
      const live = cur && cur.until > clock.now() ? cur : { n: 0, until: clock.now() + windowSeconds * 1000 };
      live.n++;
      st.fbCount.set(userId, live);
      return live.n;
    },
    async setFeedbackWait(userId, seconds) { (st.fbWait ??= new Map()).set(userId, clock.now() + seconds * 1000); },
    async takeFeedbackWait(userId) {
      const until = st.fbWait?.get(userId);
      st.fbWait?.delete(userId);
      return until !== undefined && until > clock.now();
    },
    async recordTip(key) { if (st.tips.has(key)) return false; st.tips.add(key); return true; },
    async createGame(f) {
      const id = ++st.ids.game;
      const g = { id, currentQ: -1, phase: '', applyCut: true, ...clone(f), createdAt: clock.now(), updatedAt: clock.now() };
      st.games.set(id, g);
      return clone(g);
    },
    async getGame(id) { return clone(st.games.get(Number(id)) ?? null); },
    async updateGame(id, patch, expect = {}) {
      const g = st.games.get(Number(id));
      if (!g) return false;
      for (const [k, v] of Object.entries(expect)) if (g[k] !== v) return false;
      Object.assign(g, clone(patch), { updatedAt: clock.now() });
      return true;
    },
    async findGames({ status }) { return clone([...st.games.values()].filter((g) => status.includes(g.status))); },
    async addPlayer(gameId, p) {
      if (st.players.some((x) => x.gameId === gameId && x.userId === p.userId)) return false;
      st.players.push({ id: ++st.ids.player, gameId, alive: true, outAtQ: null, ...p });
      return true;
    },
    async listPlayers(gameId) { return clone(st.players.filter((p) => p.gameId === Number(gameId))); },
    async getPlayer(gameId, userId) { return clone(st.players.find((p) => p.gameId === Number(gameId) && p.userId === Number(userId)) ?? null); },
    async eliminate(gameId, ids, q) {
      for (const p of st.players) if (p.gameId === Number(gameId) && ids.map(Number).includes(p.userId)) Object.assign(p, { alive: false, outAtQ: q });
    },
    async addAnswer(a) {
      if (st.answers.some((x) => x.gameId === a.gameId && x.userId === a.userId && x.qIndex === a.qIndex)) return false;
      st.answers.push({ ...a });
      return true;
    },
    async hasAnswer(g, u, q) { return st.answers.some((x) => x.gameId === Number(g) && x.userId === Number(u) && x.qIndex === q); },
    async listAnswers(gameId) { return clone(st.answers.filter((a) => a.gameId === Number(gameId))); },
    async addPayouts(list) {
      const out = list.map((p) => ({ id: ++st.ids.payout, status: 'pending', createdAt: clock.now(), paidAt: null, ...p }));
      st.payouts.push(...out);
      return clone(out);
    },
    async listPayouts({ gameId, status } = {}) {
      return clone(st.payouts.filter((p) => (gameId === undefined || p.gameId === Number(gameId)) && (!status || p.status === status)));
    },
    async markPayoutPaid(id) {
      const p = st.payouts.find((x) => x.id === Number(id) && x.status === 'pending');
      if (!p) return null;
      p.status = 'paid';
      p.paidAt = clock.now();
      return clone(p);
    },
  };
}

export function fakeApi({ admins = [], noDm = [], groupUsername = null } = {}) {
  const calls = [];
  let msgId = 100;
  const handler = {
    get(_t, method) {
      if (method === 'calls') return calls;
      if (method === 'sent') return (chatId) => calls.filter((c) => c.method === 'sendMessage' && (chatId === undefined || c.params.chat_id === chatId)).map((c) => c.params.text);
      return async (params) => {
        calls.push({ method, params });
        if (method === 'sendMessage' && noDm.includes(params.chat_id)) {
          const e = new Error('Forbidden: bot can\'t initiate conversation with a user');
          e.code = 403;
          e.description = e.message;
          throw e;
        }
        if (method === 'getChat') return { id: params.chat_id, type: 'supergroup', username: groupUsername ?? undefined };
        if (method === 'sendMessage') return { message_id: ++msgId, chat: { id: params.chat_id } };
        if (method === 'getChatMember') return { status: admins.includes(params.user_id) ? 'administrator' : 'member' };
        if (method === 'getChatAdministrators') return admins.map((id) => ({ status: 'administrator', user: { id, is_bot: false } }));
        if (method === 'getMe') return { id: 1, username: 'tilt_test_bot', is_bot: true };
        return true;
      };
    },
  };
  return new Proxy({}, handler);
}

export function harness(opts = {}) {
  let t = opts.start ?? 1_800_000_000_000;
  const clock = { now: () => t, advance: (ms) => { t += ms; } };
  const queue = [];
  const store = memStore(clock);
  const api = fakeApi(opts);
  const tasks = { enqueue: async (name, input, o = {}) => { queue.push({ name, input, runAt: t + (o.delay ?? 0) * 1000 }); } };
  const deps = { store, api, tasks, now: clock.now, botUsername: async () => 'tilt_test_bot', rand: (n) => 0 };
  return { deps, store, api, clock, queue };
}

/** Run every due task in time order, moving the clock to each one. `beforeTask` can answer questions. */
export async function drain(h, runners, { beforeTask, maxSteps = 500 } = {}) {
  for (let i = 0; i < maxSteps && h.queue.length; i++) {
    h.queue.sort((a, b) => a.runAt - b.runAt);
    const job = h.queue.shift();
    if (job.runAt > h.clock.now()) h.clock.advance(job.runAt - h.clock.now());
    if (beforeTask) await beforeTask(job);
    await runners[job.name](h.deps, job.input);
  }
}

export const user = (id, username, extra = {}) => ({ id, username, first_name: username, is_bot: false, ...extra });
