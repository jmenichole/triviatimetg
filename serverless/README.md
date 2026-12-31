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
7. **Add the bot to the game group as admin** (you, `@jmenichole`, must be the one adding it). It adopts the group and posts + pins the how-to-play welcome. Already in the group? Send `/setup` there (also refreshes the command menus), or `/welcome` to just re-post the pin.
8. **Configure in the group** (admins):
   ```
   /set vault YOUR_VAULT_USERNAME
   /set vaultname Skaccii          # the name Cwallet shows for the vault in "tip details", if different
   /set mode miniapp               # after step 6; default is chat mode (questions posted in the group)
   /settings                       # button menu: cut, sponsor min, min players, seconds, mode, new-account check, welcome, test round, cancel
/adminhelp                      # every admin command in one message
   ```
9. **Smoke test:** `/testround` (free, no prize, 1 player is enough), then a real `/sponsor 10`.

Check health any time: `npx tgcloud status`, `npx tgcloud tasks` (queue + the `sweep` schedule), `npx tgcloud webhook`.

## Player flow (what people see)
- **Pinned welcome** (`/welcome`, also posted on setup): 3 lines of how-to-play and buttons **Play** (Mini App, `t.me/<bot>?startapp=home`), **Rules** and **Sponsor** (both open the DM via `t.me/<bot>?start=rules|sponsor`, so the group stays quiet). Re-posting unpins and deletes the old one.
- **Mini App** shows a 3-step "How it works" on the first visit (stored in localStorage); the footer link reopens it. It hides itself if a question is live.
- **Mini App look**: calm vintage pinball of its own (same in Telegram light or dark mode): mostly black, neon pink / blue / orange as accents, local 256px logo (`public/logo.png`) plus a text wordmark filled from `BRAND_NAME` via the `state` endpoint. Score, timer and pot on an orange dot-matrix display (pure CSS, no web font). The countdown is a lane whose lamps go dark as the ball rolls to the drain; wrong answers light a TILT lamp with a small shake, right answers get a bumper flash and the score racks up. Lobby screen (prize on the DMD, sponsor credit, player count, start countdown) and a results screen (HIGH SCORE / REPLAY board for winners, winners with amounts, sponsor credit) shown for 10 minutes after a game ends. Opt-in synthesized sounds (relay tick, flipper, bumper, tilt buzz, replay knocker), off by default. Respects reduced motion. No external assets besides Telegram's own SDK script (a test enforces it).
- **Sounds** are off by default; the speaker button in the header turns them on (saved in localStorage). All sounds are synthesized with Web Audio in `public/sound.js`: tick on the last 3 seconds, correct blip, wrong buzz, win sting.
- **Sponsor, guided:** `/sponsor` anywhere moves to DM. Step 1: amount buttons (or `/sponsor 37`), then settings buttons with the prize after cut. Step 2: the exact `/tip AMOUNT USDC @vault` line to send in the group (with an Open the group button when Telegram gives a link). Step 3: forward Cwallet's "tip details" to the bot in DM. The bot replies "Done. Game #N is funded." Can't DM the user yet? The group gets a Start button that carries the amount (`start=sponsor_<micro>`).
- **Entries, guided:** `/entry` (first in the command menu, "Get an entry (0.25 USDC)", price from settings) and the **Get an entry** button both post a 3-step card: "1. Tap the line below. It copies.", the `/tip 0.25 USDC @vault` line alone on its own line, "2. Paste it here and send. Cwallet replies 'tipped'.", "3. Forward that reply to me in DM. Done." In the group it comes with an **Open DM** button (`t.me/<bot>?start=entry`); in DM step 2 says "in the game group". The vault account gets "You're the vault. Use a second account to test entries, or /set minpot 1 and a test round." instead (the parser refuses a tip to yourself).
- **No dead ends:** `/balance` at 0 entries, `/play` with no entry, and "Pot is X. Needs Y." (`/startround`, `/pot`) each add one short line and a **Get an entry** button. The Mini App shows a "No entry yet" card with the line and a Copy button at the top when the player has 0 entries and no free game is on.
- **Confused player helper** (`tgcloud/lib/helper.js`): a group message (not a command) that reads like a lost player gets one short threaded reply. Intents: how to join, how to pay entry, tip not credited, when a round starts (pot floor and live pot), how to sponsor, payouts, is it free, timer and question count, what Cwallet is. Plain-code NLP, no paid API: normalize (slang, repeated letters, typo fixes by edit distance), weighted intent features with an anchor each, fire at score 1.0, medium (0.7+) only on real questions and with a "Not it? /rules" line. Guardrails: only question-ish messages or ones naming the bot or game; 10 min per user per intent, 60 s per group; never while a game is running; ignores bots, forwards, replies to or @mentions of other people, and admins unless they @ the bot. All numbers come from settings. Toggle: `/set helper on|off` or the Helper button in `/settings` (default on).
  - **Privacy mode:** Telegram only shows a bot every group message if it is a group admin or its privacy mode is off (@BotFather > Bot Settings > Group Privacy > Turn off). Otherwise it sees only commands, @mentions and replies to it, and the helper only works when people @ it or reply to it. The test bot is an admin, so it sees everything.
