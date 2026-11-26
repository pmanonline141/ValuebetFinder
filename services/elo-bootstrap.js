// table-tennis/services/elo-bootstrap.js
// Uses tabletennis.setkacup.com REAL API (verified) for historical results.
// statusId 3 = finished match. player1Score/player2Score = SETS won (not points).

import axios from "axios";
import pool from "../db/client.js";
import { updateElo } from "../utils/elo.js";

const DELAY = (ms) => new Promise((r) => setTimeout(r, ms));

function progress(label, current, total, extra = "") {
  const pct = Math.round((current / total) * 100);
  const filled = Math.round(pct / 2);
  const bar = "█".repeat(filled) + "░".repeat(50 - filled);
  process.stdout.write(
    `\r${label} [${bar}] ${pct}% (${current}/${total}) ${extra}   `,
  );
}

const SETKA_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
  Referer: "https://tabletennis.setkacup.com/",
};

function fullName(p) {
  if (!p) return null;
  const f = (p.firstName || "").trim();
  const l = (p.lastName || "").trim();
  return `${f} ${l}`.trim();
}

// ── Fetch one day's tournaments (includes finished matches with statusId 3) ──
async function fetchDay(dateStr) {
  const url = `https://tabletennis.setkacup.com/api/Tournaments/en?date=${dateStr}&`;
  try {
    const resp = await axios.get(url, {
      headers: SETKA_HEADERS,
      timeout: 15000,
    });
    return Array.isArray(resp.data) ? resp.data : [];
  } catch (_) {
    return [];
  }
}

// ── Extract finished match results from a day's tournaments ──────────────────
async function fetchResults(daysBack) {
  const results = [];

  for (let d = 1; d <= daysBack; d++) {
    const date = new Date();
    date.setDate(date.getDate() - d);
    const dateStr = date.toISOString().split("T")[0];

    const tournaments = await fetchDay(dateStr);

    for (const tourn of tournaments) {
      for (const m of tourn.matches || []) {
        // Only finished matches with a clear winner
        if (m.statusId !== 3 || !m.winner) continue;

        const home = fullName(m.player1);
        const away = fullName(m.player2);
        const homeSets = parseInt(m.player1Score);
        const awaySets = parseInt(m.player2Score);

        if (!home || !away || isNaN(homeSets) || isNaN(awaySets)) continue;
        if (homeSets === awaySets) continue; // no draws in TT

        results.push({
          home,
          away,
          homeScore: homeSets,
          awayScore: awaySets,
          date: dateStr,
        });
      }
    }

    progress("Setka Cup", d, daysBack, `${results.length} results`);
    await DELAY(250);
  }

  console.log(
    `\n✅ Fetched ${results.length} completed matches from Setka Cup`,
  );
  return results.reverse(); // oldest first for correct Elo ordering
}

// ── Players batch upsert ──────────────────────────────────────────────────────
async function batchGetOrCreatePlayers(names) {
  const unique = [...new Set(names.map((n) => n.substring(0, 100)))];
  if (unique.length === 0) return new Map();

  const placeholders = unique.map((_, i) => `($${i + 1})`).join(", ");
  await pool.query(
    `INSERT INTO players (name) VALUES ${placeholders} ON CONFLICT (name) DO NOTHING`,
    unique,
  );

  const res = await pool.query(
    `SELECT id, name FROM players WHERE name = ANY($1)`,
    [unique],
  );
  const map = new Map();
  for (const row of res.rows) map.set(row.name, row.id);
  return map;
}

