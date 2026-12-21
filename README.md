# Degen Arena

Skill games for Telegram. Trivia is the first game; more (like Tip Off and Degens Against Decency) can plug in later.

A Telegram skill-trivia bot for groups. Players pay entry with Cwallet tips through **@cctip_bot**, play timed multiple-choice rounds, and the winner is decided purely by **score, then speed**. A sponsored **Open Tab** freeroll lets anyone fund a prize pool that the whole group plays for free.

Copyright (c) 2026 Jamie Vargas. All rights reserved.

> **The bot never moves money.** It has no wallet keys and no payment API. It reads the wallet bot’s confirmation in the game group. That message records an entry, a locker deposit, or a faucet donation, and marks a payout, a locker draw, or a faucet drip paid. The vault account still sends the winner’s tip, the draw, and the drip itself.

---

## Read before going live

1. **A normal round uses the wallet confirmation in the group.** The player pastes one entry line (`/tip 0.25 USDC @YourVault`). @cctip_bot posts the confirmation in the group. Degen Arena reads that post (or a message sent via @cctip_bot) and credits the entry. The same kind of post from the vault to a winner marks the payout paid. Nobody forwards a receipt. If Telegram does not deliver the wallet bot’s message, an admin can `/credit @user 0.25` (or `/credit @user 50 #opentab`) after checking the vault. A forwarded confirmation still counts, but it is not part of a normal round.
2. **Confirm the real @cctip_bot message format.** The tip parser (`src/tipParser.ts`) is isolated and unit tested, but its patterns are **guesses**. Before launch, send a real tip to the vault, copy @cctip_bot's exact confirmation text into `tests/tipParser.test.ts`, and adjust `CONFIRMATION_PATTERNS` until it passes. Also check whether the confirmation keeps a `#opentab` note. If it doesn't, the bot falls back to matching the sponsor's own `/tip ... #opentab` command (see Open Tab below).
3. **Legal.** Paid-entry prize contests are regulated differently by country and state. The bot posts "18+ only, void where prohibited, skill contest" and the Open Tab says "Free to play. No purchase necessary.", but that isn't legal advice. Check the rules where your players are.

---

## Setup

Four steps. The bot configures the rest itself.

1. **Create the bot.** Open **@BotFather** → `/newbot` → pick any name and a username. Copy the token. Nothing else in BotFather is needed: on start the bot sets its own name, descriptions, command lists (a public one, and a longer one for group admins) and the admin rights it asks for when added to a group.
2. **Set two variables:** `BOT_TOKEN` and `VAULT_USERNAME` (the Cwallet/Telegram account that receives tips; the admin pays winners from it).
3. **Deploy** (see Deploy below), or run it locally.
4. **Add the bot to your group as an admin.** The admin rights it needs (pin messages, delete messages, manage chat) are pre-filled. Make sure **@cctip_bot** is in the group too.

Done. When the bot is added (or sees its first group message) it adopts that group as the game group, saves it, and posts "Degen Arena is set up here". It is then locked to that one group and politely declines others. The group's Telegram admins are the bot's admins. `/help` shows the setup status: group set, bot is admin, can pin.

It also posts and pins (silently) a short "how to play" welcome with **Play** (opens the Mini App; in chat mode it explains rounds run in the chat) and **Rules** buttons. On startup it checks the group's pinned message first and skips if its welcome is already pinned, so restarts do not pile up copies. If it cannot pin, the message stays and the admin gets a one-time tip to grant "Pin messages". Admins can send the hidden `/pin` to post and pin it again.

If you add it without admin rights it posts a one-time tip asking to be made admin. Admin matters: Telegram only lets a bot in privacy mode see commands, so as a plain member it misses players' `/tip ... #opentab` commands and the wallet bot's confirmations, and it cannot pin Open Tabs. (Privacy mode cannot be changed through the Bot API. Making the bot an admin is the simple fix; `/setprivacy` → Disable in BotFather also works.)

**Optional overrides**

