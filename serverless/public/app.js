// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Mini App client. Talks to tgcloud endpoints with Telegram.WebApp.Serverless.call (it sends the
// signed init data). The server owns all timing and scoring; this just polls and taps.
(function () {
  'use strict';
  var tg = window.Telegram && window.Telegram.WebApp;
  var LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
  var $ = function (id) { return document.getElementById(id); };
  var state = null;
  var receivedAt = 0;
  var pollTimer = null;
  var sending = false;
  var renderedKey = '';
  var startParam = (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) || '';

  if (tg) {
    tg.ready();
    try { tg.expand(); } catch (e) { /* older clients */ }
  }

  function show(id, on) { $(id).classList.toggle('hidden', !on); }

  // "How it works": shown on the first visit, reopened from the footer link.
  var HOWTO_KEY = 'howto_seen_v1';
  function howtoSeen() {
    try { return window.localStorage.getItem(HOWTO_KEY) === '1'; } catch (e) { return false; }
  }
  function howto(on) {
    autoHowto = false;
    show('howto', on);
    if (!on) { try { window.localStorage.setItem(HOWTO_KEY, '1'); } catch (e) { /* private mode */ } }
  }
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

  function call(name, input, cb) {
    if (!tg || !tg.Serverless || !tg.Serverless.call) {
      status('Open this from Telegram', 'This only works inside Telegram.');
      return;
    }
    tg.Serverless.call(name, input || {}, function (err, result) { cb(err, result); });
  }

  function schedule(ms) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, Math.max(200, ms));
  }

  function poll() {
    call('state', { startParam: startParam }, function (err, s) {
      if (err) {
        if (err.type === 'UNAUTHORIZED') return status('Session expired', 'Close and reopen from Telegram.');
        return schedule(2000);
      }
      apply(s);
    });
  }

  function apply(s) {
    state = s;
    receivedAt = Date.now();
    render();
    var g = s && s.game;
    if (!g) return schedule(4000);
    if (g.status === 'lobby') return schedule(2000);
    if (g.phase === 'question' && g.msLeft !== null) return schedule(Math.min(g.msLeft + 100, 1000));
    schedule(800);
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
      $('timer').classList.toggle('low', secs <= 3);
      $('bar-fill').style.width = (100 * left / g.timerMs).toFixed(1) + '%';
      if (left <= 0) lockOptions();
    } else if (g.status === 'lobby' && g.lobbyEndsInMs !== null) {
      var lob = Math.max(0, g.lobbyEndsInMs - (Date.now() - receivedAt));
      $('status-sub').textContent = g.playerCount + ' in. Starts in about ' + Math.ceil(lob / 1000) + 's, or when it fills.';
    }
  }

  function lockOptions() {
    var btns = $('options').querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) btns[i].disabled = true;
  }

  function render() {
    var s = state || {};
    if (s.brand) { $('brand-name').textContent = s.brand; document.title = s.brand; }
    if (s.secondsPerQuestion) $('howto-secs').textContent = String(s.secondsPerQuestion);
    $('free-line').textContent = s.freeLine || '';
    var g = s.game;
    $('my-score').textContent = g ? String(g.myScore) : '0';
    $('sponsor-line').textContent = g && g.sponsor ? 'Sponsored by ' + g.sponsor + '. Say thanks.' : '';
    show('join', !!(g && g.canJoin));
    if (s.me && !s.me.username) return status('Username needed', 'Set a Telegram username in Settings, then reopen.');
    if (!g) {
      $('round-title').textContent = 'Trivia';
      return status('Nothing live right now', 'Sponsor one with /sponsor in the group, or wait for the next lobby.');
    }
    $('round-title').textContent = 'Game #' + g.id + (g.prize ? ' · ' + g.prize : '');
    if (g.status === 'lobby') {
      return status(g.joined ? "You're in" : 'Lobby is open', g.playerCount + ' in. Starts soon.');
    }
    if (g.status !== 'running') return status('Game over', 'Results are in the group. Go gloat or cope.');
    if (!g.joined) return status('Watching game #' + g.id, 'Only players who joined the lobby can answer. Catch the next one.');
    if (!g.alive) return status("You're out", 'Spectate with dignity. Results land in the group.');
    if (!g.question) return status('Get ready', 'First question is coming.');
    show('status', false);
    show('play', true);
    // A question is live: get the explainer out of the way (it comes back next visit until dismissed).
    if (autoHowto) show('howto', false);
    $('q-count').textContent = 'Q' + (g.qIndex + 1) + '/' + g.total;
    var key = g.id + ':' + g.qIndex;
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
        b.addEventListener('click', function () { answer(g.id, g.qIndex, i); });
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
      b.disabled = g.phase !== 'question' || g.myAnswer !== null || sending;
    }
    if (g.phase === 'reveal') {
      $('timer').textContent = '0';
      $('bar-fill').style.width = '0%';
      $('feedback').textContent = g.myAnswer === null ? 'Too slow. It happens.' : (g.reveal && g.reveal.answer === g.myAnswer ? 'Correct. Big brain.' : 'Wrong. Shake it off.');
    }
    tick();
  }

  function answer(gameId, q, option) {
    if (sending) return;
    sending = true;
    haptic('tap');
    lockOptions();
    call('answer', { gameId: gameId, q: q, option: option }, function (err, r) {
      sending = false;
      if (err) { $('feedback').textContent = err.message || 'Network hiccup.'; return poll(); }
      haptic(r.ok ? 'success' : 'error');
      $('feedback').textContent = r.message || '';
      if (r.state) apply(r.state); else poll();
    });
  }

  $('join-btn').addEventListener('click', function () {
    var g = state && state.game;
    if (!g || sending) return;
    sending = true;
    call('join', { gameId: g.id }, function (err, r) {
      sending = false;
      if (err) { $('status-sub').textContent = err.message || 'Could not join.'; return poll(); }
      haptic(r.ok ? 'success' : 'error');
      if (r.state) apply(r.state);
      if (!r.ok) $('status-sub').textContent = r.message;
    });
  });

  $('howto-ok').addEventListener('click', function () { howto(false); });
  $('howto-open').addEventListener('click', function () {
    howto(true);
    try { window.scrollTo(0, 0); } catch (e) { /* fine */ }
  });
  var autoHowto = !howtoSeen();
  if (autoHowto) show('howto', true);

  setInterval(tick, 200);
  poll();
})();
