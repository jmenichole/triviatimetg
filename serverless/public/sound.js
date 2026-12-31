// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Opt-in pinball sounds, synthesized with the Web Audio API (no audio files). OFF until the player turns
// them on; the choice is kept in localStorage. Nothing touches the audio hardware while off.
(function (root) {
  'use strict';
  var KEY = 'sound_on_v1';
  var ctx = null;

  function store() { try { return root.localStorage; } catch (e) { return null; } }
  function enabled() {
    var s = store();
    try { return !!s && s.getItem(KEY) === '1'; } catch (e) { return false; }
  }
  function setEnabled(on) {
    var s = store();
    try { if (s) s.setItem(KEY, on ? '1' : '0'); } catch (e) { /* private mode: session only */ }
    if (on) unlock();
    return enabled();
  }
  function audio() {
    if (ctx) return ctx;
    var AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return null;
    try { ctx = new AC(); } catch (e) { ctx = null; }
    return ctx;
  }
  /** Call from a tap: browsers only start audio after a user gesture. */
  function unlock() {
    if (!enabled()) return;
    var c = audio();
    if (c && c.state === 'suspended' && c.resume) { try { c.resume(); } catch (e) { /* fine */ } }
  }

  // One note: oscillator through a short attack/decay envelope.
  function tone(c, t0, freq, dur, type, peak, slideTo) {
    var o = c.createOscillator();
    var g = c.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t0);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(peak || 0.12, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g);
    g.connect(c.destination);
    o.start(t0);
    o.stop(t0 + dur + 0.02);
  }

  // Short burst of filtered noise: the mechanical click/thunk under the pinball sounds.
  function thunk(c, t0, dur, peak, freq) {
    var len = Math.max(1, Math.floor(c.sampleRate * dur));
    var buf = c.createBuffer(1, len, c.sampleRate);
    var d = buf.getChannelData(0);
    for (var i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    var src = c.createBufferSource();
    src.buffer = buf;
    var f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(freq || 1800, t0);
    var g = c.createGain();
    g.gain.setValueAtTime(peak || 0.2, t0);
    src.connect(f); f.connect(g); g.connect(c.destination);
    src.start(t0);
  }
  // Noise needs createBuffer; fall back to a plain blip on audio stacks without it.
  function click(c, t0, dur, peak, freq) {
    if (c.createBuffer && c.createBufferSource && c.createBiquadFilter && c.sampleRate) thunk(c, t0, dur, peak, freq);
    else tone(c, t0, freq || 1800, dur, 'square', peak * 0.4);
  }

  // Pinball machine voice: everything tiny, synthesized, no files.
  var SOUNDS = {
    // Relay click for each of the last 3 seconds.
    tick: function (c, t) { click(c, t, 0.03, 0.12, 2600); },
    // Flipper: solenoid thunk when you lock in an answer.
    flipper: function (c, t) { click(c, t, 0.05, 0.22, 900); tone(c, t, 140, 0.05, 'square', 0.05, 90); },
    // Pop bumper: crack plus a bright bell ping, then score-reel ticks.
    correct: function (c, t) {
      click(c, t, 0.04, 0.22, 1400);
      tone(c, t + 0.01, 1568, 0.18, 'triangle', 0.12);
      for (var i = 0; i < 3; i++) click(c, t + 0.12 + i * 0.06, 0.02, 0.1, 3200);
    },
    // TILT: flat, gritty buzz.
    wrong: function (c, t) { tone(c, t, 110, 0.38, 'sawtooth', 0.07); tone(c, t, 116, 0.38, 'square', 0.03); },
    // Replay knocker: one hard knock, then chimes up.
    win: function (c, t) {
      click(c, t, 0.08, 0.35, 300);
      tone(c, t, 70, 0.12, 'sine', 0.2, 45);
      var notes = [784, 988, 1175, 1568];
      for (var i = 0; i < notes.length; i++) tone(c, t + 0.18 + i * 0.1, notes[i], 0.22, 'triangle', 0.1);
    },
  };

  function play(name) {
    if (!enabled() || !SOUNDS[name]) return false;
    var c = audio();
    if (!c) return false;
    try {
      if (c.state === 'suspended' && c.resume) c.resume();
      SOUNDS[name](c, c.currentTime + 0.01);
      return true;
    } catch (e) { return false; }
  }

  root.TiltSound = { enabled: enabled, setEnabled: setEnabled, unlock: unlock, play: play, KEY: KEY };
})(typeof window !== 'undefined' ? window : globalThis);