- `GROUP_CHAT_ID`: pin the game group by ID instead of adopting one (`/chatid` in the group shows it). Always wins over the adopted group.
- `ADMIN_IDS`: extra admins by numeric Telegram user ID, added on top of the group's admins. When set, the bot also adopts only a group where one of these users is an admin, so nobody else can claim it first.
- If the database is not on a persistent volume it resets on restart. The bot then re-adopts the group from the next message or member update there; set `GROUP_CHAT_ID` to skip that.

### Configure
```bash
cp .env.example .env    # fill in BOT_TOKEN and VAULT_USERNAME
```
Never commit `.env`.

| Variable | Default | Meaning |
|---|---|---|
| `ENTRY_PRICE` | `0.25` | USDC per entry |
| `MIN_POT` | `1.00` | Pot needed before a paid round can start |
| `HOUSE_CUT_PERCENT` | `0` | Taken from the gross pot (0-50) |
| `AUTO_START` | `true` | Start 30s after the pot reaches the minimum |
| `QUESTIONS_PER_ROUND` | `10` | Questions per game |
| `PAID_TOPIC` | `general` | Entry-round topic: `general`, or one category such as `Science` |
| `QUESTION_SECONDS` | `15` | Timer per question |
| `PAYOUT_DECIMALS` | `2` | Payout lines are floored to this; dust stays in the vault |
| `BIG_GAME_TAG` | `#opentab` | Sponsor tag shown to players. `#opentab` and the old `#biggame` always count too |
| `BIG_GAME_MIN` | `50` | Sponsor pool that triggers an Open Tab |
| `BIG_GAME_COUNTDOWN_MINUTES` | `10` | Countdown before an Open Tab starts |
| `BIG_GAME_SPLITS` | `100` | 1st/2nd/3rd percents, e.g. `60,30,10` |
| `DAD_TAG` | `#dad` | Tag that marks a Degens Against Decency sponsor tip |
| `LOCKER_TAG` | `#locker` | Tag that credits the sender's personal locker. An untagged tip stays a trivia entry |
| `FAUCET_TAG` | `#faucet` | Opt-in tag that donates a tip to the shared faucet. Without it, a tip is not a donation |
| `FAUCET_DRIP` | `0.10` | One drip for a rinsed locker. The faucet pool must cover it |
| `DAD_LOBBY_SECONDS` | `60` | DA&D lobby countdown before auto start |
| `DAD_SUBMIT_SECONDS` | `60` | DA&D time to play a card |
| `DAD_JUDGE_SECONDS` | `60` | DA&D time for the judge to pick |
| `DAD_DECK_PATH` | `./data/dad-deck.json` | DA&D card deck |
| `PUBLIC_URL` | (empty) | HTTPS base URL of this service. Set it to play rounds in the Mini App; empty keeps in-chat answering |
| `PORT` | `8080` | HTTP port for the Mini App, its API and `/healthz` |
| `MINIAPP_SHORT_NAME` | (empty) | Short name from BotFather `/newapp`. Empty uses the Main Mini App link |
| `MINIAPP_LEAD_SECONDS` | `20` | Gap between the group's "Play now" post and question 1 |
| `DB_PATH` | `./data/trivia.db` | SQLite file |
| `QUESTIONS_PATH` | `./data/questions.json` | Question bank |

Admin commands save price, minimum, cut, Open Tab minimum, countdown and splits in the database. Saved values override the env defaults.

### Run locally
```bash
npm install
npm test
npm run build
npm start          # or: npm run dev
```

---

## Mini App (play rounds over the chat)

With `PUBLIC_URL` set, questions are no longer posted in the group. When a round starts the bot posts a **Play now** button; it opens the Degen Arena Mini App over the chat, which shows the question, four options, a countdown and the player's own score, in Telegram's light or dark theme. Entries (tips to the vault through @cctip_bot), announcements, the leaderboard and the payout lines all stay in the group exactly as before. Without `PUBLIC_URL` the bot plays in the chat as it always has.

