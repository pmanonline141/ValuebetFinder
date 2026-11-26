# Football 3-In-A-Row Daily Prediction & Value-Betting Bot

An automated scheduled prediction bot that scans upcoming football fixtures, simulates goal sequences to estimate the calibrated probability that a match will **NOT** witness 3 consecutive unanswered goals, extracts fair value against bookmaker Under 2.5 totals, and pushes ranked top picks directly to Telegram.

---

## 1. Exact Target Definition

A **"3-in-a-row"** event occurs when one team scores three consecutive goals in a match without the opponent scoring between the first and third of those goals.

The bot predicts the complement: **NO 3-in-a-row** (Target = 1).

### Outcome Rules:
- **Target = 1 (Win / Positive)**: The match ends **WITHOUT** any 3-in-a-row event (neither team scored 3 unanswered goals).
- **Target = 0 (Loss / Streak)**: A 3-in-a-row streak occurred (e.g. `[A, A, A]` or `[B, A, A, A]`).
- **Mathematical Floor**: Any match with 2 or fewer total goals (0-0, 1-0, 0-1, 1-1, 2-0, 0-2) is **guaranteed NO**.
- **Under 2.5 Totals Link**: Implied fair market $P(\text{Under 2.5})$ serves as a mathematical floor for $P(\text{NO})$.
- **Event Timeline Ordering**: Goal order is sorted by elapsed minute, then extra time minute. Disallowed/VAR cancelled goals and penalty shootout goals are strictly excluded. Own goals are assigned to the benefiting team.

---

## 2. Supported Leagues & Competitions (24+ Competitions)

The bot integrates **API-Football (api-sports.io)**, **The Odds API**, and **football-data.org** across all major domestic and international competitions:

| Category | Competition | Country / Region | API-Football ID | The Odds API Key |
| :--- | :--- | :--- | :--- | :--- |
| **Top 5 Europe** | Premier League | England | 39 | `soccer_epl` |
| | La Liga | Spain | 140 | `soccer_spain_la_liga` |
| | Bundesliga | Germany | 78 | `soccer_germany_bundesliga` |
| | Serie A | Italy | 135 | `soccer_italy_serie_a` |
| | Ligue 1 | France | 61 | `soccer_france_ligue_one` |
| **Nordic & Benelux** | Eliteserien | Norway | 103 | `soccer_norway_eliteserien` |
| | Superliga | Denmark | 119 | `soccer_denmark_superliga` |
| | Jupiler Pro League | Belgium | 144 | `soccer_belgium_first_div` |
| | Eredivisie | Netherlands | 88 | `soccer_netherlands_eredivisie` |
| **Other Top Europe** | Primeira Liga | Portugal | 94 | `soccer_portugal_primeira_liga` |
| | Championship | England | 40 | `soccer_efl_champ` |
| | Premiership | Scotland | 179 | `soccer_spl` |
| | Süper Lig | Turkey | 203 | `soccer_turkey_super_league` |
| | Austrian Bundesliga | Austria | 218 | `soccer_austria_bundesliga` |
| | Swiss Super League | Switzerland | 207 | `soccer_switzerland_superleague` |
| **Americas** | Série A | Brazil | 71 | `soccer_brazil_campeonato` |
| | Major League Soccer | USA | 253 | `soccer_usa_mls` |
| | Copa Libertadores | South America | 13 | `soccer_conmebol_copa_libertadores` |
| **European Cups** | UEFA Champions League | Europe | 2 | `soccer_uefa_champs_league` |
| | UEFA Europa League | Europe | 3 | `soccer_uefa_europa_league` |
| | UEFA Europa Conference League | Europe | 848 | `soccer_uefa_europa_conference_league` |
| **International** | UEFA Nations League | Europe / World | 5 | `soccer_uefa_nations_league` |
| | FIFA World Cup Qualification | World | 32 | `soccer_fifa_world_cup` |
| | Africa Cup of Nations Qualifiers | Africa | 36 | *(Fair odds shown)* |

---

## 3. How the Daily Bot Works

