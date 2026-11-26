// tennis/scrapers/fixtures-scraper.js
// Fetches tennis matches - only upcoming matches within next 10-20 hours
// Uses batch processing to avoid database timeouts

import axios from "axios";
import pool from "../db/client.js";

const RAPIDAPI_KEY = process.env.RAPIDAPI_TENNIS_KEY;
const RAPIDAPI_HOST = "tennis-api-atp-wta-itf.p.rapidapi.com";

const HEADERS = {
  "x-rapidapi-key": RAPIDAPI_KEY,
  "x-rapidapi-host": RAPIDAPI_HOST,
  "Content-Type": "application/json",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function playerName(p) {
  if (!p) return null;
  if (typeof p === "string") return p.trim();
  return (
    p.name ||
    p.fullName ||
    `${p.firstName || ""} ${p.lastName || ""}`.trim() ||
    null
  );
}

function detectSurface(raw = "") {
  const s = (raw || "").toLowerCase();
  if (s.includes("clay")) return "Clay";
  if (s.includes("grass")) return "Grass";
  if (s.includes("carpet") || s.includes("indoor")) return "Carpet";
  return "Hard";
}

function detectTour(tournamentName = "") {
  const t = (tournamentName || "").toLowerCase();
  if (t.includes("wta") || t.includes("women")) return "WTA";
  if (t.includes("itf")) return "ITF";
  return "ATP";
}

// ── Fetch fixtures for a specific date ──────────────────────────────────────
async function fetchFixturesForDate(dateStr) {
  try {
    const url = `https://${RAPIDAPI_HOST}/tennis/v2/fixtures/date/${dateStr}`;
    const resp = await axios.get(url, { headers: HEADERS, timeout: 12000 });
    const data = resp.data;
    return (
      data?.result?.matches ||
      data?.result ||
      data?.matches ||
      (Array.isArray(data) ? data : [])
    );
  } catch (err) {
    if (err.response?.status === 404) return [];
    console.warn(`[Fixtures] Date ${dateStr}: ${err.message}`);
    return [];
  }
}

// ── Fetch results for a specific date ──────────────────────────────────────
async function fetchResultsForDate(dateStr) {
  try {
    const url = `https://${RAPIDAPI_HOST}/tennis/v2/results/date/${dateStr}`;
    const resp = await axios.get(url, { headers: HEADERS, timeout: 12000 });
    const data = resp.data;
    return (
      data?.result?.matches ||
      data?.result ||
      data?.matches ||
      (Array.isArray(data) ? data : [])
    );
  } catch (err) {
    if (err.response?.status === 404) return [];
    return [];
  }
}

// ── Main: scrape upcoming matches within next 10-20 hours ──────────────────
export async function scrapeUpcomingFixtures() {
  console.log("[Fixtures] Fetching upcoming matches (next 10-20 hours)...");
  const fixtures = [];

  const now = new Date();
  const currentHour = now.getHours();

  // Fetch today + tomorrow
  for (let d = 0; d <= 1; d++) {
    const date = new Date(now);
    date.setDate(date.getDate() + d);
    const dateStr = date.toISOString().split("T")[0];

    const list = await fetchFixturesForDate(dateStr);

    for (const m of list) {
      const p1 = playerName(m.player1 || m.homePlayer || m.home);
      const p2 = playerName(m.player2 || m.awayPlayer || m.away);
      if (!p1 || !p2) continue;

      let scheduledAt = m.startDate || m.date || m.startTime || null;
      let include = false;

      if (scheduledAt) {
        const matchTime = new Date(scheduledAt);
        const hoursUntilMatch = (matchTime - now) / (1000 * 60 * 60);
        // Include matches starting in 2-20 hours
        if (hoursUntilMatch >= 2 && hoursUntilMatch <= 20) {
          include = true;
        }
      } else {
        // No specific time - include if today before 4pm or tomorrow
        if (d === 0 && currentHour < 16) include = true;
        else if (d === 1 && currentHour < 20) include = true;
      }

      if (!include) continue;

      fixtures.push({
        externalId: String(
          m.id || m.matchId || `fix_${p1}_${p2}_${dateStr}`,
        ).substring(0, 150),
        player1: p1.substring(0, 200),
        player2: p2.substring(0, 200),
        tournament: (
          m.tournament?.name ||
          m.tournamentName ||
          m.competition ||
          "Unknown"
        ).substring(0, 200),
        surface: detectSurface(m.surface || m.courtType || ""),
        tour: detectTour(m.tournament?.name || m.tournamentName || ""),
        round: (m.round?.name || m.roundName || m.round || "").substring(0, 50),
        scheduledAt: scheduledAt || `${dateStr}T12:00:00Z`,
        status: "upcoming",
      });
    }

    await sleep(400);
  }

  console.log(
    `[Fixtures] ✅ Found ${fixtures.length} matches in next 10-20 hours`,
  );
  return fixtures;
}

// ── Save fixtures to DB in batches ──────────────────────────────────────────
export async function saveFixturesToDB(fixtures) {
  if (fixtures.length === 0) return 0;

  const playerIds = new Map();
  let saved = 0;
  const BATCH_SIZE = 50;

  for (const f of fixtures) {
    for (const name of [f.player1, f.player2]) {
      if (playerIds.has(name)) continue;
      const r = await pool.query(
        "INSERT INTO tennis_players (name, tour) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET tour = EXCLUDED.tour RETURNING id",
        [name, f.tour || "ATP"],
      );
      playerIds.set(name, r.rows[0].id);
    }
  }

  // Save in batches to avoid connection timeouts
  for (let i = 0; i < fixtures.length; i += BATCH_SIZE) {
    const batch = fixtures.slice(i, i + BATCH_SIZE);
    let batchSaved = 0;

    for (const f of batch) {
      try {
        await pool.query(
          `INSERT INTO tennis_matches (external_id, player1_id, player2_id, tournament, surface, tour, round, scheduled_at, status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'upcoming')
           ON CONFLICT (external_id) DO UPDATE SET
             tournament = EXCLUDED.tournament,
             surface = EXCLUDED.surface,
             scheduled_at = EXCLUDED.scheduled_at,
             status = 'upcoming'`,
          [
            f.externalId,
            playerIds.get(f.player1),
            playerIds.get(f.player2),
            f.tournament,
            f.surface,
            f.tour || "ATP",
            f.round,
            f.scheduledAt,
          ],
        );
        batchSaved++;
      } catch (_) {}
    }

    saved += batchSaved;
    console.log(
      `   Batch ${Math.ceil(i / BATCH_SIZE) + 1}: saved ${batchSaved} matches`,
    );
    await sleep(200);
  }

  console.log(`[Fixtures] ✅ Saved ${saved} fixtures`);
  return saved;
}

export default {
  scrapeUpcomingFixtures,
  saveFixturesToDB,
};