// ── Ratings batch save ────────────────────────────────────────────────────────
async function batchSaveRatings(ratingCache, playerIdMap) {
  const entries = [...ratingCache.entries()];
  if (entries.length === 0) return;
  const BATCH = 500;

  for (let i = 0; i < entries.length; i += BATCH) {
    const slice = entries.slice(i, i + BATCH);
    const vals = [],
      params = [];
    let idx = 1;

    for (const [name, { rating, games }] of slice) {
      const id = playerIdMap.get(name);
      if (!id) continue;
      vals.push(`($${idx++}, $${idx++}, $${idx++}, CURRENT_DATE)`);
      params.push(id, Math.round(rating), games);
    }

    if (vals.length === 0) continue;

    await pool.query(
      `INSERT INTO player_ratings (player_id, rating_value, games_played, effective_date)
       VALUES ${vals.join(", ")}
       ON CONFLICT (player_id, effective_date)
       DO UPDATE SET rating_value = EXCLUDED.rating_value, games_played = EXCLUDED.games_played`,
      params,
    );

    progress(
      "Saving ratings",
      Math.min(i + BATCH, entries.length),
      entries.length,
      "",
    );
  }
  console.log();
}

// ── Main ──────────────────────────────────────────────────────────────────────
export async function bootstrapElo(daysBack = 90) {
  console.log(
    `\n[ELO Bootstrap] Processing last ${daysBack} days (Setka Cup)...`,
  );
  const t0 = Date.now();

  const results = await fetchResults(daysBack);

  if (results.length === 0) {
    console.log("[ELO Bootstrap] ⚠️ No data found — ratings unchanged.");
    return;
  }

  // Batch-create players
  console.log("\n[ELO Bootstrap] Creating players in bulk...");
  const allNames = results.flatMap((r) => [r.home, r.away]);
  const playerMap = await batchGetOrCreatePlayers(allNames);
  console.log(`✅ ${playerMap.size} unique players`);

  // Compute Elo
  console.log("\n[ELO Bootstrap] Computing Elo ratings...");
  const ratingCache = new Map();
  const getR = (name) => ratingCache.get(name) || { rating: 1500, games: 0 };

  for (let i = 0; i < results.length; i++) {
    const m = results[i];
    const rA = getR(m.home);
    const rB = getR(m.away);
    const kA = rA.games < 30 ? 24 : rA.games < 100 ? 20 : 16;
    const kB = rB.games < 30 ? 24 : rB.games < 100 ? 20 : 16;

    try {
      const upd = updateElo({
        ratingA: rA.rating,
        ratingB: rB.rating,
        winner: m.homeScore > m.awayScore ? "A" : "B",
        setsA: m.homeScore,
        setsB: m.awayScore,
        kFactor: (kA + kB) / 2,
      });
      ratingCache.set(m.home, { rating: upd.newRatingA, games: rA.games + 1 });
      ratingCache.set(m.away, { rating: upd.newRatingB, games: rB.games + 1 });
    } catch (_) {}

    if (i % 200 === 0 || i === results.length - 1)
      progress(
        "Computing Elo",
        i + 1,
        results.length,
        `${ratingCache.size} players rated`,
      );
  }
  console.log();

  // Save ratings
  console.log("\n[ELO Bootstrap] Saving ratings to DB...");
  await batchSaveRatings(ratingCache, playerMap);

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\n✅ Done in ${elapsed}s`);
  console.log(`   Matches processed : ${results.length}`);
  console.log(`   Players rated     : ${ratingCache.size}`);

  const top10 = [...ratingCache.entries()]
    .sort((a, b) => b[1].rating - a[1].rating)
    .slice(0, 10);
  console.log("\n🏆 Top 10 players:");
  top10.forEach(([name, { rating, games }], i) => {
    console.log(
      `  ${i + 1}. ${name.padEnd(25)} ${Math.round(rating)} Elo  (${games} games)`,
    );
  });

  const { rows } = await pool.query(
    "SELECT COUNT(*) as cnt FROM player_ratings WHERE effective_date = CURRENT_DATE",
  );
  console.log(`\n📦 DB check: ${rows[0].cnt} rating rows saved for today`);
}

const isMain = process.argv[1].endsWith("elo-bootstrap.js");
if (isMain) {
  const days = parseInt(process.argv[2] || "90");
  bootstrapElo(days)
    .then(() => pool.end())
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}

export default bootstrapElo;
