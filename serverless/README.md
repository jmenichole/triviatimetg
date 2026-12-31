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
   /settings                       # button menu: sponsor min, min players, seconds, mode, new-account check, welcome, test round, cancel
/adminhelp                      # every admin command in one message
   ```
9. **Smoke test:** `/testround` (free, no prize, 1 player is enough), `/startround` (free round for the pot), then a real `/sponsor 10`.

Check health any time: `npx tgcloud status`, `npx tgcloud tasks` (queue + the `sweep` schedule), `npx tgcloud webhook`.

## Player flow (what people see)
- **Pinned welcome** (`/welcome`, also posted on setup): a few lines of how-to-play, the pot tip copy line, and buttons **Play** (Mini App, `t.me/<bot>?startapp=home`), **Rules**, **Sponsor** and **Feedback** (all open the DM via `t.me/<bot>?start=rules|sponsor|feedback`, so the group stays quiet). Re-posting unpins and deletes the old one.
- **Mini App** shows a 3-step "How it works" on the first visit (stored in localStorage); the footer link reopens it. It hides itself if a question is live.
- **Mini App look**: calm vintage pinball of its own (same in Telegram light or dark mode): mostly black, neon pink / blue / orange as accents, local 256px logo (`public/logo.png`) plus a text wordmark filled from `BRAND_NAME` via the `state` endpoint. Score, timer and pot on an orange dot-matrix display (pure CSS, no web font). The countdown is a lane whose lamps go dark as the ball rolls to the drain; wrong answers light a TILT lamp with a small shake, right answers get a bumper flash and the score racks up. Lobby screen (prize on the DMD, sponsor credit, player count, start countdown) and a results screen (HIGH SCORE / REPLAY board for winners, winners with amounts, sponsor credit) shown for 10 minutes after a game ends. Opt-in synthesized sounds (relay tick, flipper, bumper, tilt buzz, replay knocker), off by default. Respects reduced motion. No external assets besides Telegram's own SDK script (a test enforces it).
- **Sounds** are off by default; the speaker button in the header turns them on (saved in localStorage). All sounds are synthesized with Web Audio in `public/sound.js`: tick on the last 3 seconds, correct blip, wrong buzz, win sting.
- **Every round is free.** No entries, no house cut. Legal lines: "Free to play. No purchase necessary." and 18+.
- **Prize pot:** funded only by tips to the vault. Players paste `/tip 10 USDC @vault #tiltgamesprizepot` (Cwallet's `/tip Amount Token @User #NOTES`; amount from `/set tip`, any amount counts) and forward Cwallet's confirmation to the bot in DM. A confirmation that echoes the `#tiltgamesprizepot` note is always a pot tip. Without the note (Cwallet may not echo it), any vault tip that is not funding the forwarder's open sponsor game also goes in the pot. The pot lives in kv (`pot_micro`, atomic `incr`). `/pot` (and old habits `/entry`, `/balance`, the old Get an entry button) shows the pot card with the copy line.
- **Free rounds:** an admin runs `/startround` (or taps **Start a free round** under `/play`). A free lobby opens; at the start the round takes whatever the pot holds then. Top score wins, ties split, same floor rule. Only what is paid out leaves the pot; the remainder, tips that land mid-round, a nobody-right round and a cancelled round all roll over. Empty pot: the round runs for glory.
- **Sponsor, guided interview (DM):** `/sponsor` anywhere moves to DM. One question per message edit, current choice in [brackets] (starts on the default): 1) Topic (bank topics + Surprise me), 2) How long? (Short 10 / Medium 15 / Long 20, capped by the topic size), 3) How should winners get paid? (Winner takes all - last one standing / Top 3 split / Top score splits), 4) Prize (10 / 25 / 50, or type an amount; skipped when `/sponsor 37` gave one). Then a summary with **Confirm** / **Change**.
- **Admin online check:** Confirm DMs the bot admins "@sponsor wants a 25.00 USDC Science game. Online to pay winners right after?" with **Yes** / **No**. Yes: the sponsor gets "Admin's online. Prizes get paid right after the round." plus the exact `/tip AMOUNT USDC @vault` line. No, or no answer in 5 minutes (a delayed `adminCheck` task): "No admin online right now. Try again in a bit." and nothing is charged. Then the sponsor forwards Cwallet's confirmation; the lobby posts in the group and the sponsor gets a DM with a **Start** button (starts early once min players are in; otherwise the lobby timer starts it, and under min players it is cancelled with a full refund). Can't DM the user yet? The group gets a Start button that carries the amount (`start=sponsor_<micro>`).
- **Payout line:** at every round end with winners (free round or sponsored) the admins get one copyable Cwallet line: `/tip 5.00 USDC @ann @bo` when the split is equal, one line per amount when not.
- **Feedback:** `/feedback your text` anywhere, or `/feedback` / the Feedback button in DM (the next message is the feedback). Forwarded by DM to the bot admins (saved `adminIds` plus the game group's human admins), never posted in the group; stored in kv (`feedback:<ms>:<userId>`). 3 per hour per user. The player gets "Got it. Thanks."
- **Confused player helper** (`tgcloud/lib/helper.js`): a group message (not a command) that reads like a lost player gets one short threaded reply. Intents: how to join, how to pay (answers: no entry needed, here is the pot tip line), tip not credited, when a round starts (live pot), how to sponsor, payouts, is it free, timer and question count, what Cwallet is. Plain-code NLP, no paid API: normalize (slang, repeated letters, typo fixes by edit distance), weighted intent features with an anchor each, fire at score 1.0, medium (0.7+) only on real questions and with a "Not it? /rules" line. Guardrails: only question-ish messages or ones naming the bot or game; 10 min per user per intent, 60 s per group; never while a game is running; ignores bots, forwards, replies to or @mentions of other people, and admins unless they @ the bot. All numbers come from settings. Toggle: `/set helper on|off` or the Helper button in `/settings` (default on).
  - **Privacy mode:** Telegram only shows a bot every group message if it is a group admin or its privacy mode is off (@BotFather > Bot Settings > Group Privacy > Turn off). Otherwise it sees only commands, @mentions and replies to it, and the helper only works when people @ it or reply to it. The test bot is an admin, so it sees everything.
- **Failures say what to do:** a forward not from the wallet bot, a pasted copy, or a tip that isn't one USDC tip to the vault each get a plain fix plus "an admin can /credit the pot or /fund". DM only; the group never hears it.

## How it plays

### Sponsored games (free to play)
- `/sponsor` (min 10 USDC), DM interview above. **No house cut:** the prize is the full amount.
- **Top score splits:** everyone tied for the top score splits.
- **Top 3 split:** the top 3 on score, then total time, split it (players with zero right never win).
- **Winner takes all:** a miss knocks you out; last one standing takes it. If everyone still in misses the same question (or questions run out with several left), the fastest (lowest total answer time) takes it.
- **Minimum 3 players** when the lobby closes, or it's cancelled and the sponsor gets a full refund line.
- **0.25 USDC floor per winner.** If a split would go under, only the fastest tied players are paid, as many as the floor allows (ties on time go to whoever joined first).
- **One seat per Telegram account.** Accounts with an id above `newAccountIdCutoff` (default 8,000,000,000) are treated as too new. Tune with `/set newcutoff N`, `0` turns it off.
- **10 seconds per question**, timed on the server. First tap counts.
- **Results post** lists the leaderboard, winners with amounts, and the sponsor. Admins get the payout line by DM. After `/markpaid` (or a forwarded vault payout confirmation), the bot posts winners, amounts and the sponsor in the group.
- **No repeats:** each game group keeps, per topic, the question ids it already got (kv `seen:<chat>:<topic>`). Rounds (free and sponsored) take unused questions first. When a topic runs out, the leftovers come first and that topic's list starts over.
- **Crash:** a running game that stops moving for 90 s is failed by the every-minute `sweep`. The sponsor gets a full refund line and an invite to run it again.

### Free rounds
- See Prize pot and Free rounds above. Paid entries, the 7% cut and the 5.00 pot floor are gone.

### Payouts stay manual
The bot never sends money. It posts `/tip` lines; an admin sends them from the vault and marks them paid.

## Commands
Players: `/play` `/pot` `/sponsor [AMOUNT]` `/rules` `/feedback [TEXT]` (`/entry` and `/balance` still answer, with the pot card). The player menu is set for everyone and for the game group; the game group's admins get the admin list.
Admins: `/settings` (buttons) `/adminhelp` `/welcome` `/startround` `/testround` `/cancelgame ID` `/fund ID` (backup when a sponsor's confirmation can't be read; check the vault first) `/credit AMOUNT` (adds to the pot; backup for a pot tip the bot could not read) `/pending` `/markpaid ID` or `/markpaid gGAME` `/settings` `/set KEY VALUE` `/setup` `/chatid`.

`/set` keys: `vault`, `vaultname`, `vaultnames` (clear), `tip` (amount in the pot copy line), `sponsormin`, `floor`, `lobby` (seconds), `minplayers`, `seconds` (per question, 5-60), `newcutoff`, `mode` (`chat`|`miniapp`), `miniapp` (short name or `none`), `paidtopic`, `paidq` (free round topic and length), `admin ID`, `unadmin ID`, `walletbot`, `helper` (`on`|`off`).

## Cwallet confirmation format
Players and sponsors pay with Cwallet's own command, pasted in the group: `/tip AMOUNT TOKEN @vault` (per Cwallet's docs: `/tip TokenAmount TokenName @username1 @username2`, each tagged user gets the amount). Cwallet's help: `/tip Amount Token @User1 @UserN #NOTES (optional)`. The bot shows the exact line, filled from settings, in a tap-to-copy code span; pot tips carry `#tiltgamesprizepot` (built from `BRAND_NAME`). The parser reads any `#note` (or a `Note: x` line) from the confirmation if Cwallet echoes it, and never requires one: a tip is matched by who forwards the confirmation, and by their open sponsor game if they have one.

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
  tasks/               lobbyClose, openQuestion, closeQuestion (per-question timers), adminCheck (5 min online-check timeout), sweep (cron safety net)
  lib/
    brand.js           BRAND_NAME
    adminMenu.js       /settings buttons (uses the same applySetting as /set)
    engine.js          game flow; takes deps, no sdk import, fully tested
    commands.js        text commands
    helper.js          confused player helper (intent scoring, guardrails)
    store.js, deps.js  the only modules that touch the sdk
    scoring.js prizes.js money.js tipParser.js accounts.js sponsorSetup.js questions.js texts.js config.js
    questionBank.js    generated from data/questions.json: npm run bank
