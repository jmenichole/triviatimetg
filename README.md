# 🎯 Trivia Time

A Telegram skill-trivia bot for groups. Players pay entry with Cwallet tips through **@cctip_bot**, play timed multiple-choice rounds, and the winner is decided purely by **score, then speed**. A sponsored **Big Game** freeroll lets anyone fund a prize pool that the whole group plays for free.

Copyright (c) 2026 Jamie Vargas. All rights reserved.

> **The bot never moves money.** It has no wallet keys and no payment API. It only reads tip confirmations, keeps a ledger in SQLite, and posts ready-to-copy `/tip` lines. An admin sends each line from the vault account. Forwarding that confirmation marks the matching payout paid.

---

## ⚠️ Read before going live

1. **Telegram bots cannot see other bots' messages.** Telegram's Bot FAQ says bots "will not be able to see messages from other bots regardless of mode" (https://core.telegram.org/bots/faq). So Trivia Time **cannot read @cctip_bot's confirmations directly** in the group. The working flow is:
   - the player tips the vault in the group: `/tip 0.25 USDC @YourVault`
   - the player **forwards @cctip_bot's confirmation message** to Trivia Time (in the group or in a DM).
   - Trivia Time checks Telegram's `forward_origin`. It must be the real `@cctip_bot` account, which the forwarder can't fake. Then it parses the tip and credits it. Each confirmation is deduplicated, so forwarding it twice does nothing.
   - Fallback: an admin can run `/credit @user 0.25` (or `/credit @user 50 #biggame`) after checking the vault's Cwallet history.
   - A direct listener for @cctip_bot messages is still wired in, in case Telegram ever delivers them.
2. **Confirm the real @cctip_bot message format.** The tip parser (`src/tipParser.ts`) is isolated and unit tested, but its patterns are **guesses**. Before launch, send a real tip to the vault, copy @cctip_bot's exact confirmation text into `tests/tipParser.test.ts`, and adjust `CONFIRMATION_PATTERNS` until it passes. Also check whether the confirmation keeps a `#biggame` note. If it doesn't, the bot falls back to matching the sponsor's own `/tip ... #biggame` command (see Big Game below).
3. **Legal.** Paid-entry prize contests are regulated differently by country and state. The bot posts "18+ only, void where prohibited, skill contest" and the Big Game says "Free to play. No purchase necessary.", but that isn't legal advice. Check the rules where your players are.

---

## Setup

### 1. Create the bot (BotFather)
1. Open **@BotFather** → `/newbot` → pick a name ("Trivia Time") and a username. Copy the token.
2. `/setprivacy` → choose your bot → **Disable**. The bot has to see players' `/tip ... #biggame` commands and forwarded confirmations in the group. You can also make it a group admin instead.
3. Optional: `/setjoingroups` → Enable.

### 2. Set up the group
1. Add **@cctip_bot** to the group (Cwallet's tip bot) and make sure tipping works there.
2. Add your Trivia Time bot. Make it an **admin with "Pin messages"** so Big Game announcements can be pinned.
3. In the group, send `/chatid` and put the number in `GROUP_CHAT_ID`.
4. The **vault** is the Cwallet/Telegram account that receives tips (`VAULT_USERNAME`). The admin pays winners from it.
5. Get your numeric Telegram user ID (for example from @userinfobot) and put it in `ADMIN_IDS`.

### 3. Configure
```bash
cp .env.example .env    # then fill in BOT_TOKEN, GROUP_CHAT_ID, ADMIN_IDS, VAULT_USERNAME
```
Never commit `.env`.

| Variable | Default | Meaning |
|---|---|---|
| `ENTRY_PRICE` | `0.25` | USDC per entry |
| `MIN_POT` | `1.00` | Pot needed before a paid round can start |
| `HOUSE_CUT_PERCENT` | `0` | Taken from the gross pot (0-50) |
| `AUTO_START` | `true` | Start 30s after the pot reaches the minimum |
| `QUESTIONS_PER_ROUND` | `10` | Questions per game |
| `PAID_TOPIC` | `general` | Buy-in topic: `general`, or one category such as `Science` |
| `QUESTION_SECONDS` | `15` | Timer per question |
| `PAYOUT_DECIMALS` | `2` | Payout lines are floored to this; dust stays in the vault |
| `BIG_GAME_TAG` | `#biggame` | Tag that marks a sponsor tip |
| `BIG_GAME_MIN` | `50` | Sponsor pool that triggers a Big Game |
| `BIG_GAME_COUNTDOWN_MINUTES` | `10` | Countdown before a Big Game starts |
| `BIG_GAME_SPLITS` | `100` | 1st/2nd/3rd percents, e.g. `60,30,10` |
| `DB_PATH` | `./data/trivia.db` | SQLite file |
| `QUESTIONS_PATH` | `./data/questions.json` | Question bank |

Admin commands save price, minimum, cut, Big Game minimum, countdown and splits in the database. Saved values override the env defaults.

### 4. Run locally
```bash
npm install
npm test
npm run build
npm start          # or: npm run dev
```

---

## Deploy

The bot uses **long polling**, so it needs no public port. Mount a volume for the SQLite file.

### Northflank
1. Push the repo to GitHub (see below) and create a **Deployment service** from it with **Dockerfile** build.
2. Add the env vars from `.env.example` as secrets (`BOT_TOKEN`, `GROUP_CHAT_ID`, `ADMIN_IDS`, `VAULT_USERNAME`, …).
3. Add a **volume** mounted at `/var/lib/trivia`. The image sets `DB_PATH=/var/lib/trivia/trivia.db`.
4. Run **1 instance** only. Two pollers on one token conflict, and game state lives in memory.

### Fly.io
```bash
cp fly.toml.example fly.toml        # set your app name
fly launch --no-deploy --copy-config
fly volumes create trivia_data --size 1
fly secrets set BOT_TOKEN=... GROUP_CHAT_ID=... ADMIN_IDS=... VAULT_USERNAME=...
fly deploy
fly scale count 1
```

---

## How it plays

### Paid rounds
- Players tip `ENTRY_PRICE` (default **0.25 USDC = 1 entry**) to the vault, then forward the confirmation. Tips add to the player's credit, and every 0.25 USDC is one entry. Extra entries and partial credit carry over.
- **One entry per player per round.** Each round charges every player who has at least one entry. Playing more than once in the same round gives no advantage, so extra entries are used in later rounds.
- **Pot = entrants × price − house cut.** `/pot` shows the pot and entrants. A round starts only when the pot reaches `MIN_POT`, through `/startround` or auto start.
- N questions with inline A/B/C/D buttons and a timer each. Only entrants can answer, one answer per question, and the first tap counts.
- **Score = correct answers. Tiebreak = lowest total answer time.** An unanswered question counts as the full timer. An exact tie to the millisecond **splits the pot evenly**. **No randomness ever decides a winner.** Randomness only shuffles which questions appear and their order.
- After the round the bot posts the leaderboard, the winner, and a copyable line such as `/tip 2.25 USDC @winner`. **Autopay** means an admin sends that line from the vault account through @cctip_bot. Forward the confirmation (same path as an entry tip) and the matching payout is marked paid. `/markpaid <roundId>` is still there if the confirmation cannot be forwarded. The bot never sends the tip itself.
- Buy-in rounds use **general trivia**, or one **alternate topic** an admin sets with `/settopic` (a category in the question bank).
- If nobody gets a single answer right, there's no winner, and refund lines are posted instead.
- `/cancelround` stops a running round and posts a refund `/tip` line for each entrant.

### Big Game (sponsored freeroll)
- **Free to play. No purchase necessary.** Anyone in the group can join with the **Join free** button.
- Anyone can fund the prize pool by tipping the vault with the tag: `/tip 25 USDC @YourVault #biggame`, then forwarding the confirmation. A tip counts as a sponsorship if the confirmation contains `#biggame`, **or** if the sender's own `/tip … @vault #biggame` command (same amount, within 15 minutes) was seen in the group.
- Sponsor tips are **donations to the pool only**. They never buy entries, extra answers or any advantage. Sponsors join free like everyone else. In code, the join lobby (`src/bigGame.ts`) has no access to balances or tips at all.
- **Funders choose the topic.** Add it after the tag: `/tip 50 USDC @YourVault #biggame Science`. Every funder's topic is combined. If nobody names one, the Big Game is general trivia. A topic that is not in the bank is ignored.
- When the pool reaches `BIG_GAME_MIN` (default 50 USDC), the bot posts and **pins** an announcement with a live countdown (default 10 min, updated every 30s) and a Join button. When the countdown ends, joining closes and the game starts.
- Scoring is the same as paid rounds. Prizes use `BIG_GAME_SPLITS` (default 100% to 1st). Tied players share the combined percentages of the places they hold, evenly. Players need at least one correct answer to win. Unused places and rounding dust go back to the pool for the next Big Game.
- If nobody joins, or nobody answers correctly, the pool carries over. `/cancelbig` cancels and keeps the pool.

### Commands
**Everyone:** `/rules` `/pot` `/balance` `/bigpool` `/topics` `/chatid` `/help`

**Admins (`ADMIN_IDS`):**
| Command | Does |
|---|---|
| `/startround` | Start a paid round (pot must meet the minimum) |
| `/cancelround` | Cancel the running paid round; posts refund `/tip` lines |
| `/markpaid <roundId>` | Mark a round's pending payouts/refunds as paid |
| `/pending` | List all unpaid payout lines |
| `/setprice 0.25` | Entry price |
| `/setmin 1.00` | Minimum pot |
| `/setcut 5` | House cut percent (0-50) |
| `/settopic Science` | Paid-round topic (`general` or one category) |
| `/setbigmin 50` | Big Game pool threshold |
| `/setcountdown 10` | Big Game countdown in minutes |
| `/setbigsplit 60 30 10` | Big Game top-3 split (descending, totals 100) |
| `/credit @user 0.25 [#biggame]` | Manually credit a tip you verified in the vault |
| `/cancelbig` | Cancel a Big Game countdown or live game; pool is kept |

---

## Project layout
```
src/
  index.ts        entry point (dotenv, wiring)
  bot.ts          grammY handlers, paid rounds, Big Game lifecycle
  game.ts         live question loop with inline buttons and timers
  tipParser.ts    pure @cctip_bot confirmation + /tip command parsers
  tipLedger.ts    applies a tip: entry credit vs sponsor pool, dedupe
  scoring.ts      standings, tiebreak, tie groups, answer gate
  pot.ts          pot math, prize allocation, splits
  bigGame.ts      sponsor-pool threshold, free-join lobby
  db.ts           SQLite schema and queries
  config.ts       env loading and defaults
  questions.ts    question bank loading and shuffling
  topics.ts       general trivia vs an alternate topic, and funder topics
  autopay.ts      match a vault /tip to a pending prize or refund
  texts.ts        all user-facing copy (/rules, announcements, payout lines)
  money.ts        integer micro-USDC helpers
data/questions.json   50 general-knowledge questions
tests/                vitest suites
```

## Notes and limits
- Players need a Telegram **username**, because payouts are `/tip … @username` and @cctip_bot confirmations name users by username.
- Money is stored as integer micro-USDC, so balances never have float rounding errors.
- If the bot restarts mid-game, the round is marked `interrupted` on startup. Paid entries go back to players' balances, and a reserved Big Game pool is restored.
- One game at a time. A Big Game that becomes ready during a paid round starts after it ends.
- Answer time is measured on the server, from when Telegram accepts the question to when the button press arrives. Network latency is part of everyone's time.
