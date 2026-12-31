// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Mini App client. Talks to tgcloud endpoints with Telegram.WebApp.Serverless.call (it sends the
// signed init data). The server owns all timing and scoring; this just polls, taps and dresses it up
// as a pinball machine: DMD score and timer, a lane that drains, a TILT lamp, a bumper flash.
(function () {
  'use strict';
  var tg = window.Telegram && window.Telegram.WebApp;
  var Sound = window.TiltSound || { enabled: function () { return false; }, setEnabled: function () { return false; }, unlock: function () {}, play: function () {} };
  var LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
  var LAMPS = 10; // lane lamps in index.html
  var SCREENS = ['status', 'lobby', 'play', 'results'];
  var BG = '#07060b';
  var $ = function (id) { return document.getElementById(id); };
  var state = null;
  var receivedAt = 0;
  var pollTimer = null;
  var sending = false;
  var renderedKey = '';
  var revealedKey = '';
  var tickedSec = 0;
  var celebrated = '';
  var scoreShown = null; // { game, score } last painted on the DMD, for the rack-up
  var rackTimer = null;
  var tiltTimer = null;
  var brandShown = '';
  var startParam = (tg && tg.initDataUnsafe && tg.initDataUnsafe.start_param) || '';
  var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  if (tg) {
    tg.ready();
    try { tg.expand(); } catch (e) { /* older clients */ }
    // Our look is dark whatever the Telegram theme is; match the chrome around the app to it.
    try { tg.setHeaderColor(BG); } catch (e) { /* older clients */ }
    try { tg.setBackgroundColor(BG); } catch (e) { /* older clients */ }
    try { tg.setBottomBarColor(BG); } catch (e) { /* older clients */ }
  }

  function show(id, on) { $(id).classList.toggle('hidden', !on); }
  function screen(name) { SCREENS.forEach(function (s) { show(s, s === name); }); }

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
    screen('status');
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

  // ---------------------------------------------------------------- sound toggle (off by default)
  function paintSound() {
    var on = Sound.enabled();
    var b = $('sound-btn');
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
    b.setAttribute('aria-label', on ? 'Sounds on' : 'Sounds off');
  }
  $('sound-btn').addEventListener('click', function () {
    var on = Sound.setEnabled(!Sound.enabled());
    paintSound();
    haptic('tap');
    if (on) Sound.play('tick');
  });
  document.addEventListener('pointerdown', function () { Sound.unlock(); }, { passive: true });
  paintSound();

  // ---------------------------------------------------------------- wordmark (name comes from the server)
  function paintBrand(name) {
    if (!name || name === brandShown) return;
    brandShown = name;
    document.title = name;
    var el = $('brand-name');
    el.setAttribute('aria-label', name);
    el.innerHTML = '';
    var words = String(name).trim().split(/\s+/);
    var first = document.createElement('span');
    first.className = 'w1';
    var inner = document.createElement('span');
    inner.textContent = words[0];
    first.appendChild(inner);
    el.appendChild(first);
    if (words.length > 1) {
      var rest = document.createElement('span');
      rest.className = 'w2';
      rest.textContent = words.slice(1).join(' ');
      el.appendChild(rest);
    }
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
    if (g.status === 'finished') return schedule(g.result && g.result.ready ? 5000 : 1000);
    if (g.phase === 'question' && g.msLeft !== null) return schedule(Math.min(g.msLeft + 100, 1000));
    schedule(800);
  }

  function msLeftNow() {
    var g = state && state.game;
    if (!g || g.msLeft === null) return 0;
    return Math.max(0, g.msLeft - (Date.now() - receivedAt));
  }

  // Time left as a pinball lane: lamps go dark one by one while the ball rolls toward the drain,
  // and at zero it drops in.
  function paintLane(fraction, secs) {
    var f = Math.max(0, Math.min(1, fraction));
    var lane = $('lane');
    var lamps = lane.querySelectorAll('.lane-lamps i');
    var lit = Math.ceil(f * LAMPS);
    for (var i = 0; i < lamps.length; i++) lamps[i].classList.toggle('lit', i < lit);
    var track = Math.max(0, lane.clientWidth - 88); // lane minus drain, padding and the ball
    $('ball').style.setProperty('--x', ((1 - f) * track).toFixed(1) + 'px');
    var low = secs > 0 && secs <= 3;
    lane.classList.toggle('low', low);
    $('timer-panel').classList.toggle('low', low);
    lane.classList.toggle('drained', f <= 0);
  }

  // Score on the DMD. A rise in the same game racks up one point at a time with a "+N" float.
  function paintScore(g) {
    var el = $('my-score');
    var score = g ? Number(g.myScore) || 0 : 0;
    var game = g ? String(g.id) : '';
    var prev = scoreShown;
    if (prev && prev.game === game && prev.score === score) return;
    scoreShown = { game: game, score: score };
    if (!prev || prev.game !== game || score < prev.score || reduceMotion) {
      clearInterval(rackTimer);
      el.textContent = String(score);
      return;
    }
    var rack = $('score-rack');
    rack.textContent = '+' + (score - prev.score);
    rack.classList.remove('go'); void rack.offsetWidth; rack.classList.add('go');
    var box = el.parentNode;
    box.classList.remove('rack-on'); void box.offsetWidth; box.classList.add('rack-on');
    var n = prev.score;
    clearInterval(rackTimer);
    rackTimer = setInterval(function () {
      n++;
      el.textContent = String(n);
      if (n >= score) clearInterval(rackTimer);
    }, 140);
  }

  // Wrong answer: the TILT lamp lights (and blinks, with a small shake, when motion is fine).
  function tilt(on) {
    clearTimeout(tiltTimer);
    $('tilt-lamp').classList.toggle('on', on);
    document.body.classList.remove('shake');
    if (!on) return;
    if (!reduceMotion) { void document.body.offsetWidth; document.body.classList.add('shake'); }
    tiltTimer = setTimeout(function () { tilt(false); }, 2200);
  }

  function tick() {
    var g = state && state.game;
    if (!g) return;
    if (g.phase === 'question' && g.status === 'running') {
      var left = msLeftNow();
      var secs = Math.ceil(left / 1000);
      $('timer').textContent = String(secs);
      paintLane(left / g.timerMs, secs);
      // Soft tick on each of the last 3 seconds (only while the question is still open).
      if (secs >= 1 && secs <= 3 && secs !== tickedSec) { tickedSec = secs; Sound.play('tick'); }
      if (left <= 0) lockOptions();
    } else if (g.status === 'lobby' && g.lobbyEndsInMs !== null) {
      var lob = Math.max(0, g.lobbyEndsInMs - (Date.now() - receivedAt));
      $('lobby-countdown').textContent = Math.ceil(lob / 1000) + 's';
    }
  }

  function lockOptions() {
    $('options').classList.add('locked');
    var btns = $('options').querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) btns[i].disabled = true;
  }

  function setTag(b, text) {
    var t = b.querySelector('.tag');
    if (!text) { if (t) t.remove(); return; }
    if (!t) { t = document.createElement('span'); t.className = 'tag'; b.appendChild(t); }
    t.textContent = text;
  }

  function flash(kind) {
    var p = $('play');
    p.classList.remove('flash-good', 'flash-bad');
    if (reduceMotion) return;
    void p.offsetWidth; // restart the animation
    p.classList.add(kind === 'good' ? 'flash-good' : 'flash-bad');
  }

  function renderLobby(g) {
    screen('lobby');
    $('lobby-eyebrow').textContent = g.joined ? "You're in" : 'Lobby is open';
    // "9.30 USDC": the number big, the token small beside it.
    var prize = $('lobby-prize');
    var parts = String(g.prize || 'Free').split(' ');
    prize.textContent = parts[0];
    if (parts.length > 1) { var tok = document.createElement('small'); tok.textContent = parts.slice(1).join(' '); prize.appendChild(tok); }
    $('lobby-prize-lbl').textContent = g.prize ? 'up for grabs' : 'test game, no prize';
    setSponsor('lobby-sponsor', g.sponsor);
    $('lobby-players').textContent = String(g.playerCount);
    $('lobby-note').textContent = g.joined
      ? 'Sit tight. Starts on the clock, or sooner if it fills.'
      : (g.maxPlayers ? g.playerCount + ' of ' + g.maxPlayers + ' seats taken.' : 'Starts on the clock, or sooner if it fills.');
  }

  function setSponsor(id, sponsor) {
    var el = $(id);
    el.innerHTML = '';
    if (!sponsor) return;
    el.appendChild(document.createTextNode('Sponsored by '));
    var b = document.createElement('b');
    b.textContent = sponsor;
    el.appendChild(b);
  }

  function renderResults(g) {
    var r = g.result;
    if (!r || !r.ready) return status('Game over', 'Counting it up. One sec.');
    screen('results');
    var mine = r.mine;
    var title = $('res-title');
    var sub = $('res-sub');
    var won = !!(mine && mine.won);
    title.classList.toggle('win', won);
    $('res-board').classList.toggle('high', won);
    $('res-dmd').textContent = won ? 'HIGH SCORE' : 'GAME OVER';
    $('res-eyebrow').textContent = 'Game #' + g.id + ' is over';
    if (mine && mine.won) {
      title.textContent = 'You won ' + mine.amount;
      sub.textContent = mine.score + ' right. The admin sends it from the vault. Go gloat.';
    } else if (!r.winners.length) {
      title.textContent = g.prize ? 'No winner' : 'Pipes work';
      sub.textContent = g.prize ? 'Nobody got one right. Brutal. Details are in the group.' : 'Test game. No prize.';
    } else if (mine) {
      title.textContent = 'Not this time';
      sub.textContent = mine.score + ' right, #' + mine.rank + ' overall. Respectable. Run it back next lobby.';
    } else {
      title.textContent = 'Game over';
      sub.textContent = 'Join the next lobby and get your name up here.';
    }
    var list = $('res-winners');
    list.innerHTML = '';
    r.winners.forEach(function (w, i) {
      var li = document.createElement('li');
      if (state.me && state.me.username && w.username === '@' + state.me.username) li.className = 'me';
      var n = document.createElement('span'); n.className = 'rank'; n.textContent = String(i + 1);
      var who = document.createElement('span'); who.className = 'who'; who.textContent = w.username;
      var amt = document.createElement('span'); amt.className = 'amt'; amt.textContent = w.amount;
      li.appendChild(n); li.appendChild(who); li.appendChild(amt);
      list.appendChild(li);
    });
    setSponsor('res-sponsor', g.sponsor);
    if (g.sponsor) $('res-sponsor').appendChild(document.createTextNode('. Say thanks.'));
    if (mine && mine.won && celebrated !== String(g.id)) {
      celebrated = String(g.id);
      haptic('success');
      Sound.play('win');
    }
  }

  function render() {
    var s = state || {};
    paintBrand(s.brand);
    if (s.secondsPerQuestion) $('howto-secs').textContent = String(s.secondsPerQuestion);
    var pot = s.pot || null;
    show('howto-entry', !!(pot && pot.command));
    if (pot && pot.command) $('howto-entry-cmd').textContent = pot.command;
    show('howto-feedback-row', !!s.feedbackUrl);
    // Prize pot card with the tip line and a Copy button (the vault gets a plain note). Hidden while a game is live.
    var gNow = s.game;
    var showEntry = !!pot && (pot.command || pot.note) && !(gNow && (gNow.status === 'lobby' || gNow.status === 'running'));
    show('entry-card', !!showEntry);
    if (showEntry) {
      show('entry-card-body', !pot.note);
      show('entry-card-note', !!pot.note);
      if (pot.note) { $('entry-card-title').textContent = 'Heads up'; $('entry-card-note').textContent = pot.note; }
      else {
        $('entry-card-title').textContent = pot.empty ? 'Prize pot: empty' : 'Prize pot';
        $('entry-card-price').textContent = pot.amount;
        $('entry-card-cmd').textContent = pot.command;
        $('entry-card-steps').textContent = pot.steps || '';
      }
    }
    $('free-line').textContent = s.freeLine || '';
    var g = s.game;
    paintScore(g);
    // Lobby and results carry their own sponsor credit; the footer covers the rest.
    var ownCredit = g && (g.status === 'lobby' || g.status === 'finished');
    $('sponsor-line').textContent = g && g.sponsor && !ownCredit ? 'Sponsored by ' + g.sponsor + '. Say thanks.' : '';
    show('join', !!(g && g.canJoin));
    if (s.me && !s.me.username) return status('Username needed', 'Set a Telegram username in Settings, then reopen.');
    if (!g) {
      $('round-title').textContent = 'Trivia';
      return status('Nothing live right now', 'Sponsor one with /sponsor in the group, or wait for the next lobby.');
    }
    $('round-title').textContent = 'Game #' + g.id + (g.prize ? ' · ' + g.prize : '');
    if (g.status === 'lobby') { renderLobby(g); tick(); return; }
    if (g.status === 'finished') return renderResults(g);
    if (g.status !== 'running') return status('Game over', 'Results are in the group. Go gloat or cope.');
    if (!g.joined) return status('Watching game #' + g.id, 'Only players who joined the lobby can answer. Catch the next one.');
    if (!g.alive) return status("You're out", 'Spectate with dignity. Results land in the group.');
    if (!g.question) return status('Get ready', 'First question is coming.');
    screen('play');
    // A question is live: get the explainer out of the way (it comes back next visit until dismissed).
    if (autoHowto) show('howto', false);
    var qc = $('q-count');
    qc.textContent = 'Q' + (g.qIndex + 1);
    var tot = document.createElement('small'); tot.textContent = '/' + g.total; qc.appendChild(tot);
    var key = g.id + ':' + g.qIndex;
    if (key !== renderedKey) {
      renderedKey = key;
      tickedSec = 0;
      $('question').textContent = g.question.q;
      var box = $('options');
      box.innerHTML = '';
      box.classList.remove('locked');
      g.question.options.forEach(function (text, i) {
        var b = document.createElement('button');
        b.className = 'opt';
        b.type = 'button';
        b.dataset.i = String(i);
        var l = document.createElement('span'); l.className = 'letter'; l.textContent = LETTERS[i];
        var t = document.createElement('span'); t.className = 'label'; t.textContent = text;
        b.appendChild(l); b.appendChild(t);
        b.addEventListener('click', function () { answer(g.id, g.qIndex, i, b); });
        box.appendChild(b);
      });
      $('feedback').textContent = '';
      $('feedback').className = 'feedback';
      tilt(false);
    }
    var reveal = g.phase === 'reveal';
    var btns = $('options').querySelectorAll('button');
    var rightBtn = null;
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      var idx = Number(b.dataset.i);
      var picked = g.myAnswer === idx;
      var right = !!g.reveal && g.reveal.answer === idx;
      b.classList.toggle('picked', picked && !reveal);
      b.classList.toggle('correct', right);
      b.classList.toggle('wrong', !!g.reveal && picked && !right);
      b.disabled = g.phase !== 'question' || g.myAnswer !== null || sending;
      setTag(b, reveal ? (right ? (picked ? 'You got it' : 'Answer') : (picked ? 'Your pick' : '')) : (picked ? 'Locked in' : ''));
      if (right) rightBtn = b;
    }
    $('options').classList.toggle('locked', g.myAnswer !== null || g.phase !== 'question');
    if (reveal) {
      $('timer').textContent = '0';
      paintLane(0, 0);
      var verdict = g.myAnswer === null ? 'slow' : (g.reveal && g.reveal.answer === g.myAnswer ? 'good' : 'bad');
      var fb = $('feedback');
      fb.textContent = verdict === 'slow' ? 'Drained. Too slow, it happens.' : (verdict === 'good' ? 'Bumper hit. Big brain.' : 'TILT. Shake it off.');
      fb.className = 'feedback' + (verdict === 'good' ? ' good' : verdict === 'bad' ? ' bad' : '');
      if (revealedKey !== key) {
        revealedKey = key;
        if (verdict === 'good') {
          if (rightBtn && !reduceMotion) rightBtn.classList.add('pop');
          flash('good');
          Sound.play('correct');
        } else if (verdict === 'bad') {
          flash('bad');
          tilt(true);
          Sound.play('wrong');
        }
      }
    }
    tick();
  }

  function answer(gameId, q, option, btn) {
    if (sending) return;
    sending = true;
    haptic('tap');
    Sound.play('flipper');
    // First tap counts: lock everything and show the pick right away.
    if (btn) { btn.classList.add('picked'); setTag(btn, 'Locked in'); }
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
      if (err) { $('lobby-note').textContent = err.message || 'Could not join.'; return poll(); }
      haptic(r.ok ? 'success' : 'error');
      if (r.state) apply(r.state);
      if (!r.ok) $('lobby-note').textContent = r.message;
    });
  });

  $('howto-ok').addEventListener('click', function () { howto(false); });
  // Copy an entry command. Clipboard API first, a hidden textarea as the fallback for older webviews.
  function wireCopy(btnId, cmdId) {
    $(btnId).addEventListener('click', function () {
      var cmd = $(cmdId).textContent;
      var btn = $(btnId);
      function done() { btn.textContent = 'Copied'; haptic('success'); setTimeout(function () { btn.textContent = 'Copy'; }, 1500); }
      function fallback() {
        var ta = document.createElement('textarea');
        ta.value = cmd; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        try { document.execCommand('copy'); done(); } catch (e) { /* user can still long-press the text */ }
        document.body.removeChild(ta);
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(cmd).then(done, fallback);
      } else fallback();
    });
  }
  wireCopy('howto-entry-copy', 'howto-entry-cmd');
  wireCopy('entry-card-copy', 'entry-card-cmd');
  $('howto-feedback').addEventListener('click', function () {
    var url = state && state.feedbackUrl;
    if (!url) return;
    if (tg && tg.openTelegramLink) tg.openTelegramLink(url);
    else window.open(url, '_blank');
  });
  $('howto-open').addEventListener('click', function () {
    howto(true);
    try { window.scrollTo(0, 0); } catch (e) { /* fine */ }
  });
  var autoHowto = !howtoSeen();
  if (autoHowto) show('howto', true);

  setInterval(tick, 100);
  poll();
})();
