// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Degen Arena Mini App client. Polls the server for state; the server owns all timing and scoring.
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

  if (tg) {
    tg.ready();
    try { tg.expand(); } catch (e) { /* older clients */ }
    try { tg.setHeaderColor && tg.setHeaderColor('bg_color'); } catch (e) { /* optional */ }
  }

  function show(id, on) { $(id).classList.toggle('hidden', !on); }

  function status(title, sub) {
    show('status', true);
    show('play', false);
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

  function tick() {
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

  function render() {
    var s = state || {};
    var g = s.game;
    $('my-score').textContent = g ? String(g.myScore) : '0';
    show('join', !!(g && g.canJoin));
    if (s.me && !s.me.username) {
      status('Username needed', 'Set a Telegram username in Settings to play, then reopen.');
      return;
    }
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

  $('join-btn').addEventListener('click', function () {
    api('/api/join', { method: 'POST' }).then(function (r) {
      if (r.status === 200) { haptic('success'); apply(r.body); }
      else { $('feedback').textContent = 'Could not join.'; poll(); }
    });
  });

  if (!initData) {
    status('Open from Telegram', 'Tap Play now in the Degen Arena group to open this game.');
    return;
  }
  status('Connecting…');
  poll();
  tickTimer = setInterval(tick, 200);
})();
