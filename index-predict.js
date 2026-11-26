// table-tennis/index-predict.js
// Focused on Over/Under 3.5 Sets / 74.5 Points predictions.
// Setka Cup has no public odds feed, so match-winner value betting (which
// requires market odds) is disabled. O/U predictions only need Elo + win rate,
// both of which we get directly from Setka Cup's API.
//
// PERF: finished results scrape now runs in the background AFTER predictions
// are sent — so Telegram alerts go out immediately, then DB catches up.

import { bootstrapElo } from "./services/elo-bootstrap.js";
import { generateOverUnderPredictions } from "./services/over-under-predictor.js";
import {
  sendValueBetAlert,
  sendDailyReport,
  sendOverUnderAlert,
} from "./services/telegramAlerts.js";
import UnifiedTableTennisScraper from "./scrapers/unified-scraper.js";
import pool from "./db/client.js";
import dotenv from "dotenv";

dotenv.config();

// ── CONFIG ────────────────────────────────────────────────────────────────────
// Run with: npm start -- --quick  (skips Elo bootstrap + scrape)
const QUICK_MODE = process.argv.includes("--quick") || false;
// ──────────────────────────────────────────────────────────────────────────────

// ── TIME HELPERS ──────────────────────────────────────────────────────────────
function toDisplayTime(utcTimeStr) {
  if (!utcTimeStr) return "Unknown";
  const date = new Date(utcTimeStr);
  date.setHours(date.getHours() + 2);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

function toDisplayDateTime(utcTimeStr) {
  if (!utcTimeStr) return "Unknown";
  const date = new Date(utcTimeStr);
  date.setHours(date.getHours() + 2);
  return date.toISOString().replace("T", " ").slice(0, 16);
}

function endOfTodayUTC() {
  const end = new Date();
  end.setUTCHours(23, 59, 59, 999);
  return end;
}
// ──────────────────────────────────────────────────────────────────────────────

async function getDatabaseStats() {
  const [players, matches, ratings, upcoming] = await Promise.all([
    pool.query("SELECT COUNT(*) as count FROM players"),
    pool.query(
      "SELECT COUNT(*) as count FROM matches WHERE status = 'upcoming'",
    ),
    pool.query(
      "SELECT COUNT(DISTINCT player_id) as count FROM player_ratings WHERE effective_date > NOW() - INTERVAL '30 days'",
    ),
    pool.query(
      "SELECT COUNT(*) as count FROM matches WHERE status = 'upcoming' AND scheduled_at > NOW() AND scheduled_at < NOW() + INTERVAL '7 days'",
    ),
  ]);

  return {
    totalPlayers: parseInt(players.rows[0].count),
    totalMatches: parseInt(matches.rows[0].count),
    activePlayers: parseInt(ratings.rows[0].count),
    upcomingMatches: parseInt(upcoming.rows[0].count),
  };
}

async function getTopPlayers() {
  const { rows } = await pool.query(`
    SELECT p.name, r.rating_value
    FROM player_ratings r
    JOIN players p ON r.player_id = p.id
    WHERE r.effective_date = CURRENT_DATE
    ORDER BY r.rating_value DESC
    LIMIT 5
  `);
  return rows;
}

async function getUpcomingMatchesForOU() {
  const now = new Date();
  const endOfDay = endOfTodayUTC();

  console.log(
    `   Window: ${now.toISOString()} → ${endOfDay.toISOString()} (UTC)`,
  );

  const { rows } = await pool.query(
    `
    SELECT
      m.id,
      m.external_id,
      m.scheduled_at,
      t.name as tournament,
      p_a.name as player_a,
      p_b.name as player_b,
      r_a.rating_value as rating_a,
      r_b.rating_value as rating_b,
      r_a.games_played as games_a,
      r_b.games_played as games_b
    FROM matches m
    JOIN tournaments t ON m.tournament_id = t.id
    JOIN players p_a ON m.player_a_id = p_a.id
    JOIN players p_b ON m.player_b_id = p_b.id
    LEFT JOIN player_ratings r_a ON p_a.id = r_a.player_id
      AND r_a.effective_date = CURRENT_DATE
    LEFT JOIN player_ratings r_b ON p_b.id = r_b.player_id
      AND r_b.effective_date = CURRENT_DATE
    WHERE m.status = 'upcoming'
      AND m.scheduled_at > NOW()
      AND m.scheduled_at <= $1
      AND t.name NOT ILIKE '%team%'
      AND t.name NOT ILIKE '%mixed%'
      AND t.name NOT ILIKE '%doubles%'
    ORDER BY m.scheduled_at ASC
    `,
    [endOfDay.toISOString()],
  );

  return rows;
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  const startTime = Date.now();

  // Hoisted so the finally block can always await it
  let resultsScrapePromise = Promise.resolve();

  console.log("🏓 Table Tennis Over/Under Predictor");
  console.log(
    `📅 ${new Date().toLocaleDateString()}  🕐 ${toDisplayTime(new Date().toISOString())} (UTC+2)`,
  );

  if (QUICK_MODE) {
    console.log(
      "⚡ QUICK MODE: Using existing data (skip bootstrap + scrape)\n",
    );
  } else {
    console.log("🔄 FULL MODE: Refresh Elo + scrape fresh data\n");
  }

  try {
    // ── Step 1: Refresh Elo ratings ──────────────────────────────────────────
    if (!QUICK_MODE) {
      console.log("🔄 Refreshing Elo ratings (last 7 days)...");
      try {
        await bootstrapElo(7);
        console.log("✅ Elo ratings refreshed\n");
      } catch (eloErr) {
        console.warn(`⚠️ Elo refresh failed: ${eloErr.message}\n`);
      }
    } else {
      console.log("⏭️ Skipping Elo refresh (using existing ratings)\n");
    }

    // ── Step 2: Scrape upcoming + fire results in background ─────────────────
    if (!QUICK_MODE) {
      console.log("🔍 Scraping fresh matches...");
      const scraper = new UnifiedTableTennisScraper();
      await scraper.init();

      const upcoming = await scraper.scrapeAllSources();
      await scraper.saveMatchesToDB(upcoming);
      console.log(`✅ Scraped ${upcoming.length} upcoming matches`);

      // Fire finished results scrape in the background — don't block predictions
      console.log(
        "📊 Fetching recent finished results (background, non-blocking)...",
      );
      resultsScrapePromise = scraper
        .scrapeFinishedResults(3)
        .then((finished) => scraper.saveResultsToDB(finished))
        .then((count) =>
          console.log(`[BG] ✅ Finished results saved: ${count} rows`),
        )
        .catch((err) =>
          console.warn(`[BG] ⚠️ Results scrape failed: ${err.message}`),
        );

      // Close scraper connection — pool stays open for DB ops
      await scraper.close();
      console.log(); // blank line
    } else {
      console.log("⏭️ Skipping scrape (using existing data)\n");
    }

    // ── Step 3: Database stats ───────────────────────────────────────────────
    const stats = await getDatabaseStats();
    console.log("📊 Database Status:");
    console.log(`   • Total Players: ${stats.totalPlayers.toLocaleString()}`);
    console.log(`   • Total Matches: ${stats.totalMatches.toLocaleString()}`);
    console.log(
      `   • Upcoming (7d): ${stats.upcomingMatches.toLocaleString()}`,
    );
    console.log(
      `   • Active Players (30d): ${stats.activePlayers.toLocaleString()}\n`,
    );

    const topPlayers = await getTopPlayers();
    if (topPlayers.length > 0) {
      console.log("🏆 Top 5 Players by Elo:");
      topPlayers.forEach((p, i) => {
        const name =
          p.name.length > 35 ? p.name.substring(0, 32) + "..." : p.name;
        console.log(`   ${i + 1}. ${name}: ${Math.round(p.rating_value)}`);
      });
      console.log();
    }

    // ── Step 4: Generate Over/Under predictions ──────────────────────────────
    console.log("📐 Generating Over/Under predictions...");
    const matches = await getUpcomingMatchesForOU();
    console.log(`   Candidate matches (today only): ${matches.length}`);

    if (matches.length === 0) {
      console.log("   No upcoming matches found for today.");
      const runtime = ((Date.now() - startTime) / 1000).toFixed(1);
      console.log(`\n✅ Daily run complete (${runtime}s)`);
      console.log(`   📐 O/U signals: 0`);
      return;
    }

    const ouPredictions = await generateOverUnderPredictions(matches);
    console.log(`   Found ${ouPredictions.length} qualified O/U signals\n`);

    // ── Step 5: Display ALL signals + TOP 4 UNIQUE picks ─────────────────────
    if (ouPredictions.length > 0) {
      const allPicks = ouPredictions.slice(0, 15);

      console.log(`📊 ALL ${allPicks.length} O/U SIGNALS (sorted by score):\n`);

      for (let i = 0; i < allPicks.length; i++) {
        const p = allPicks[i];
        const displayTime = toDisplayTime(p.scheduledAt);
        const starEmoji = "⭐".repeat(p.stars || 1);

        console.log(
          `  ${i + 1}. ${p.playerA} vs ${p.playerB} @ ${displayTime} (UTC+2)`,
        );
        console.log(`     ${p.tournament || "Setka Cup"}`);
        console.log(
          `     Elo: ${p.ratingA} vs ${p.ratingB} (gap: ${p.eloDiff}) | Games: ${p.gamesA || 0} vs ${p.gamesB || 0}`,
        );
        console.log(
          `     Win rates: ${p.winRateA}% vs ${p.winRateB}% ${p.winRateGapFlag ? "⚖️ BALANCED" : ""}`,
        );
        console.log(
          `     Sets: ${p.sets.recommendation} (${p.sets.probOver}%) | Confidence: ${p.confidence} ${starEmoji} | Score: ${p.compositeScore}/100`,
        );
        console.log();
      }

      // ── Get TOP 4 UNIQUE picks (no duplicate players) ──────────────────────
      const uniquePicks = [];
      const seenPlayers = new Set();

      for (const p of ouPredictions) {
        if (!seenPlayers.has(p.playerA) && !seenPlayers.has(p.playerB)) {
          uniquePicks.push(p);
          seenPlayers.add(p.playerA);
          seenPlayers.add(p.playerB);
        }
        if (uniquePicks.length >= 4) break;
      }

      console.log(
        `🎯 TOP ${uniquePicks.length} UNIQUE PICKS (no duplicate players):\n`,
      );

      for (let i = 0; i < uniquePicks.length; i++) {
        const p = uniquePicks[i];
        const displayTime = toDisplayTime(p.scheduledAt);
        const starEmoji = "⭐".repeat(p.stars || 1);

        console.log(
          `  ${i + 1}. ${p.playerA} vs ${p.playerB} @ ${displayTime} (UTC+2)`,
        );
        console.log(`     ${p.tournament || "Setka Cup"}`);
        console.log(
          `     Elo: ${p.ratingA} vs ${p.ratingB} (gap: ${p.eloDiff}) | Games: ${p.gamesA || 0} vs ${p.gamesB || 0}`,
        );
        console.log(
          `     Win rates: ${p.winRateA}% vs ${p.winRateB}% ${p.winRateGapFlag ? "⚖️ BALANCED" : ""}`,
        );
        console.log(
          `     Sets: ${p.sets.recommendation} (${p.sets.probOver}%) | Points: ${p.points.recommendation}`,
        );
        console.log(
          `     Confidence: ${p.confidence} ${starEmoji} | Score: ${p.compositeScore}/100`,
        );
        console.log(`     📝 ${p.narrative}`);
        console.log();
      }

      // ── Step 6: Send TOP 4 UNIQUE to Telegram ──────────────────────────────
      console.log(
        `📨 Sending top ${uniquePicks.length} UNIQUE O/U predictions to Telegram...`,
      );

      for (const prediction of uniquePicks) {
        prediction.displayTime = toDisplayTime(prediction.scheduledAt);
        prediction.displayDateTime = toDisplayDateTime(prediction.scheduledAt);

        await sendOverUnderAlert(prediction);
        await new Promise((r) => setTimeout(r, 1500));
      }

      console.log(`✅ Sent ${uniquePicks.length} alerts`);
    } else {
      console.log("📊 No qualified O/U predictions found today.");
    }

    // ── Step 7: Daily report ─────────────────────────────────────────────────
    const runtime = ((Date.now() - startTime) / 1000).toFixed(1);
    const summaryStats = {
      totalMatches: matches.length || 0,
      valueBets: ouPredictions.length || 0,
      topMatch:
        ouPredictions.length > 0
          ? `${ouPredictions[0].playerA} vs ${ouPredictions[0].playerB}`
          : null,
      topEdge:
        ouPredictions.length > 0
          ? `${ouPredictions[0].confidence} (${ouPredictions[0].compositeScore}/100)`
          : null,
      activePlayers: stats.activePlayers,
      avgElo: topPlayers.length
        ? Math.round(
            topPlayers.reduce((sum, p) => sum + p.rating_value, 0) /
              topPlayers.length,
          )
        : 1650,
      runtime,
    };

    await sendDailyReport(summaryStats);

    console.log(`\n✅ Daily run complete (${runtime}s)`);
    console.log(`   📊 Candidate matches: ${matches.length}`);
    console.log(`   📐 O/U signals: ${ouPredictions.length}`);
    console.log(`   📨 Top alerts sent: ${Math.min(ouPredictions.length, 4)}`);
    console.log(`   🔄 Background results scrape still running...`);
  } catch (err) {
    console.error("❌ Fatal error:", err.message);
    console.error(err.stack);
  } finally {
    // Wait for background results scrape to finish before closing the pool
    console.log("\n⏳ Waiting for background results scrape to finish...");
    await resultsScrapePromise;
    await pool.end().catch(() => {});
    console.log("🏁 Done.");
  }
}

main().catch(console.error);
