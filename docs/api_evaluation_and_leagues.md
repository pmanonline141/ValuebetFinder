# Football API Comparative Evaluation & League Selection Rationale

## 1. Executive Summary

To model the **"NO 3-in-a-Row"** outcome accurately, match-level scorelines alone (e.g., 3-1 or 4-2) are insufficient. The model strictly requires **chronological goal event timestamps** (minute and extra minute) to distinguish between sequences where 3 consecutive goals occurred without response (e.g., `[Away 10', Home 25', Home 55', Home 70']` $\to$ **YES streak**) versus interrupted sequences (e.g., `[Home 15', Home 30', Away 40', Home 80']` $\to$ **NO streak**).

Below is the comparative evaluation of the three candidate data providers, followed by the selection recommendation and league coverage rationale.

---

## 2. API Comparative Evaluation Matrix

| Criterion | Football-Data.org | API-Football (api-sports.io) | Sportmonks (v3) |
| :--- | :--- | :--- | :--- |
| **Goal Event Timestamps** | ✅ Yes (`match.goals` with minute, extraMinute, scorer, team) | ✅ Yes (`response.events` with type="Goal", time.elapsed, team) | ✅ Yes (`events` include minute, extra_minute, type="goal") |
| **Historical Depth** | 10+ seasons on paid tier; 1-2 seasons on free tier | 15+ seasons (2010–present) across major leagues | 15+ seasons across top European divisions |
| **In-Match Tempo Metrics** | Limited (shots/possession only in select premium tiers) | ✅ Rich (shots, shots on target, possession %, xG on v3) | ✅ Rich (shots, dangerous attacks, ball possession %, xG) |
| **Free Tier Allowance** | 10 calls/min; 12 top competitions; 1 season history | 100 requests/day; live + historical for 1 day | 14-day free trial; restricted API calls |
| **Paid Tier Pricing** | Free: €0<br>Standard: €15/month<br>Pro: €35/month | Free: €0<br>Pro: $19/month (7,500 req/day)<br>Ultra: $39/month | Free trial: €0<br>European Plan: €39/month<br>Full: €99/month |
| **Rate Limit Headers** | Standard `X-Requests-Available-Minute` | Standard `x-ratelimit-remaining` | Standard `X-RateLimit-Remaining` |
| **Ease of Integration** | Very straightforward JSON schema; lightweight payloads | Comprehensive REST endpoints, fixture-level events & stats | Complex relation includes (`include=events;statistics;lineups`) |
| **Reliability & Uptime** | 99.5% uptime; fast cached responses | 99.9% uptime; highly robust worldwide CDN | 99.7% uptime; occasional schema version migrations |

---

## 3. Chosen Primary Provider: API-Football (api-sports.io)

### Key Decision Factors:
1. **Granular Event Timelines**: Provides minute-by-minute fixture events with sub-minute ordering, explicit own-goal flags, and penalty designations.
2. **Tempo & Expected Goals (xG) Integration**: High coverage of match statistics (possession percentage, total shots, shots on target, corner kicks, and expected goals) essential for team strength adjustments.
3. **Cost-to-Volume Ratio**: The free tier allows testing and daily updates (100 req/day), while the $19/month tier affords 7,500 requests per day—more than sufficient for automated weekly league ingestion and retraining.
4. **Fallback & Interchangeability**: Football-Data.org is maintained as a zero-cost backup for top 5 league fixtures. The codebase abstracts provider interfaces behind a unified schema (`MatchFixture`, `GoalEvent`).

---

## 4. League Selection Rationale

The system focuses on the top 5 European domestic leagues plus high-reliability second tiers. These leagues provide the highest statistical sample sizes, the lowest incidence of data anomalies, and strict refereeing/timing consistency.

### 1. English Premier League (England - `PL`)
- **Sample Size**: 380 matches per season.
- **Rationale**: High tactical intensity, transparent and standardized opta-level event feeds, and consistent tempo indicators. Historically, ~82% of matches end WITHOUT any 3-in-a-row event.

### 2. Spanish La Liga (Spain - `PD`)
- **Sample Size**: 380 matches per season.
- **Rationale**: Culturally lower goal variance and higher tactical discipline compared to Germany, presenting a distinct goal-streak distribution profile. Strong defensive baseline for calibration.

### 3. German Bundesliga (Germany - `BL1`)
- **Sample Size**: 306 matches per season (18 teams).
- **Rationale**: Higher average goals per match (~3.1 vs ~2.7 in Spain/Italy) and rapid transition play. Essential for stress-testing streak predictions in an attacking environment.

### 4. Italian Serie A (Italy - `SA`)
- **Sample Size**: 380 matches per season.
- **Rationale**: Deep tactical organization and defensive game management. Clean sheet frequencies and low-scoring profiles allow the model to capture defensive strength signals.

### 5. French Ligue 1 (France - `FL1`)
- **Sample Size**: 306 matches per season (18 teams).
- **Rationale**: Balanced league with pronounced home advantage splits and distinct schedule congestion patterns due to European cup commitments.

---

## 5. Data Hygiene & Zero-Leakage Protocol

1. **Chronological Ingestion**: All historical fixtures are indexed by kickoff timestamp (`utc_date`).
2. **Information Barrier**: To predict match $M$ at time $T$, only events and stats from matches with `utc_date < T` are accessible. No future season stats or post-match metrics inform feature calculation.
3. **Complement Target Storage**: Both `three_in_a_row_occurred` (boolean) and `no_three_in_a_row` (integer `1` or `0`) are stored explicitly to ensure unambiguous validation.