```
┌─────────────────────────────────────────────────────────────────┐
│                    Scheduled Scan (index-football.js)           │
└─────────────────────────────────────────────────────────────────┘
                               │
            1. Fetch Upcoming Fixtures (API-Football)
            • 24h window (adaptive widening up to 168h if empty)
            • 1 request per day covers all 24+ leagues
                               │
            2. Ingest Market Odds & Under 2.5 (The Odds API)
            • Pinnacle / Bet365 / Unibet margin removal
            • Extract Under 2.5 floor probability
                               │
            3. Goal-Process Monte Carlo Simulation
            • 2,000 sequence draws interleaving Poisson Poisson arrivals
            • Blended with calibrated Regularized Logistic Baseline
                               │
            4. 5-Factor Composite Scoring & Tier Ranking
            • Calibrated P(NO)
            • Model-Market Agreement vs Under 2.5 floor
            • Model Consensus & Data Reliability
            • Tiers: LOW ⭐⭐ | MEDIUM ⭐⭐⭐ | HIGH ⭐⭐⭐⭐ | ELITE ⭐⭐⭐⭐⭐
                               │
            5. Telegram Pick Alerts & Daily Summary
            • Form bars, top 3 drivers, kickoff, H2H, fair odds
            • Persisted to PostgreSQL (football_picks)
                               │
            6. Post-Match Result Grading & Auto-Suppression
            • Chronological goal order labeling
            • Rolling Brier score & hit rate tracking
            • Auto-suppresses picks if Brier > 0.22
```

---

## 4. Setup & Running

### Requirements
- **Node.js** v18+ (tested on v22)
- PostgreSQL database (e.g. Neon serverless URL in `.env`)
- API Keys in `.env`:
  ```ini
  TELEGRAM_BOT_TOKEN=your_telegram_bot_token
  TELEGRAM_CHAT_ID=your_chat_id
  API_FOOTBALL_KEY=your_apisports_key
  ODDS_API_KEY=your_odds_api_key
  FOOTBALL_DATA_API_KEY=your_football_data_key
  DATABASE_URL=postgresql://user:pass@host/db?sslmode=require
  ```

### Quick Commands

```powershell
# 1. Run dry-run scan (console output only, no Telegram/DB writes)
npm run football:dry
# or: node index-football.js --dry-run

# 2. Run live scan (scores matches, records to DB, sends Telegram alerts)
npm run football

# 3. Grade finished matches (labels outcomes, updates Brier & hit rate)
npm run football:grade

# 4. Start persistent Telegram bot daemon (with interactive commands)
npm run football:bot
# or: node bot-football.js

# 5. Run all unit & integration tests (built-in Node test runner)
npm run test:football
```

---

## 5. Telegram Bot Commands

When running `bot-football.js`, you can interact with the bot in Telegram:
- `/picks` — View the top upcoming football picks for the next 24 hours.
- `/scan` — Trigger an immediate live scan of upcoming fixtures.
- `/report` — Get the latest daily report, live hit rate, and rolling Brier score.
- `/status` — View system health, database connection, and auto-suppression status.
- `/help` — View available commands and explanation of tiers.

---

## 6. Railway & Cloud Deployment

The repository includes a ready-to-deploy `railway.json` configuration:

- **Cron Jobs**:
  - `0 7 * * *` (07:00 UTC) — Morning scan & daily picks
  - `0 14 * * *` (14:00 UTC) — Pre-kickoff afternoon scan
- **Start Command**: `node bot-football.js` (keeps Telegram daemon active)
- **Restart Policy**: `ON_FAILURE` (max 5 retries)

---

## 7. Test Suite

Run the full suite with:
```powershell
node --test tests/football-labeling.test.js tests/football-picks-selector.test.js tests/football-leakage.test.js tests/football-tracker.test.js
```
- **Labeling Tests** (10 tests): Verifies 0-0, <=2 goals, clean sweeps, 3-1 interrupted vs streak sequences, stoppage time, own goals, and shootout exclusion.
- **Leakage Tests** (6 tests): Mathematical verification that features computed for match $M$ are strictly identical regardless of past or future call order.
- **Selector Tests** (3 tests): Verifies composite scoring, star ranking, and Under 2.5 market floor checks.
- **Tracker Tests** (17 tests): Verifies Brier contributions, rolling performance, win/loss grading, and auto-suppression thresholds.
# ValuebetFinder
