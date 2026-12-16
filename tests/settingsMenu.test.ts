// Copyright (c) 2026 Jamie Vargas. All rights reserved.
import { describe, expect, it, vi } from 'vitest';
import { ADMIN_MENU_EXTRA, playerCommandList } from '../src/bot';
import {
  ADMINS_ONLY,
  handleSettingsReply,
  handleSettingsTap,
  menuKeyboard,
  parseSettingsCallback,
  PendingPrompts,
  presetsFor,
  presetValue,
  SETTING_KEYS,
  settingKeyboard,
  settingsCallbackData,
  SettingsAction,
  SettingsDeps,
} from '../src/settingsMenu';

const topics = [
  { key: 'history', label: 'History' },
  { key: 'science', label: 'Science & Nature' },
];

function deps(admin: boolean) {
  const d = {
    isAdmin: vi.fn(async () => admin),
    current: vi.fn(() => '5%'),
    apply: vi.fn((key: string, args: string) => `applied ${key}=${args}`),
    cancel: vi.fn((kind: string) => `cancelled ${kind}`),
    startTest: vi.fn((): string | null => null),
    topics: () => topics,
  };
  return d as typeof d & SettingsDeps;
}

const buttons = (kb: { inline_keyboard: { text: string; callback_data?: string }[][] }) => kb.inline_keyboard.flat();

describe('settings callback data', () => {
  it('round-trips every action', () => {
    const actions: SettingsAction[] = [
      { type: 'menu' },
      { type: 'dismiss' },
      ...SETTING_KEYS.map((key) => ({ type: 'open' as const, key })),
      { type: 'preset', key: 'cut', value: '15' },
      { type: 'preset', key: 'bigsplit', value: '60-30-10' },
      { type: 'preset', key: 'topic', value: 't1' },
      { type: 'askCancel', kind: 'round' },
      { type: 'askCancel', kind: 'big' },
      { type: 'confirmCancel', kind: 'round' },
      { type: 'confirmCancel', kind: 'big' },
      { type: 'testRound' },
    ];
    for (const a of actions) {
      const data = settingsCallbackData(a);
      expect(data.length).toBeLessThanOrEqual(64);
      expect(parseSettingsCallback(data)).toEqual(a);
    }
  });

  it('rejects malformed or foreign data', () => {
    for (const bad of [undefined, null, '', 'a:1:0:1', 'j:4', 'st:', 'st:o', 'st:o:nope', 'st:p:cut', 'st:p:cut:5:6', 'st:p:cut:5 5', 'st:c:all', 'st:y:', 'st:m:extra', 'st:z', `st:p:cut:${'9'.repeat(70)}`]) {
      expect(parseSettingsCallback(bad as string)).toBeNull();
    }
  });

  it('menu has all seven settings plus both cancels, and every button parses', () => {
    const b = buttons(menuKeyboard());
    const labels = b.map((x) => x.text).join('|');
    for (const l of ['Cost to play', 'Pot needed to start', 'Your cut', 'Question topic', 'Free game: sponsor pot to start', 'Free game: start delay', 'Free game: prize split', 'Cancel round', 'Cancel Big Game', 'Test round (free)']) {
      expect(labels).toContain(l);
    }
    for (const x of b) expect(parseSettingsCallback(x.callback_data)).not.toBeNull();
  });

  it('offers presets where sensible and maps them to the setter argument', () => {
    expect(presetsFor('cut', topics).map((p) => p.value)).toEqual(['0', '5', '10', '15']);
    expect(presetsFor('price', topics)).toEqual([]);
    expect(presetValue('cut', '10', topics)).toBe('10');
    expect(presetValue('cut', '33', topics)).toBeNull(); // not a preset
    expect(presetValue('bigsplit', '60-30-10', topics)).toBe('60 30 10');
    expect(presetValue('topic', 'g', topics)).toBe('general');
    expect(presetValue('topic', 't1', topics)).toBe('science');
    expect(presetValue('topic', 't9', topics)).toBeNull();
    for (const x of buttons(settingKeyboard('topic', topics))) expect(parseSettingsCallback(x.callback_data)).not.toBeNull();
  });
});

