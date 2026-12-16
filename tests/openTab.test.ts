// Copyright (c) 2026 Jamie Vargas. All rights reserved.
// "Open Tab" is the player-facing name of the sponsored free game. #opentab is the shown sponsor tag;
// #biggame still funds the same pool, BIG_GAME_TAG still sets the shown tag, and #dad stays separate.
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { Store } from '../src/db';
import { applyTip } from '../src/tipLedger';
import { hasTag, parseTipCommand, parseTipConfirmation, topicAfterTag } from '../src/tipParser';
import { bigAnnouncementText, FREE_TO_PLAY, rulesText } from '../src/texts';

const cfg = loadConfig({ VAULT_USERNAME: '@vault' }, { requireToken: false });
const opts = { vaultUsername: 'vault', token: 'USDC', tag: cfg.bigGameTags, dadTag: cfg.dadTag };

describe('Open Tab tags', () => {
  it('shows #opentab and accepts #biggame as an alias', () => {
    expect(cfg.bigGameTag).toBe('#opentab');
    expect(cfg.bigGameTags).toEqual(['#opentab', '#biggame']);
  });

  it('honors BIG_GAME_TAG as the shown tag and keeps both defaults working', () => {
    const c = loadConfig({ VAULT_USERNAME: 'vault', BIG_GAME_TAG: '#tab' }, { requireToken: false });
    expect(c.bigGameTag).toBe('#tab');
    expect(c.bigGameTags).toEqual(['#tab', '#opentab', '#biggame']);
  });

  it('parses commands and topics with either tag', () => {
    for (const tag of ['#opentab', '#biggame', '#OpenTab']) {
      const cmd = parseTipCommand(`/tip 5 USDC @vault ${tag} Science`, opts);
      expect(cmd?.tagged).toBe(true);
      expect(cmd?.topic).toBe('science');
      expect(cmd?.dadTagged).toBe(false);
    }
    expect(hasTag('tip #opentabs', cfg.bigGameTags)).toBe(false);
    expect(topicAfterTag('#biggame #History', cfg.bigGameTags)).toBe('history');
  });

  it('routes #opentab and #biggame tips to the Open Tab pool, and #dad to its own pool', () => {
    const store = Store.open(':memory:');
    const s = store.settings(cfg.defaults);
    const tip = (tagged: boolean, dadTagged: boolean, key: string) =>
      applyTip(store, s, { sender: 'ann', recipient: 'vault', amountMicro: 1_000_000, token: 'USDC', tagged, dadTagged }, key, 'direct');
    const open = parseTipCommand('/tip 1 USDC @vault #opentab', opts)!;
    const old = parseTipCommand('/tip 1 USDC @vault #biggame', opts)!;
    const dad = parseTipCommand('/tip 1 USDC @vault #dad', opts)!;
    expect(tip(open.tagged, open.dadTagged, 'a').status).toBe('sponsor');
    expect(tip(old.tagged, old.dadTagged, 'b').status).toBe('sponsor');
    expect(tip(dad.tagged, dad.dadTagged, 'c').status).toBe('dad_sponsor');
    expect(store.poolBalance()).toBe(2_000_000);
    expect(store.dadPoolBalance()).toBe(1_000_000);
    expect(store.balance('ann')).toBe(0);
  });

  it('reads the tag from a wallet bot confirmation too', () => {
    const p = parseTipConfirmation('@ann tipped @vault 2 USDC #opentab', opts);
    expect(p?.tagged).toBe(true);
    expect(parseTipConfirmation('@ann tipped @vault 2 USDC #biggame', opts)?.tagged).toBe(true);
  });
});

describe('Open Tab copy', () => {
  it('puts the free-to-play line right under the name in rules and the lobby', () => {
    const r = rulesText(cfg.defaults, cfg);
    expect(r).toContain(`<b>Open Tab (free)</b>\n<b>${FREE_TO_PLAY}</b>`);
    expect(r).toContain('<code>/tip AMOUNT USDC @vault #opentab</code>');
    const lobby = bigAnnouncementText({ roundId: 4, poolMicro: 50_000_000, token: 'USDC', msLeft: 60_000, joined: 0, splitsBps: [10000], questions: 10 });
    expect(lobby.startsWith(`<b>Open Tab</b>\n<b>${FREE_TO_PLAY}</b>`)).toBe(true);
    expect(lobby).toContain('Open Tab #4');
    for (const t of [r, lobby]) expect(t).not.toMatch(/big game|#biggame/i);
  });
});