data/questions.json    the serverless bank (append only: ids are position + 1). The live bot keeps ../data.
review/                drafted questions waiting for review (not live)
scripts/               build-bank, generate-questions (Groq drafts), merge-questions
public/                Mini App (static, no build)
tests/                 node:test, no npm deps: npm test
```

## Tests
```bash
npm test     # node --test, 134 tests: scoring, splits + floor, top 3, ties, no-cut prize, parser (exact Cwallet string, #note), full engine runs on an in-memory store (sponsor interview, admin online check, Start button, free rounds and pot rollover), copy and module rules, helper intents, cooldowns and toggle, pot flow, feedback, no-repeat picking, review drafts
```

## Growing the question bank
Drafts never go live on their own.
```bash
NODE_USE_ENV_PROXY=1 node scripts/generate-questions.mjs --target 50   # or GROQ_API_KEY=... ; tops each topic up to 50, resumable
# skim review/new-questions.md (answer in bold), then:
node scripts/merge-questions.mjs --drop 12,40            # dry run
node scripts/merge-questions.mjs --drop 12,40 --write    # append to data/questions.json, regenerate questionBank.js
npm test && tgcloud push
```
Drafts are checked for shape, emojis, "all/none of the above", duplicates against the bank, a repeated answer within a topic, and a blind answer check by a second model.

## Not ported yet
- **Degens Against Decency.** Left for a follow-up; it's its own game loop (hands, judge, timers) and would double this PR.
- The old pooled Open Tab (`#opentab` tips piling into one pool) is replaced by per-sponsor games above.
- Lobbies are still pinned too and are not auto-unpinned after a game.
