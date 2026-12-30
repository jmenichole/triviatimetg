# Tilt Games on Telegram Serverless

Port of the trivia bot (the Node/grammY "Degen Arena" app in the repo root) to [Telegram Serverless](https://core.telegram.org/bots/serverless). The Node bot is untouched; this folder is a separate project.

Product name lives in one place: `tgcloud/lib/brand.js` (`BRAND_NAME = 'Tilt Games'`). The Mini App reads it from the `state` endpoint, so nothing else needs editing on a rename.

## Read this before deploying

**Serverless takes over the bot's webhook.** The live Northflank service uses long polling with the same bot. Once Serverless is on for that bot, Telegram sends updates to the platform and the Northflank poller stops getting them. Pick one:

- **Recommended:** test on a second bot first (BotFather `/newbot`), then switch the real bot when you're happy.
- Or switch the real bot and stop the Northflank service at the same time.

Changing the Mini App URL in BotFather also moves the live Mini App off Northflank.

## Deploy (your steps)

You need Node 18+.

1. **Turn Serverless on.** @BotFather → your bot → **Serverless** → on.
2. **Get the CLI token.** Same menu → **CLI Access** → Access token (`app<id>:<secret>`). This is not the bot token.
3. **Install and link:**
   ```bash
   cd serverless
   npm install
   npx tgcloud login      # paste the CLI access token
   ```
4. **Deploy code, Mini App files and the schedule:**
   ```bash
   npx tgcloud push
   ```
   It prints the Mini App address, `https://app<id>.tgcloud.ai/`.
5. **Create the tables:**
   ```bash
   npx tgcloud migrate    # all changes are "safe" (new tables), confirm once
   ```
6. **Set the Mini App URL.** @BotFather → your bot → Bot Settings → Configure Mini App → Enable → send the `https://app<id>.tgcloud.ai/` address from step 4. (Named app instead: `/newapp`, same URL, then `/set miniapp SHORTNAME` in the group.)
7. **Add the bot to the game group as admin** (you, `@jmenichole`, must be the one adding it). It adopts the group and posts "Tilt Games is set up here". Already in the group? Send `/setup` there.
8. **Configure in the group** (admins):
   ```
   /set vault YOUR_VAULT_USERNAME
   /set vaultname Skaccii          # the name Cwallet shows for the vault in "tip details", if different
   /set mode miniapp               # after step 6; default is chat mode (questions posted in the group)
   /settings                       # check everything
   ```
9. **Smoke test:** `/testround` (free, no prize, 1 player is enough), then a real `/sponsor 10`.

Check health any time: `npx tgcloud status`, `npx tgcloud tasks` (queue + the `sweep` schedule), `npx tgcloud webhook`.

## How it plays

### Sponsored games (free to play)
- `/sponsor 10` (min 10 USDC). Buttons pick: **win mode**, **max players** (10-250), **questions** (5-20), **topic**, **house cut on/off**. The message shows the **prize after cut** before anything is paid.
- **Fund it** shows the line to paste in the group: `/tip 10 USDC @vault`. Then the sponsor **forwards the Cwallet confirmation to the bot** (bots can't see other bots' messages, so the forward is the receipt). The lobby opens in the group with a Join button, sponsor credit, and the prize.
- **Top score:** everyone plays every question; everyone tied for the top score splits.
- **Last one right:** a miss knocks you out. If everyone still in misses the same question (or questions run out with several left), the sponsor's tie rule decides: **split**, or **fastest takes all** (lowest total answer time).
- **Minimum 3 players** when the lobby closes, or it's cancelled and the sponsor gets a full refund line.
- **0.25 USDC floor per winner.** If a split would go under, only the fastest tied players are paid, as many as the floor allows (ties on time go to whoever joined first).
- **One seat per Telegram account.** Accounts with an id above `newAccountIdCutoff` (default 8,000,000,000) are treated as too new. Telegram doesn't expose account age; ids are assigned roughly in order, so this is a heuristic. Tune with `/set newcutoff N`, `0` turns it off.
- **10 seconds per question**, timed on the server. First tap counts.
- **Results post** lists the leaderboard, winners with amounts, and the sponsor. Admins get the ready `/tip` lines by DM (or in the group if nobody has DM'd the bot). After `/markpaid` (or a forwarded vault payout confirmation), the bot posts **winners, amounts and the sponsor** in the group.
- **Crash:** a running game that stops moving for 90 s is failed by the every-minute `sweep`. The sponsor gets a full refund line and an invite to run it again.

### Paid rounds
- Players tip the entry (default 0.25 USDC) to the vault and forward the confirmation to the bot. Credit goes on their balance.
- `/startround` (admin) charges one entry from everyone who has one, if the pot (entries minus **7%**) reaches the minimum. Top score wins, ties split, same floor rule.
- Nobody right, cancelled, or crashed: entries go back on balances.

### Payouts stay manual
The bot never sends money. It posts `/tip` lines; an admin sends them from the vault and marks them paid.

## Commands
Players: `/play` `/sponsor AMOUNT` `/rules` `/balance` (`/pot` hidden).
Admins: `/startround` `/testround` `/cancelgame ID` `/fund ID` (backup when a sponsor's confirmation can't be read; check the vault first) `/credit @user AMOUNT` (entry backup) `/pending` `/markpaid ID` or `/markpaid gGAME` `/settings` `/set KEY VALUE` `/setup` `/chatid`.

`/set` keys: `vault`, `vaultname`, `vaultnames` (clear), `cut` (percent), `price`, `minpot`, `sponsormin`, `floor`, `lobby` (seconds), `minplayers`, `newcutoff`, `mode` (`chat`|`miniapp`), `miniapp` (short name or `none`), `paidtopic`, `paidq`, `admin ID`, `unadmin ID`, `walletbot`.

## Cwallet confirmation format
Real message from Cwallet:
```
jmenichole tip details:

USDC +10 Skaccii
```
Sender, `tip details:`, then `TOKEN +AMOUNT RECIPIENT`. `tgcloud/lib/tipParser.js` reads mention/text_mention entities when present and falls back to the text. The older guessed shapes (`@a tipped @b 1 USDC`) still work as fallbacks. Only a forward whose origin is the wallet bot (or a message sent via it) is trusted, and the person forwarding must be the sender. Multi-recipient (rain) messages are never auto-credited.

## Layout
```
tgcloud/
  schema.js            tables (users, tips, games, players, answers, payouts)
  handlers/            message (commands + forwarded confirmations), callback_query (buttons), my_chat_member (group setup)
  endpoints/           state, join, answer (Mini App)
  tasks/               lobbyClose, openQuestion, closeQuestion (per-question timers), sweep (cron safety net)
  lib/
    brand.js           BRAND_NAME
    engine.js          game flow; takes deps, no sdk import, fully tested
    commands.js        text commands
    store.js, deps.js  the only modules that touch the sdk
    scoring.js prizes.js money.js tipParser.js accounts.js sponsorSetup.js questions.js texts.js config.js
    questionBank.js    generated from ../data/questions.json: npm run bank
public/                Mini App (static, no build)
tests/                 node:test, no npm deps: npm test
```

## Tests
```bash
npm test     # node --test, 44 tests: scoring, splits + floor, ties, cut math, parser (exact Cwallet string), full engine runs on an in-memory store, copy and module rules
```

## Not ported yet
- **Degens Against Decency.** Left for a follow-up; it's its own game loop (hands, judge, timers) and would double this PR.
- The old pooled Open Tab (`#opentab` tips piling into one pool) is replaced by per-sponsor games above.
- `/settings` is a text list + `/set` instead of the old button menu.
- No pinned how-to-play welcome; lobbies are pinned instead.
