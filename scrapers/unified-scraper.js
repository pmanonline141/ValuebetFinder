// table-tennis/scrapers/unified-scraper.js
// PRIMARY: tabletennis.setkacup.com REAL API
// Scrapes BOTH upcoming matches AND finished results (to build winner history)
// saveResultsToDB is fully batched — no more per-row queries
// statusId: 1 = upcoming, 2 = live, 3 = finished

import axios from "axios";
import pool from "../db/client.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  return `${f} ${l}`.trim() || null;
}

// ── Fetch one day's full tournament data ──────────────────────────────────────
async function fetchDay(dateStr) {
  const url = `https://tabletennis.setkacup.com/api/Tournaments/en?date=${dateStr}&`;
  try {
    const resp = await axios.get(url, {
      headers: SETKA_HEADERS,
      timeout: 15000,
    });
    return Array.isArray(resp.data) ? resp.data : [];
  } catch (err) {
    console.warn(`[TT-Scraper] Day ${dateStr} failed: ${err.message}`);
    return [];
  }
}

// ── Parse tournaments into match records ──────────────────────────────────────
function parseTournaments(tournaments, includeFinished = false) {
  const matches = [];

  for (const tourn of tournaments) {
    const tournamentName = tourn.token || tourn.divisionToken || "Setka Cup";

    for (const m of tourn.matches || []) {
      const home = fullName(m.player1);
      const away = fullName(m.player2);
      if (!home || !away || home.length < 2 || away.length < 2) continue;

      const isFinished = m.statusId === 3;
      const isUpcoming = m.statusId === 1;
      const isLive = m.statusId === 2;

      if (!includeFinished && isFinished) continue;
      if (!isFinished && !isUpcoming && !isLive) continue;

      // Determine winner for finished matches
      let winnerName = null;
      if (isFinished && m.winner) {
        winnerName = fullName(m.winner);
      } else if (
        isFinished &&
        m.player1Score != null &&
        m.player2Score != null
      ) {
        winnerName = +m.player1Score > +m.player2Score ? home : away;
      }

      matches.push({
        home: home.substring(0, 100),
        away: away.substring(0, 100),
        tournament: tournamentName.substring(0, 100),
        scheduledAt: m.startDate ? new Date(m.startDate).toISOString() : null,
        source: "SetkaCup",
        externalId: `setka_${m.id}`,
        statusId: m.statusId,
        isFinished,
        winnerName,
        homeSets: m.player1Score != null ? +m.player1Score : null,
        awaySets: m.player2Score != null ? +m.player2Score : null,
      });
    }
  }

  return matches;
}

// ── Main scraper class ────────────────────────────────────────────────────────
class UnifiedTableTennisScraper {
  async init() {
    console.log("[TT-Scraper] Scraper initialized (Setka Cup API mode)");
  }

  async close() {
    console.log("[TT-Scraper] Scraper closed");
  }

  // Scrape upcoming matches for today + tomorrow
  async scrapeAllSources() {
    console.log("[TT-Scraper] 🏓 Fetching Setka Cup upcoming matches...");
    const matches = [];

    for (let d = 0; d <= 1; d++) {
      const date = new Date();
      date.setDate(date.getDate() + d);
      const dateStr = date.toISOString().split("T")[0];
      const tournaments = await fetchDay(dateStr);
      const parsed = parseTournaments(tournaments, false); // upcoming only
      matches.push(...parsed);
      await sleep(300);
    }

    const unique = this.deduplicateMatches(matches);
    console.log(`[TT-Scraper] ✅ Setka Cup: ${unique.length} upcoming matches`);
    return unique;
  }

  // Scrape finished matches for last N days (to update winner_id and results)
  async scrapeFinishedResults(daysBack = 3) {
    console.log(
      `[TT-Scraper] 📊 Fetching finished results (last ${daysBack} days)...`,
    );
    const matches = [];

    for (let d = 1; d <= daysBack; d++) {
      const date = new Date();
      date.setDate(date.getDate() - d);
      const dateStr = date.toISOString().split("T")[0];
      const tournaments = await fetchDay(dateStr);
      const parsed = parseTournaments(tournaments, true); // include finished
      const finished = parsed.filter((m) => m.isFinished);
      matches.push(...finished);
      await sleep(300);
    }

    // Also check today's finished matches
    const todayStr = new Date().toISOString().split("T")[0];
    const todayTourns = await fetchDay(todayStr);
    const todayParsed = parseTournaments(todayTourns, true);
    matches.push(...todayParsed.filter((m) => m.isFinished));

    const unique = this.deduplicateMatches(matches);
    console.log(`[TT-Scraper] ✅ Found ${unique.length} finished matches`);
    return unique;
  }

  deduplicateMatches(matches) {
    const seen = new Map();
    for (const m of matches) {
      if (!seen.has(m.externalId)) seen.set(m.externalId, m);
    }
    return [...seen.values()];
  }

