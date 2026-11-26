// tennis/services/tennis-predictor.js
// Value bet finder for tennis match winner
// Uses The Odds API for both fixtures and odds

import axios from "axios";
import pool from "../db/client.js";
import { expectedScore } from "./tennis-elo.js";

const ODDS_API_KEY = process.env.ODDS_API_KEY;

const MIN_EDGE_PERCENT = 3.0;
const MIN_ELO_GAMES = 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Fetch upcoming fixtures from The Odds API ──────────────────────────
async function fetchUpcomingMatches() {
  const sports = ["tennis_atp_wimbledon", "tennis_wta_wimbledon"];
  const matches = [];

  for (const sport of sports) {
    try {
      const url = `https://api.the-odds-api.com/v4/sports/${sport}/events`;
      const response = await axios.get(url, {
        params: {
          apiKey: ODDS_API_KEY,
          regions: "eu,us",
          markets: "h2h",
          dateFormat: "iso",
        },
        timeout: 10000,
      });

      const events = response.data || [];
      for (const event of events) {
        matches.push({
          id: event.id,
          player1: event.home_team || "Unknown",
          player2: event.away_team || "Unknown",
          tournament: sport,
          scheduledAt: event.commence_time || new Date().toISOString(),
        });
      }
      await sleep(500);
    } catch (err) {
      console.warn(`[Tennis-Predictor] Failed to fetch ${sport}: ${err.message}`);
    }
  }

  console.log(`   Found ${matches.length} upcoming matches from The Odds API`);
  return matches;
}

// ── Fetch odds for a specific match ──────────────────────────────────────
async function fetchOddsForMatch(eventId, player1, player2) {
  try {
    // Try the events endpoint first (most reliable)
    const url = `https://api.the-odds-api.com/v4/sports/tennis_atp_wimbledon/events/${eventId}`;

    const response = await axios.get(url, {
      params: {
        apiKey: ODDS_API_KEY,
        regions: "eu,us",
        markets: "h2h",
        dateFormat: "iso",
      },
      timeout: 10000,
    });

    const data = response.data;
    const bookmaker = data?.bookmakers?.[0];

    if (bookmaker) {
      const market = bookmaker.markets?.find((m) => m.key === "h2h");
      if (market) {
        const outcomes = market.outcomes || [];
        const home = data.home_team || player1;
        const away = data.away_team || player2;

        let odds1 = outcomes.find((o) => o.name === home)?.price;
        let odds2 = outcomes.find((o) => o.name === away)?.price;

        // Fallback: match by name
        if (!odds1 || !odds2) {
          odds1 = outcomes.find((o) => player1.toLowerCase().includes(o.name.toLowerCase()) ||
            o.name.toLowerCase().includes(player1.toLowerCase()))?.price;
          odds2 = outcomes.find((o) => player2.toLowerCase().includes(o.name.toLowerCase()) ||
            o.name.toLowerCase().includes(player2.toLowerCase()))?.price;
        }

        if (odds1 && odds2) {
          return {
            player1Odds: odds1,
            player2Odds: odds2,
            bookmaker: bookmaker.title || "Unknown",
          };
        }
      }
    }

    // Fallback: try the odds endpoint
    const oddsUrl = `https://api.the-odds-api.com/v4/sports/tennis_atp_wimbledon/events/${eventId}/odds`;
    const oddsResponse = await axios.get(oddsUrl, {
      params: {
        apiKey: ODDS_API_KEY,
        regions: "eu,us",
        markets: "h2h",
        dateFormat: "iso",
      },
      timeout: 10000,
    });

    const oddsData = oddsResponse.data;
    const oddsBookmaker = oddsData?.bookmakers?.[0];
    if (oddsBookmaker) {
      const market = oddsBookmaker.markets?.find((m) => m.key === "h2h");
      if (market) {
        const outcomes = market.outcomes || [];
        const home = oddsData.home_team || player1;
        const away = oddsData.away_team || player2;

        let odds1 = outcomes.find((o) => o.name === home)?.price;
        let odds2 = outcomes.find((o) => o.name === away)?.price;

        if (odds1 && odds2) {
          return {
            player1Odds: odds1,
            player2Odds: odds2,
            bookmaker: oddsBookmaker.title || "Unknown",
          };
        }
      }
    }
  } catch (err) {
    // If all else fails, try generic approach
    return await fetchOddsGeneric(player1, player2);
  }

  return null;
}

// ── Generic odds fetch (fallback) ──────────────────────────────────────
async function fetchOddsGeneric(player1, player2) {
  const sports = ["tennis_atp_wimbledon", "tennis_wta_wimbledon"];

  try {
    for (const sport of sports) {
      const url = `https://api.the-odds-api.com/v4/sports/${sport}/events`;
      const response = await axios.get(url, {
        params: {
          apiKey: ODDS_API_KEY,
          regions: "eu,us",
          markets: "h2h",
          dateFormat: "iso",
        },
        timeout: 10000,
      });

      const events = response.data || [];

      for (const event of events) {
        const home = event.home_team || "";
        const away = event.away_team || "";

        const p1Match = player1.toLowerCase().includes(home.toLowerCase()) ||
                       home.toLowerCase().includes(player1.toLowerCase());
        const p2Match = player2.toLowerCase().includes(away.toLowerCase()) ||
                       away.toLowerCase().includes(player2.toLowerCase());

        if (p1Match && p2Match) {
          const bookmaker = event.bookmakers?.[0];
          if (bookmaker) {
            const market = bookmaker.markets?.find((m) => m.key === "h2h");
            if (market) {
              const outcomes = market.outcomes || [];
              const odds1 = outcomes.find((o) => o.name === home)?.price;
              const odds2 = outcomes.find((o) => o.name === away)?.price;

              if (odds1 && odds2) {
                return {
                  player1Odds: odds1,
                  player2Odds: odds2,
                  bookmaker: bookmaker.title || "Unknown",
                };
              }
            }
          }
        }
      }
    }
  } catch (err) {
    console.warn(`[Tennis-Predictor] Odds fetch failed: ${err.message}`);
  }

  return null;
}