- **Failures say what to do:** a forward not from the wallet bot, a pasted copy, or a tip that isn't one USDC tip to the vault each get a plain fix plus "an admin can /credit or /fund". DM only; the group never hears it.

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
Players: `/entry` `/play` `/sponsor [AMOUNT]` `/rules` `/balance` (`/pot` hidden). The player menu is set for everyone and for the game group; the game group's admins get the admin list.
Admins: `/settings` (buttons) `/adminhelp` `/welcome` `/startround` `/testround` `/cancelgame ID` `/fund ID` (backup when a sponsor's confirmation can't be read; check the vault first) `/credit @user AMOUNT` (entry backup) `/pending` `/markpaid ID` or `/markpaid gGAME` `/settings` `/set KEY VALUE` `/setup` `/chatid`.

`/set` keys: `vault`, `vaultname`, `vaultnames` (clear), `cut` (percent), `price`, `minpot`, `sponsormin`, `floor`, `lobby` (seconds), `minplayers`, `seconds` (per question, 5-60), `newcutoff`, `mode` (`chat`|`miniapp`), `miniapp` (short name or `none`), `paidtopic`, `paidq`, `admin ID`, `unadmin ID`, `walletbot`, `helper` (`on`|`off`).

## Cwallet confirmation format
Players and sponsors pay with Cwallet's own command, pasted in the group: `/tip AMOUNT TOKEN @vault` (per Cwallet's docs: `/tip TokenAmount TokenName @username1 @username2`, each tagged user gets the amount). The bot shows that exact line, filled from settings, in a tap-to-copy code span. No memo or tag is needed: a tip is matched by who forwards the confirmation, and by their open sponsor game if they have one.

Cwallet's group confirmation, as seen in a real group (Dec 2026):
```
@Serina99 tipped:
USDT +1 @MiaEricson
```
An earlier live message used `jmenichole tip details:` then a blank line, then `USDC +10 Skaccii`. Both parse: sender, `tipped:` or `tip details:`, then one `TOKEN +AMOUNT RECIPIENT` line per recipient. `tgcloud/lib/tipParser.js` reads mention/text_mention entities when present and falls back to the text. For a deposit only the single line to the vault counts; lines to other people are ignored. A vault payout to several winners marks each matching pending line paid. Messages that mention a rain or airdrop are never auto-credited. The older guessed shapes (`@a tipped @b 1 USDC`) still work as fallbacks. Only a forward whose origin is the wallet bot (or a message sent via it) is trusted, and the person forwarding must be the sender.

`/rules` is the short version with a Full rules button (opens `/start rules_full` in DM). `/rules full` posts the long one.

## Layout
```
tgcloud/
  schema.js            tables (users, tips, games, players, answers, payouts)
  handlers/            message (commands + forwarded confirmations), callback_query (buttons), my_chat_member (group setup)
  endpoints/           state, join, answer (Mini App)
  tasks/               lobbyClose, openQuestion, closeQuestion (per-question timers), sweep (cron safety net)
  lib/
    brand.js           BRAND_NAME
    adminMenu.js       /settings buttons (uses the same applySetting as /set)
    engine.js          game flow; takes deps, no sdk import, fully tested
    commands.js        text commands
    helper.js          confused player helper (intent scoring, guardrails)
    store.js, deps.js  the only modules that touch the sdk
    scoring.js prizes.js money.js tipParser.js accounts.js sponsorSetup.js questions.js texts.js config.js
    questionBank.js    generated from ../data/questions.json: npm run bank
public/                Mini App (static, no build)
tests/                 node:test, no npm deps: npm test
```

## Tests
```bash
npm test     # node --test, 108 tests: scoring, splits + floor, ties, cut math, parser (exact Cwallet string), full engine runs on an in-memory store, copy and module rules, helper intents (typos, slang, negatives), cooldowns and toggle, entry flow
```

## Not ported yet
- **Degens Against Decency.** Left for a follow-up; it's its own game loop (hands, judge, timers) and would double this PR.
- The old pooled Open Tab (`#opentab` tips piling into one pool) is replaced by per-sponsor games above.
- Lobbies are still pinned too and are not auto-unpinned after a game.