**How it is wired**
- The same Node process serves the static app (`public/`), a JSON API (`/api/state`, `/api/answer`, `/api/join`) and `/healthz` on `PORT` (default 8080). One port.
- Every API call carries Telegram's `initData` (`Authorization: tma <initData>`). The server checks its HMAC with `BOT_TOKEN` as Telegram documents and refuses anything older than 1 hour.
- The server owns timing. It records when each question opens, accepts an answer only inside the timer (15 s by default), and measures response time itself. The correct answer is only sent after the question closes.
- Paid rounds: only players charged an entry for this round can answer (matched by username and, when known, Telegram user ID). One answer per question; the first one counts.
- Open Tab: **Free to play. No purchase necessary.** The Join button in the group still works, and in the Mini App anyone with a username can hop in while the game is running.
- Scoring, tie splitting, pot rules and manual payouts are unchanged.

**Why a link and not a `web_app` button in the group:** Telegram only allows `web_app` inline buttons in private chats. In the group the bot uses a plain URL button with a t.me Mini App link, which Telegram opens as the Mini App (signed with `initData`):
- `https://t.me/<bot>/<short_name>?startapp=r<round>` when `MINIAPP_SHORT_NAME` is set (BotFather `/newapp`), or
- `https://t.me/<bot>?startapp=r<round>` (the bot's Main Mini App) otherwise.

In a private chat with the bot, `/play` answers with a real `web_app` button, and the bot sets its menu button to open the app.

**One-time BotFather setup (by hand).** Do one of these, with the same URL as `PUBLIC_URL`:
- **Main Mini App** (simplest): @BotFather → `/mybots` → your bot → **Bot Settings** → **Configure Mini App** → **Enable Mini App** → send the `PUBLIC_URL` (for example `https://your-service.code.run`). Leave `MINIAPP_SHORT_NAME` empty.
- **or a named app:** @BotFather → `/newapp` → choose your bot → title `Degen Arena` → description → photo (`assets/logo.jpg`, 640×360 is asked for; any crop works) → skip the GIF → the Web App URL is `PUBLIC_URL` → short name, for example `arena`. Set `MINIAPP_SHORT_NAME=arena`.

## Deploy

The bot uses **long polling**. It also listens on `PORT` (default 8080) for the Mini App and `/healthz`, so expose that port when you use the Mini App. Mount a volume for the SQLite file.

### Northflank
1. Push the repo to GitHub (see below) and create a **Deployment service** from it with **Dockerfile** build.
2. Add `BOT_TOKEN` and `VAULT_USERNAME` as secrets (plus any optional vars from `.env.example`).
3. Add a **volume** mounted at `/var/lib/trivia`. The image sets `DB_PATH=/var/lib/trivia/trivia.db`.
4. Run **1 instance** only. Two pollers on one token conflict, and game state lives in memory.
5. **Mini App:** under **Networking**, add port `8080`, protocol **HTTP**, and turn on **Publicly expose**. Copy the public URL Northflank gives it (https://…code.run), set it as `PUBLIC_URL` (and `PORT=8080`, already the default), redeploy, then do the BotFather step above with the same URL. Optional: point a health check at `/healthz` on 8080.

### Fly.io
```bash
cp fly.toml.example fly.toml        # set your app name
fly launch --no-deploy --copy-config
fly volumes create trivia_data --size 1
fly secrets set BOT_TOKEN=... VAULT_USERNAME=...
fly deploy
fly scale count 1
```

---

## How it plays

### Paid rounds
- Players paste one line, `ENTRY_PRICE` (default **0.25 USDC = 1 entry**) to the vault. `/pot` has a button that copies it. The wallet confirmation in the group is the entry. Every 0.25 USDC is one entry. Extra entries and partial credit carry over.
- **One entry per player per round.** Each round charges every player who has at least one entry. Playing more than once in the same round gives no advantage, so extra entries are used in later rounds.
- **Pot = entrants × price − house cut.** `/pot` shows the pot and entrants. A round starts only when the pot reaches `MIN_POT`, through `/startround` or auto start.
- N questions, each with a timer. With `PUBLIC_URL` set they are played in the Mini App (Play now button in the group); otherwise with inline A/B/C/D buttons in the chat. Only entrants can answer, one answer per question, and the first tap counts.
- **Score = correct answers. Tiebreak = lowest total answer time.** An unanswered question counts as the full timer. An exact tie to the millisecond **splits the pot evenly**. **No randomness ever decides a winner.** Randomness only shuffles which questions appear and their order.
- After the round the bot posts the leaderboard and the winner with the amount. **The vault account pays that winner in the group.** The wallet bot’s confirmation in the group marks the payout paid. The winner does not paste a line, and nobody forwards a receipt. `/markpaid <roundId>` remains an admin fallback. The bot never sends the tip itself.
- Entry rounds use **general trivia**, or one **alternate topic** an admin sets with `/settopic` (a category in the question bank).
- If nobody gets a single answer right, there's no winner. The vault refunds each entrant in the group, and the wallet confirmation marks the refund paid.
- `/cancelround` stops a running round and refunds each entrant in the group the same way.

### Open Tab (sponsored freeroll)

Player-facing name for the sponsored free game (called "big" in code: `bigGame.ts`, `/cancelbig`, `/setbigmin`, `BIG_GAME_*`). Someone else picked up the tab; everyone plays free. `#opentab` is the tag players see; `#biggame` still works as an alias.
- **Free to play. No purchase necessary.** Anyone in the group can join with the **Join free** button.
- Anyone can fund the prize pool by tipping the vault with the tag: `/tip 25 USDC @YourVault #opentab`. The wallet confirmation in the group records it. A tip counts as a sponsorship if the confirmation contains `#opentab`, **or** if the sender's own `/tip … @vault #opentab` command (same amount, within 15 minutes) was seen in the group.
- Sponsor tips are **donations to the pool only**. They never buy entries, extra answers or any advantage. Sponsors join free like everyone else. In code, the join lobby (`src/bigGame.ts`) has no access to balances or tips at all.
- **Funders choose the topic.** Add it after the tag: `/tip 50 USDC @YourVault #opentab Science`. Every funder's topic is combined. If nobody names one, the Open Tab is general trivia. A topic that is not in the bank is ignored.
- When the pool reaches `BIG_GAME_MIN` (default 50 USDC), the bot posts and **pins** an announcement with a live countdown (default 10 min, updated every 30s) and a Join button. When the countdown ends, joining closes and the game starts.
- Scoring is the same as paid rounds. Prizes use `BIG_GAME_SPLITS` (default 100% to 1st). Tied players share the combined percentages of the places they hold, evenly. Players need at least one correct answer to win. Unused places and rounding dust go back to the pool for the next Open Tab.
- If nobody joins, or nobody answers correctly, the pool carries over. `/cancelbig` cancels and keeps the pool.

## Personal locker

Your coins, held for you. **This is not a loan.** No interest. The vault does not lend another player's funds, and a draw cannot go above your available balance. A later tip, including any extra past a draw, increases your balance. A loan bot rejects that extra. This locker accepts it.

It uses the Cwallet bot (**@cctip_bot**). The player sends `/tip` for an amount they choose, @cctip_bot posts the confirmation, and that message is the ledger. Degen Arena has no wallet and never sends the money.

The locker lives in a **private chat** with the bot. `/locker`, `/draw`, `/drip`, and `/faucet` in the trivia group do not show a balance or an amount. A plain tip sent in that private chat credits the sender's locker. A tip with no tag in the trivia group is still a trivia entry. `#opentab` and `#dad` are unchanged.

The sender is the username inside the confirmation (`@alice tipped @vault 1.00 USDC`), not the Telegram account that posted it (that account is @cctip_bot). If the confirmation drops the tag, the bot uses the player's own `/tip` from the previous 15 minutes, same as an Open Tab sponsor tip.

- **Add coins:** in a private chat, `/tip 1.00 USDC @YourVault`. In the trivia group, add `#locker` so it is not an entry. Only that sender's locker increases.
- **Balance:** `/locker` in private shows what is available (on the books, minus a draw @cctip_bot has not confirmed).
- **Draw:** `/draw 0.40` in private posts the line the vault account sends through @cctip_bot, `/tip 0.40 USDC @you`, the same shape as a winner payout. The amount is reserved immediately. The balance drops when @cctip_bot confirms the vault's tip. A second draw waits for that confirmation. A draw above the available balance is refused. The trivia group is not told the amount.

### Faucet

Optional, and separate from the locker. A normal tip is not a donation. Donated coins are the only faucet funds. Nothing moves a player's locker balance into the faucet.

- **Donate:** `/tip 0.50 USDC @YourVault #faucet`, through @cctip_bot like any other tip. That credit does not enter the sender's locker.
- **Pool:** `/faucet`.
- **Drip:** `/drip` pays one `FAUCET_DRIP` (default 0.10 USDC) to a player who already has a locker and whose balance is zero. The drip cannot exceed the faucet pool. It posts the same vault `/tip` line as a draw, stays pending until @cctip_bot confirms, then the faucet pool drops. The locker balance stays zero. After a drip they cannot take another until they add coins and draw back to zero. A drip is refused when they still have a balance, when one is already pending, when they have never had a locker, or when the pool is empty or short of one drip.

### Commands
The menus are kept short on purpose.

**Player menu:** `/play` `/rules` `/balance` (with the Mini App off: `/rules` `/balance` `/pot`). `/play` and `/rules` also show the current pot and the Open Tab pool.

**Admin menu (the game group's Telegram admins, plus `ADMIN_IDS` if set):** the player commands plus `/startround` `/pending` `/markpaid` `/settings`.

**`/settings`** (admins only) shows buttons: Cost to play, Pot needed to start, Your cut, Question topic, Open Tab: sponsor pot to start, Open Tab: start delay, Open Tab: prize split, Cancel round, Cancel Open Tab, Test round (free). Tap one to see its current value, then tap a preset (house cut 0/5/10/15%, topic list, countdown, split) or reply to the bot's prompt with a new value. Cancel buttons ask "Are you sure?" first. Buttons run the same logic as the typed commands below.

**Hidden but still working when typed:** `/pot` `/bigpool` `/topics` `/chatid` `/help` `/locker` `/draw` `/drip` `/faucet`, and every admin command below.

| Command | Does |
|---|---|
| `/startround` | Start a paid round (pot must meet the minimum) |
| `/cancelround` | Cancel the running paid round; refunds entrants in the group |
| `/markpaid <roundId>` | Admin fallback when a wallet confirmation was not seen |
| `/pending` | List all unpaid payout lines |
| `/setprice 0.25` | Cost to play (per entry) |
| `/setmin 1.00` | Pot needed to start |
| `/setcut 5` | Your cut, percent (0-50) |
| `/settopic Science` | Paid-round topic (`general` or one category) |
| `/setbigmin 50` | Open Tab pool threshold |
| `/setcountdown 10` | Open Tab: start delay in minutes |
| `/setbigsplit 60 30 10` | Open Tab top-3 split (descending, totals 100) |
| `/credit @user 0.25 [#opentab]` | Manually credit a tip you verified in the vault. `#locker` and `#faucet` work here too |
| `/locker` | Private chat: your locker balance. Not a loan. The group hides the number |
| `/draw 0.40` | Private chat: draw your own coins, up to the available balance. Posts the vault `/tip` line |
| `/faucet` | Private chat: donated faucet pool, and how to opt in |
| `/drip` | Private chat: one faucet drip when your locker is rinsed to zero |
| `/testround` | Free test round now: anyone plays, no entry, no pot, no payouts |
| `/cancelbig` | Cancel an Open Tab countdown or live game; pool is kept |

---

## Degens Against Decency

The second game. Free to play. No entry, no pot, no house cut. Players never pay.

- Mini App only (needs `PUBLIC_URL`): hands must stay private, and a group chat cannot show a private hand. In chat mode `/dad` explains this and does nothing.
- An admin opens a lobby with `/settings` > Start Degens Against Decency, or the hidden `/dad` (optional points to win: `/dad 7`, 1-15, remembered). Players tap Join (3 to 10). It starts when the admin taps Start now or when the lobby countdown ends. Fewer than 3: the game is called off.
- Each round: one judge (rotates in join order), one prompt card. Everyone else plays one card from their 7-card hand in the Mini App. The judge gets no hand that round; their cards wait for next round.
- The group sees the prompt, "X of Y answers in", then the answers shuffled with no names. The judge picks with the number buttons (or in the Mini App). That card's owner gets 1 point. First to the target wins (default 5).
- Timers: players who miss the card timer sit the round out. A judge who misses the pick timer scores nobody. Two rounds in a row with no cards end the game.
- Never runs at the same time as a trivia round or Open Tab. `/cancelround` (or Cancel round in `/settings`) stops it.
- Optional sponsored prize, same model as Open Tabs: tips to the vault tagged `#dad` (`DAD_TAG`) go to a separate DA&D pool, never to balances. `/credit @user 5 #dad` is the manual backup. When a game ends with a winner, the whole DA&D pool becomes a pending prize (shows in `/pending`, mark with `/markpaid` or the vault's tip confirmation). Exact tie splits it. Empty pool: bragging rights only, and nothing is written. A cancelled game leaves the pool for the next one.
- Cards live in `data/dad-deck.json` (prompts use `_____` for the blank).

## Project layout
```
src/
  index.ts        entry point (dotenv, wiring)
  bot.ts          grammY handlers, paid rounds, Open Tab lifecycle
  settingsMenu.ts /settings buttons: callback parsing, presets, admin gating, reply prompts
  game.ts         live question loop, server-side timing; chat buttons or Mini App mode
  webServer.ts    HTTP: Mini App static files, JSON API, /healthz
  initData.ts     Telegram WebApp initData HMAC validation
  miniapp.ts      t.me Mini App links and Play buttons
  tipParser.ts    pure @cctip_bot confirmation + /tip command parsers
  tipLedger.ts    applies a tip: entry credit vs sponsor pool, dedupe
  locker.ts       personal locker and faucet: own coins, draws, opted-in drips
  scoring.ts      standings, tiebreak, tie groups, answer gate
  pot.ts          pot math, prize allocation, splits
  bigGame.ts      sponsor-pool threshold, free-join lobby
  db.ts           SQLite schema and queries
  config.ts       env loading and defaults
  groupSetup.ts   self-configuration: adopt/lock the game group, admins from the group, setup status
  welcome.ts      pinned "how to play" welcome: copy, Play/Rules buttons, duplicate check, pin
  questions.ts    question bank loading and shuffling
  topics.ts       general trivia vs an alternate topic, and funder topics
  autopay.ts      match a vault /tip to a pending prize or refund
  texts.ts        all user-facing copy (/rules, announcements, payout lines)
  money.ts        integer micro-USDC helpers
public/               Mini App (index.html, app.js, styles.css)
data/questions.json   50 general-knowledge questions
tests/                vitest suites
```

## Notes and limits
- Players need a Telegram **username**, because payouts are `/tip … @username` and @cctip_bot confirmations name users by username.
- Money is stored as integer micro-USDC, so balances never have float rounding errors.
- If the bot restarts mid-game, the round is marked `interrupted` on startup. Paid entries go back to players' balances, and a reserved Open Tab pool is restored.
- One game at a time. An Open Tab that becomes ready during a paid round starts after it ends.
- Answer time is measured on the server. In chat mode it runs from when Telegram accepts the question to when the button press arrives; in the Mini App from when the server opens the question to when the answer reaches it (the app fetches the question the moment it opens). Network latency is part of everyone's time.
