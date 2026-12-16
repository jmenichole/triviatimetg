// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Degen Arena Mini App client. Polls the server for state; the server owns all timing and scoring.
// Home screen (game cards) whenever you are not in a running game; game screens take over when you are.
(function () {
  'use strict';
  var tg = window.Telegram && window.Telegram.WebApp;
  var LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
  var $ = function (id) { return document.getElementById(id); };

  var initData = tg ? tg.initData : '';
  var state = null;
  var receivedAt = 0;
  var pollTimer = null;
  var tickTimer = null;
  var sending = false;
  var renderedKey = '';
  var FOOT_GAME = 'Most correct wins. Fastest breaks ties. Skill, not luck.';
  // Home screen state. homeForced: the player tapped Home while in a game; cleared by Open game / Join or a new game.
  var home = null;
  var homeAt = 0;
  var homeJson = '';
  var homeTimer = null;
  var homeForced = false;
  var gameKey = '';
  var cardNotes = {};

  if (tg) {
    tg.ready();
    try { tg.expand(); } catch (e) { /* older clients */ }
    try { tg.setHeaderColor && tg.setHeaderColor('bg_color'); } catch (e) { /* optional */ }
  }

  function show(id, on) { $(id).classList.toggle('hidden', !on); }

  function status(title, sub) {
    show('status', true);
    show('play', false);
    show('home', false);
    $('status-title').textContent = title;
    $('status-sub').textContent = sub || '';
  }

  function haptic(kind) {
    try {
      if (!tg || !tg.HapticFeedback) return;
      if (kind === 'tap') tg.HapticFeedback.impactOccurred('light');
      else tg.HapticFeedback.notificationOccurred(kind);
    } catch (e) { /* optional */ }
  }

  function api(path, opts) {
    opts = opts || {};
    return fetch(path, {
      method: opts.method || 'GET',
      headers: Object.assign({ Authorization: 'tma ' + initData }, opts.body ? { 'Content-Type': 'application/json' } : {}),
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      cache: 'no-store',
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, body: j }; });
    });
  }

  function schedule(ms) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, Math.max(150, ms));
  }

  function poll() {
    api('/api/state').then(function (r) {
      if (r.status === 401) {
        status('Session expired', 'Close and reopen Degen Arena from Telegram.');
        return;
      }
      apply(r.body);
    }).catch(function () {
      schedule(2000);
    });
  }

  function apply(s) {
    state = s;
    receivedAt = Date.now();
    render();
    if (s && s.dad) return schedule(1000);
    var g = s && s.game;
    if (!g) return schedule(s && s.upcoming ? 5000 : 4000);
    // Fetch right when the server says the next question opens; otherwise ~1/s.
    if (g.nextInMs !== null && g.nextInMs !== undefined) return schedule(Math.min(g.nextInMs + 60, 1000));
    if (g.phase === 'question' && g.msLeft !== null) return schedule(Math.min(g.msLeft + 80, 1000));
    schedule(1000);
  }

  function msLeftNow() {
    var g = state && state.game;
    if (!g || g.msLeft === null) return 0;
    return Math.max(0, g.msLeft - (Date.now() - receivedAt));
  }

  function fmtCountdown(ms) {
    var secs = Math.max(0, Math.ceil(ms / 1000));
    var m = Math.floor(secs / 60);
    var r = secs % 60;
    return m + ':' + (r < 10 ? '0' : '') + r;
  }

  function tickHome() {
    var els = document.querySelectorAll('[data-countdown]');
    for (var i = 0; i < els.length; i++) {
      var left = Number(els[i].dataset.countdown) - (Date.now() - homeAt);
      els[i].textContent = 'Starts in ' + fmtCountdown(left);
    }
  }

  function tick() {
    if (!$('home').classList.contains('hidden')) tickHome();
    var d = state && state.dad;
    if (d && d.msLeft !== null) $('dad-timer').textContent = String(Math.ceil(Math.max(0, d.msLeft - (Date.now() - receivedAt)) / 1000));
    var g = state && state.game;
    if (!g) return;
    if (g.phase === 'question') {
      var left = msLeftNow();
      var secs = Math.ceil(left / 1000);
      $('timer').textContent = String(secs);
      $('timer').classList.toggle('low', secs <= 5);
      $('bar-fill').style.width = (100 * left / g.timerMs).toFixed(1) + '%';
      if (left <= 0) lockOptions();
    } else if (g.phase === 'lobby' || g.phase === 'reveal') {
      var next = Math.max(0, (g.nextInMs || 0) - (Date.now() - receivedAt));
      if (g.phase === 'lobby') $('status-sub').textContent = 'First question in ' + Math.ceil(next / 1000) + 's';
    }
  }

  function lockOptions() {
    var btns = $('options').querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) btns[i].disabled = true;
  }

  // ---- Degens Against Decency: your hand lives here; the server decides everything ----
  var dadKey = '';

  function dadBtn(label, text, onTap) {
    var b = document.createElement('button');
    b.className = 'opt';
    b.type = 'button';
    var l = document.createElement('span'); l.className = 'letter'; l.textContent = label;
    var t = document.createElement('span'); t.className = 'label'; t.textContent = text;
    b.appendChild(l); b.appendChild(t);
    b.addEventListener('click', onTap);
    return b;
  }

  function dadSend(path, body) {
    if (sending) return;
    sending = true;
    haptic('tap');
    api(path, { method: 'POST', body: body }).then(function (r) {
      sending = false;
      haptic(r.body && r.body.ok ? 'success' : 'error');
      if (r.body && r.body.state) apply(r.body.state); else poll();
      if (r.body && r.body.message) $('dad-note').textContent = r.body.message;
    }).catch(function () {
      sending = false;
      $('dad-note').textContent = 'Network hiccup. Tap again.';
      poll();
    });
  }

  function renderDad(d) {
    show('status', false);
    show('play', false);
    show('dad', true);
    $('round-title').textContent = 'Degens Against Decency';
    $('my-score').textContent = '0';
    d.scores.forEach(function (x) { if (state.me && x.username === state.me.username) $('my-score').textContent = String(x.score); });
    $('dad-round').textContent = d.phase === 'lobby' ? 'Lobby' : 'Round ' + d.round + ' · first to ' + d.target;
    $('dad-prompt').textContent = d.phase === 'lobby' ? 'Degens Against Decency' : (d.prompt || '');
    var left = d.msLeft === null ? null : Math.max(0, d.msLeft - (Date.now() - receivedAt));
    $('dad-timer').textContent = left === null ? '' : String(Math.ceil(left / 1000));
    show('dad-join', !!d.canJoin);
    var note = d.note;
    if (d.phase === 'lobby') note += ' Free to play. ' + d.players + ' in.';
    if (d.phase === 'submitting') note += ' ' + d.submitted + ' of ' + d.expected + ' in.';
    if (d.phase === 'judging' && d.isJudge) note = 'Pick the funniest. No names, no bias.';
    if (d.last && d.phase === 'between') note = d.last.winner ? 'Winner: ' + d.last.text + ' (@' + d.last.winner + ')' : (d.last.skipped === 'judge_timeout' ? 'Judge went AFK. Nobody scored.' : 'Nobody played. Next round.');
    if (!$('dad-note').dataset.hold) $('dad-note').textContent = note;
    var key = [d.gameId, d.round, d.phase, d.isJudge, d.mySubmission, d.hand.map(function (c) { return c.id; }).join(','), d.entries.length].join('|');
    if (key !== dadKey) {
      dadKey = key;
      var box = $('dad-cards');
      box.innerHTML = '';
      if (d.phase === 'judging') {
        d.entries.forEach(function (text, i) {
          var b = dadBtn(String(i + 1), text, function () { dadSend('/api/dad/pick', { gameId: d.gameId, round: d.round, entry: i }); });
          b.classList.add('entry');
          b.disabled = !d.isJudge;
          box.appendChild(b);
        });
      } else if (d.phase === 'submitting' && !d.isJudge) {
        d.hand.forEach(function (c, i) {
          var b = dadBtn(String(i + 1), c.text, function () { dadSend('/api/dad/play', { gameId: d.gameId, round: d.round, cardId: c.id }); });
          b.disabled = !!d.mySubmission;
          if (d.mySubmission === c.text) b.classList.add('picked');
          box.appendChild(b);
        });
      }
    }
    $('dad-scores').textContent = d.phase === 'lobby' ? '' : d.scores.map(function (x) { return '@' + x.username + ' ' + x.score; }).join('   ');
  }

  // ---- Home screen: one card per game. Copy comes from the server (/api/home); this only draws it. ----
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }

  function loadHome() {
    return api('/api/home').then(function (r) {
      if (r.status === 401) { stopHome(); status('Session expired', 'Close and reopen Degen Arena from Telegram.'); return; }
      if (r.status === 200 && r.body && r.body.home) setHome(r.body.home);
    }).catch(function () { /* next tick retries */ });
  }

  function setHome(h) {
    home = h;
    homeAt = Date.now();
    var j = JSON.stringify(h);
    if (j !== homeJson) { homeJson = j; drawHome(); }
    else tickHome();
  }

  function startHome() {
    if (homeTimer) return;
    loadHome();
    homeTimer = setInterval(loadHome, 5000);
  }

  function stopHome() {
    clearInterval(homeTimer);
    homeTimer = null;
  }

  function cardNote(id, text) {
    cardNotes[id] = text;
    var n = document.querySelector('[data-note="' + id + '"]');
    if (n) n.textContent = text || '';
  }

  function doAction(card) {
    var a = card.action;
    if (!a) return;
    if (a.kind === 'open') { homeForced = false; render(); return; }
    if (sending) return;
    sending = true;
    haptic('tap');
    api(a.api === 'dad' ? '/api/dad/join' : '/api/join', { method: 'POST', body: {} }).then(function (r) {
      sending = false;
      var b = r.body || {};
      var ok = r.status === 200;
      haptic(ok ? 'success' : 'error');
      cardNote(card.id, b.message || (ok ? '' : 'Could not join.'));
      if (ok) homeForced = false;
      var st = b.state || (b.me ? b : null);
      if (st) apply(st); else poll();
      loadHome();
    }).catch(function () {
      sending = false;
      cardNote(card.id, 'Network hiccup. Tap again.');
    });
  }

  function adminStart(card, kind) {
    if (sending) return;
    sending = true;
    haptic('tap');
    api('/api/admin/start', { method: 'POST', body: { game: kind } }).then(function (r) {
      sending = false;
      var b = r.body || {};
      haptic(b.ok ? 'success' : 'error');
      cardNote(card.id, r.status === 403 ? 'Admins only.' : (b.message || ''));
      if (b.home) setHome(b.home);
      poll();
    }).catch(function () {
      sending = false;
      cardNote(card.id, 'Network hiccup. Tap again.');
    });
  }

  function copyCode(text, node) {
    var done = function () { node.dataset.copied = '1'; haptic('success'); setTimeout(function () { delete node.dataset.copied; }, 1500); };
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text).then(done, function () {}); return; }
    } catch (e) { /* fall through */ }
  }

  function drawCard(c) {
    var card = el('article', 'gcard');
    var head = el('div', 'gcard-head');
    head.appendChild(el('div', 'gcard-name', c.name));
    head.appendChild(el('span', 'tag' + (c.free ? ' free' : ''), c.free ? 'Free' : 'Paid'));
    card.appendChild(head);

    var st = el('div', 'gstatus s-' + c.status);
    st.appendChild(el('span', 'dot'));
    st.appendChild(el('b', null, c.statusLabel));
    card.appendChild(st);
    var detail = el('div', 'gdetail', c.detail);
    card.appendChild(detail);
    if (c.countdownMs !== null && c.countdownMs !== undefined) {
      var cd = el('div', 'gcountdown');
      cd.dataset.countdown = String(c.countdownMs);
      card.appendChild(cd);
    }
    if (c.facts && c.facts.length) card.appendChild(el('div', 'facts', c.facts.join(' · ')));

    var ul = el('ul', 'howto');
    c.howTo.forEach(function (line) { ul.appendChild(el('li', null, line)); });
    card.appendChild(ul);

    if (c.pay) {
      var pay = el('div', 'pay');
      pay.appendChild(el('div', 'small', c.pay.line));
      var code = el('code', 'tipcode', c.pay.code);
      code.title = 'Tap to copy';
      code.addEventListener('click', function () { copyCode(c.pay.code, code); });
      pay.appendChild(code);
      pay.appendChild(el('div', 'muted small', c.pay.note));
      card.appendChild(pay);
    }
    if (c.legal) card.appendChild(el('div', 'legal small', c.legal));

    if (c.action) {
      var btn = el('button', 'primary', c.action.label);
      btn.type = 'button';
      btn.addEventListener('click', function () { doAction(c); });
      card.appendChild(btn);
    }
    if (c.admin) {
      var adm = el('div', 'admin');
      adm.appendChild(el('div', 'admin-label', 'Admin'));
      c.admin.starts.forEach(function (sb) {
        var b = el('button', 'secondary', sb.label);
        b.type = 'button';
        b.addEventListener('click', function () { adminStart(c, sb.kind); });
        adm.appendChild(b);
      });
      if (c.admin.note) adm.appendChild(el('div', 'muted small', c.admin.note));
      card.appendChild(adm);
    }
    var note = el('div', 'cnote small', cardNotes[c.id] || '');
    note.dataset.note = c.id;
    note.setAttribute('aria-live', 'polite');
    card.appendChild(note);
    return card;
  }

  function drawHome() {
    var box = $('home-cards');
    box.innerHTML = '';
    if (!home) { box.appendChild(el('div', 'card center muted', 'Loading games…')); return; }
    home.cards.forEach(function (c) { box.appendChild(drawCard(c)); });
    $('foot').textContent = home.legal;
    tickHome();
  }

  function renderHome() {
    show('status', false);
    show('play', false);
    show('dad', false);
    show('home', true);
    show('home-btn', false);
    show('score-box', false);
    $('round-title').textContent = 'Pick a game';
    $('foot').textContent = home ? home.legal : '';
    if (!home) drawHome();
    startHome();
  }

  function inGame(s) {
    if (s.dad) return !!s.dad.isPlayer;
    var g = s.game;
    return !!(g && g.eligible && g.phase !== 'done');
  }

  function render() {
    var s = state || {};
    if (s.me && !s.me.username) {
      show('dad', false); show('home', false); stopHome();
      status('Username needed', 'Set a Telegram username in Settings to play, then reopen.');
      return;
    }
    var key = s.dad ? 'd' + s.dad.gameId : s.game ? 'g' + s.game.roundId : '';
    if (key !== gameKey) { gameKey = key; homeForced = false; }
    if (!inGame(s) || homeForced) return renderHome();
    stopHome();
    show('home', false);
    show('home-btn', true);
    show('score-box', true);
    $('foot').textContent = FOOT_GAME;
    renderGame();
  }

  function renderGame() {
    var s = state || {};
    show('dad', !!s.dad);
    if (s.dad) return renderDad(s.dad);
    var g = s.game;
    $('my-score').textContent = g ? String(g.myScore) : '0';
    if (!g) {
      $('round-title').textContent = 'Trivia';
      if (s.upcoming) {
        var mins = Math.ceil(s.upcoming.startsInMs / 60000);
        status(s.upcoming.title + ' starts in ~' + mins + ' min', (s.upcoming.free ? 'Free to play. No purchase necessary. ' : '') + 'Keep this open or come back when it starts.');
      } else {
        status('Nothing live right now', 'Grab an entry in the group. When a round starts, tap Play now there.');
      }
      return;
    }
    $('round-title').textContent = g.title;
    if (g.phase === 'done') return status('Game over', 'Results are in the group. Go gloat or cope.');
    if (!g.eligible && !g.canJoin) {
      return status('Watching ' + g.title, 'Only players with an entry can answer this one. Get an entry in the group for the next round.');
    }
    if (g.phase === 'lobby') {
      status(g.title + ' is about to start', 'First question in ' + Math.ceil((g.nextInMs || 0) / 1000) + 's');
      return;
    }
    if (!g.question) return status(g.title, '');
    show('status', false);
    show('play', true);
    $('q-count').textContent = 'Q' + (g.qIndex + 1) + '/' + g.total;
    var key = g.roundId + ':' + g.qIndex;
    if (key !== renderedKey) {
      renderedKey = key;
      $('question').textContent = g.question.q;
      var box = $('options');
      box.innerHTML = '';
      g.question.options.forEach(function (text, i) {
        var b = document.createElement('button');
        b.className = 'opt';
        b.type = 'button';
        b.dataset.i = String(i);
        var l = document.createElement('span'); l.className = 'letter'; l.textContent = LETTERS[i];
        var t = document.createElement('span'); t.className = 'label'; t.textContent = text;
        b.appendChild(l); b.appendChild(t);
        b.addEventListener('click', function () { answer(g.roundId, g.qIndex, i); });
        box.appendChild(b);
      });
      $('feedback').textContent = '';
    }
    var btns = $('options').querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      var idx = Number(b.dataset.i);
      b.classList.toggle('picked', g.myAnswer === idx);
      b.classList.toggle('correct', !!g.reveal && g.reveal.answer === idx);
      b.classList.toggle('wrong', !!g.reveal && g.myAnswer === idx && g.reveal.answer !== idx);
      b.disabled = g.phase !== 'question' || g.myAnswer !== null || (!g.eligible && !g.canJoin) || sending;
    }
    if (g.phase === 'reveal' && g.reveal) {
      $('timer').textContent = '0';
      $('bar-fill').style.width = '0%';
      var right = g.myAnswer === g.reveal.answer;
      $('feedback').textContent = (g.myAnswer === null ? 'Too slow. ' : right ? 'Correct. ' : 'Nope. ') + g.reveal.correctCount + ' got it.';
    } else if (g.myAnswer !== null) {
      $('feedback').textContent = 'Locked in: ' + LETTERS[g.myAnswer];
    }
    tick();
  }

  function answer(roundId, qIndex, option) {
    if (sending) return;
    sending = true;
    haptic('tap');
    lockOptions();
    api('/api/answer', { method: 'POST', body: { roundId: roundId, qIndex: qIndex, option: option } }).then(function (r) {
      sending = false;
      if (r.body && r.body.message) $('feedback').textContent = r.body.message;
      haptic(r.body && r.body.ok ? 'success' : 'error');
      if (r.body && r.body.state) apply(r.body.state);
      else poll();
    }).catch(function () {
      sending = false;
      $('feedback').textContent = 'Network hiccup. Tap again, fast.';
      poll();
    });
  }

  $('dad-join').addEventListener('click', function () { dadSend('/api/dad/join', {}); });

  $('home-btn').addEventListener('click', function () { homeForced = true; haptic('tap'); render(); });

  if (!initData) {
    status('Open from Telegram', 'Tap Play now in the Degen Arena group to open this game.');
    return;
  }
  status('Connecting…');
  poll();
  tickTimer = setInterval(tick, 200);
})();