describe('settings admin gating', () => {
  it('a non-admin tap runs nothing', async () => {
    const d = deps(false);
    for (const data of ['st:m', 'st:o:cut', 'st:p:cut:5', 'st:c:round', 'st:y:round', 'st:y:big']) {
      const r = await handleSettingsTap(d, 42, data);
      expect(r).toEqual({ toast: ADMINS_ONLY });
    }
    expect(d.apply).not.toHaveBeenCalled();
    expect(d.cancel).not.toHaveBeenCalled();
  });

  it('opening a setting shows the current value and asks for a reply', async () => {
    const d = deps(true);
    const r = await handleSettingsTap(d, 1, 'st:o:cut');
    expect(r.text).toContain('Your cut');
    expect(r.text).toContain('5%');
    expect(r.prompt).toBe('cut');
    expect(d.apply).not.toHaveBeenCalled();
  });

  it('a preset runs the existing setter with the mapped value', async () => {
    const d = deps(true);
    await handleSettingsTap(d, 1, 'st:p:bigsplit:70-30');
    expect(d.apply).toHaveBeenCalledWith('bigsplit', '70 30');
    await handleSettingsTap(d, 1, 'st:p:topic:t0');
    expect(d.apply).toHaveBeenCalledWith('topic', 'history');
  });

  it('cancel asks "Are you sure?" first and only cancels on Yes', async () => {
    const d = deps(true);
    const ask = await handleSettingsTap(d, 1, 'st:c:big');
    expect(ask.text).toContain('Are you sure?');
    expect(d.cancel).not.toHaveBeenCalled();
    const kb = buttons(ask.keyboard!);
    expect(kb.map((x) => parseSettingsCallback(x.callback_data)?.type)).toEqual(['confirmCancel', 'menu']);
    const no = await handleSettingsTap(d, 1, 'st:m');
    expect(no.text).toContain('Settings');
    expect(d.cancel).not.toHaveBeenCalled();
    await handleSettingsTap(d, 1, 'st:y:big');
    expect(d.cancel).toHaveBeenCalledWith('big');
  });

  it('expired or unknown buttons are refused politely', async () => {
    const d = deps(true);
    expect((await handleSettingsTap(d, 1, 'st:nope')).toast).toMatch(/expired/);
    expect((await handleSettingsTap(d, 1, 'st:p:cut:33')).toast).toMatch(/no longer/);
    expect(d.apply).not.toHaveBeenCalled();
  });
});

describe('settings reply prompts', () => {
  it('applies a reply from the same admin to the prompt, once', async () => {
    const d = deps(true);
    const p = new PendingPrompts();
    p.set(-100, 7, 'price', 555, 1_000);
    expect(await handleSettingsReply(d, p, -100, 8, 555, '0.5', 1_100)).toBeNull(); // someone else
    expect(await handleSettingsReply(d, p, -100, 7, 999, '0.5', 1_100)).toBeNull(); // not a reply to the prompt
    expect(await handleSettingsReply(d, p, -200, 7, 555, '0.5', 1_100)).toBeNull(); // other chat
    expect(await handleSettingsReply(d, p, -100, 7, 555, ' 0.50 ', 1_200)).toBe('applied price=0.50');
    expect(await handleSettingsReply(d, p, -100, 7, 555, '0.75', 1_300)).toBeNull(); // used up
    expect(d.apply).toHaveBeenCalledTimes(1);
  });

  it('expires after five minutes', async () => {
    const d = deps(true);
    const p = new PendingPrompts();
    p.set(-100, 7, 'min', 1, 0);
    expect(await handleSettingsReply(d, p, -100, 7, 1, '2', 5 * 60_000 + 1)).toBeNull();
    expect(d.apply).not.toHaveBeenCalled();
  });

  it('re-checks admin rights when the reply arrives', async () => {
    const d = deps(false);
    const p = new PendingPrompts();
    p.set(-100, 7, 'cut', 1, 0);
    expect(await handleSettingsReply(d, p, -100, 7, 1, '10', 10)).toBe(ADMINS_ONLY);
    expect(d.apply).not.toHaveBeenCalled();
  });
});

describe('command menus', () => {
  it('players see play, rules, balance with the Mini App; rules, balance, pot without', () => {
    expect(playerCommandList(true).map((c) => c.command)).toEqual(['play', 'rules', 'balance']);
    expect(playerCommandList(false).map((c) => c.command)).toEqual(['rules', 'balance', 'pot']);
  });

  it('admins add only startround, pending, markpaid, settings', () => {
    expect(ADMIN_MENU_EXTRA.map((c) => c.command)).toEqual(['startround', 'pending', 'markpaid', 'settings']);
    expect(playerCommandList(true).length + ADMIN_MENU_EXTRA.length).toBe(7);
  });
});
