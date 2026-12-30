// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// Opt-in sounds, synthesized with the Web Audio API (no audio files). OFF until the player turns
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

  var SOUNDS = {
    // Soft wood-block tick for each of the last 3 seconds.
    tick: function (c, t) { tone(c, t, 1100, 0.06, 'triangle', 0.07); },
    // Two quick rising notes.
    correct: function (c, t) { tone(c, t, 784, 0.09, 'sine', 0.14); tone(c, t + 0.08, 1175, 0.16, 'sine', 0.14); },
    // Low, short, slightly gritty buzz that drops.
    wrong: function (c, t) { tone(c, t, 196, 0.26, 'sawtooth', 0.06, 130); tone(c, t, 98, 0.26, 'square', 0.03, 70); },
    // Little fanfare: arpeggio up, held top note.
    win: function (c, t) {
      var notes = [523, 659, 784, 1047];
      for (var i = 0; i < notes.length; i++) tone(c, t + i * 0.09, notes[i], 0.14, 'triangle', 0.12);
      tone(c, t + 0.36, 1047, 0.5, 'sine', 0.1);
      tone(c, t + 0.36, 1319, 0.5, 'sine', 0.06);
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