// ── Get player Elo from DB ──────────────────────────────────────────────
async function getPlayerElo(name) {
  try {
    const { rows } = await pool.query(
      `SELECT rating_value, games_played 
       FROM tennis_ratings r
       JOIN tennis_players p ON r.player_id = p.id
       WHERE p.name = $1 AND r.effective_date = CURRENT_DATE
       LIMIT 1`,
      [name],
    );

    if (rows.length === 0) {
      const { rows: fallback } = await pool.query(
        `SELECT rating_value, games_played 
         FROM tennis_ratings r
         JOIN tennis_players p ON r.player_id = p.id
         WHERE p.name = $1
         ORDER BY r.effective_date DESC
         LIMIT 1`,
        [name],
      );
      if (fallback.length === 0) return { rating: 1500, games: 0 };
      return {
        rating: parseFloat(fallback[0].rating_value) || 1500,
        games: parseInt(fallback[0].games_played) || 0,
      };
    }

    return {
      rating: parseFloat(rows[0].rating_value) || 1500,
      games: parseInt(rows[0].games_played) || 0,
    };
  } catch (_) {
    return { rating: 1500, games: 0 };
  }
}

// ── Generate predictions ──────────────────────────────────────────────────
export async function generateTennisPredictions() {
  const valueBets = [];
  const upcoming = await fetchUpcomingMatches();

  if (upcoming.length === 0) {
    return { valueBets: [], analyzed: 0 };
  }

  console.log(`   Fetching odds for ${upcoming.length} matches...`);

  let processed = 0;
  let oddsFound = 0;

  for (const match of upcoming) {
    try {
      if (processed > 0) await sleep(600);
      processed++;

      const elo1 = await getPlayerElo(match.player1);
      const elo2 = await getPlayerElo(match.player2);

      const defaultElo = { rating: 1500, games: 1 };
      const useElo1 = elo1.games < MIN_ELO_GAMES ? defaultElo : elo1;
      const useElo2 = elo2.games < MIN_ELO_GAMES ? defaultElo : elo2;

      const prob1 = expectedScore(useElo1.rating, useElo2.rating);
      const prob2 = 1 - prob1;

      const odds = await fetchOddsForMatch(match.id, match.player1, match.player2);
      if (!odds) continue;

      oddsFound++;

      const implied1 = 1 / odds.player1Odds;
      const implied2 = 1 / odds.player2Odds;
      const totalImplied = implied1 + implied2;
      const normImplied1 = implied1 / totalImplied;
      const normImplied2 = implied2 / totalImplied;

      const edge1 = ((prob1 - normImplied1) / normImplied1) * 100;
      const edge2 = ((prob2 - normImplied2) / normImplied2) * 100;

      let bet = null;
      const confidence = elo1.games > 10 && elo2.games > 10 ? "MEDIUM" : "LOW";

      if (edge1 > MIN_EDGE_PERCENT) {
        bet = {
          player1: match.player1,
          player2: match.player2,
          betOn: match.player1,
          odds: odds.player1Odds,
          modelProb: (prob1 * 100).toFixed(1),
          impliedProb: (normImplied1 * 100).toFixed(1),
          edge: edge1.toFixed(1),
          elo1: Math.round(useElo1.rating),
          elo2: Math.round(useElo2.rating),
          eloDiff: Math.abs(Math.round(useElo1.rating - useElo2.rating)),
          scheduledAt: match.scheduledAt,
          tournament: match.tournament || "Unknown",
          bookmaker: odds.bookmaker,
          confidence: confidence,
          h2hRecord: "N/A",
        };
      } else if (edge2 > MIN_EDGE_PERCENT) {
        bet = {
          player1: match.player1,
          player2: match.player2,
          betOn: match.player2,
          odds: odds.player2Odds,
          modelProb: (prob2 * 100).toFixed(1),
          impliedProb: (normImplied2 * 100).toFixed(1),
          edge: edge2.toFixed(1),
          elo1: Math.round(useElo1.rating),
          elo2: Math.round(useElo2.rating),
          eloDiff: Math.abs(Math.round(useElo1.rating - useElo2.rating)),
          scheduledAt: match.scheduledAt,
          tournament: match.tournament || "Unknown",
          bookmaker: odds.bookmaker,
          confidence: confidence,
          h2hRecord: "N/A",
        };
      }

      if (bet) {
        valueBets.push(bet);
      }
    } catch (_) {
      // Skip failed matches
    }
  }

  console.log(`   Odds found for ${oddsFound}/${upcoming.length} matches`);
  valueBets.sort((a, b) => parseFloat(b.edge) - parseFloat(a.edge));

  return { valueBets, analyzed: upcoming.length };
}

export default { generateTennisPredictions, fetchUpcomingMatches };