  // ── Save upcoming matches to DB ─────────────────────────────────────────────
  async saveMatchesToDB(matches) {
    if (matches.length === 0) return 0;
    console.log(
      `[TT-Scraper] Preparing ${matches.length} matches for batch insert...`,
    );

    const playerIds = new Map();
    const tournamentIds = new Map();
    const players = new Set(),
      tourns = new Set();

    for (const m of matches) {
      if (m.home) players.add(m.home);
      if (m.away) players.add(m.away);
      if (m.tournament) tourns.add(m.tournament);
    }

    for (const name of players) {
      const r = await pool.query(
        "INSERT INTO players (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET name=EXCLUDED.name RETURNING id",
        [name],
      );
      playerIds.set(name, r.rows[0].id);
    }

    for (const name of tourns) {
      const r = await pool.query(
        "INSERT INTO tournaments (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET name=EXCLUDED.name RETURNING id",
        [name],
      );
      tournamentIds.set(name, r.rows[0].id);
    }

    let inserted = 0;
    const BS = 500;

    for (let i = 0; i < matches.length; i += BS) {
      const batch = matches.slice(i, i + BS);
      const vals = [],
        ph = [];

      for (let j = 0; j < batch.length; j++) {
        const m = batch[j],
          o = j * 6;
        ph.push(
          `($${o + 1},$${o + 2},$${o + 3},$${o + 4},$${o + 5},$${o + 6})`,
        );
        vals.push(
          m.externalId.substring(0, 100),
          tournamentIds.get(m.tournament),
          playerIds.get(m.home),
          playerIds.get(m.away),
          m.scheduledAt || new Date(Date.now() + 3600000).toISOString(),
          "upcoming",
        );
      }

      const r = await pool.query(
        `INSERT INTO matches (external_id,tournament_id,player_a_id,player_b_id,scheduled_at,status)
         VALUES ${ph.join(",")} ON CONFLICT (external_id) DO NOTHING`,
        vals,
      );
      inserted += r.rowCount;
      console.log(
        `  Batch ${Math.floor(i / BS) + 1}/${Math.ceil(matches.length / BS)}: inserted ${r.rowCount}`,
      );
    }

    console.log(`[TT-Scraper] ✅ Inserted ${inserted} new matches`);
    return inserted;
  }

  // ── Save finished results — FULLY BATCHED (was: 1 query per row) ─────────────
  async saveResultsToDB(matches) {
    if (matches.length === 0) return 0;
    console.log(`[TT-Scraper] 💾 Saving ${matches.length} finished results...`);

    const players = new Set(),
      tourns = new Set();
    const playerIds = new Map(),
      tournamentIds = new Map();

    for (const m of matches) {
      if (m.home) players.add(m.home);
      if (m.away) players.add(m.away);
      if (m.winnerName) players.add(m.winnerName);
      if (m.tournament) tourns.add(m.tournament);
    }

    // ── Bulk upsert all players in one query ──────────────────────────────────
    const playerNames = [...players];
    if (playerNames.length > 0) {
      const ph = playerNames.map((_, i) => `($${i + 1})`).join(",");
      const r = await pool.query(
        `INSERT INTO players (name) VALUES ${ph}
         ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
         RETURNING id, name`,
        playerNames,
      );
      for (const row of r.rows) playerIds.set(row.name, row.id);
    }

    // ── Bulk upsert all tournaments in one query ──────────────────────────────
    const tournNames = [...tourns];
    if (tournNames.length > 0) {
      const ph = tournNames.map((_, i) => `($${i + 1})`).join(",");
      const r = await pool.query(
        `INSERT INTO tournaments (name) VALUES ${ph}
         ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
         RETURNING id, name`,
        tournNames,
      );
      for (const row of r.rows) tournamentIds.set(row.name, row.id);
    }

    // ── Batch upsert finished matches — 200 rows per batch ───────────────────
    const BS = 200;
    let updated = 0;

    for (let i = 0; i < matches.length; i += BS) {
      const batch = matches.slice(i, i + BS);
      const vals = [],
        ph = [];

      for (let j = 0; j < batch.length; j++) {
        const m = batch[j];
        const o = j * 8;
        ph.push(
          `($${o + 1},$${o + 2},$${o + 3},$${o + 4},$${o + 5},'finished',$${o + 6},$${o + 7},$${o + 8},NOW())`,
        );
        vals.push(
          m.externalId.substring(0, 100),
          tournamentIds.get(m.tournament),
          playerIds.get(m.home),
          playerIds.get(m.away),
          m.scheduledAt || new Date().toISOString(),
          m.winnerName ? (playerIds.get(m.winnerName) ?? null) : null,
          m.homeSets ?? null,
          m.awaySets ?? null,
        );
      }

      try {
        const r = await pool.query(
          `INSERT INTO matches
             (external_id, tournament_id, player_a_id, player_b_id,
              scheduled_at, status, winner_id, final_score_a, final_score_b, completed_at)
           VALUES ${ph.join(",")}
           ON CONFLICT (external_id) DO UPDATE SET
             status        = 'finished',
             winner_id     = EXCLUDED.winner_id,
             final_score_a = EXCLUDED.final_score_a,
             final_score_b = EXCLUDED.final_score_b,
             completed_at  = EXCLUDED.completed_at`,
          vals,
        );
        updated += r.rowCount;
        console.log(
          `  Batch ${Math.floor(i / BS) + 1}/${Math.ceil(matches.length / BS)}: ${r.rowCount} rows`,
        );
      } catch (err) {
        console.warn(
          `  Batch ${Math.floor(i / BS) + 1} failed: ${err.message}`,
        );
      }
    }

    console.log(`[TT-Scraper] ✅ Updated ${updated} finished results`);
    return updated;
  }
}

export default UnifiedTableTennisScraper;
