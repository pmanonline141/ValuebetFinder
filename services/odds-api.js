// services/odds-api.js
import axios from "axios";
import dotenv from "dotenv";

dotenv.config();

const ODDS_API_KEY = process.env.ODDS_API_KEY || "";
const BASE_URL = "https://api.the-odds-api.com/v4/sports";

/**
 * Fetches match odds and Under 2.5 totals for a specific sport/league.
 * @param {string} sportKey e.g. "soccer_epl", "soccer_spain_la_liga"
 */
export async function fetchLeagueOdds(sportKey) {
  if (!ODDS_API_KEY) {
    return [];
  }

  try {
    const url = `${BASE_URL}/${sportKey}/odds`;
    const resp = await axios.get(url, {
      params: {
        apiKey: ODDS_API_KEY,
        regions: "eu,uk,us",
        markets: "totals,h2h",
        oddsFormat: "decimal",
      },
      timeout: 8000,
    });
    return resp.data || [];
  } catch (err) {
    console.warn(`[Odds-API] ⚠️ Error fetching odds for ${sportKey}: ${err.message}`);
    return [];
  }
}

/**
 * Normalizes team names for fuzzy matching between API-Football and The Odds API.
 */
function cleanTeamName(name = "") {
  return name
    .toLowerCase()
    .replace(/\b(fc|cf|afc|ssc|ac|inter|real|club)\b/g, "")
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

/**
 * Finds match odds and computes Under 2.5 implied floor probability.
 */
export function extractMatchOdds(marketOddsList = [], homeTeam = "", awayTeam = "") {
  const normHome = cleanTeamName(homeTeam);
  const normAway = cleanTeamName(awayTeam);

  // Find matching event
  const matchEvent = marketOddsList.find((ev) => {
    const evHome = cleanTeamName(ev.home_team);
    const evAway = cleanTeamName(ev.away_team);
    return (
      (evHome.includes(normHome) || normHome.includes(evHome)) &&
      (evAway.includes(normAway) || normAway.includes(evAway))
    );
  });

  if (!matchEvent || !matchEvent.bookmakers || matchEvent.bookmakers.length === 0) {
    return {
      has_odds: false,
      reason: "No market odds available — showing fair model odds only.",
      under25_fair_prob: null,
      market_odds_no: null,
      market_odds_yes: null,
    };
  }

  // Iterate over bookmakers (Pinnacle, Bet365, Unibet, etc.)
  let bestUnderOdds = null;
  let matchingOverOdds = null;

  for (const bm of matchEvent.bookmakers) {
    const totalsMarket = bm.markets?.find((m) => m.key === "totals");
    if (totalsMarket) {
      const underOutcome = totalsMarket.outcomes?.find((o) => o.name === "Under" && o.point === 2.5);
      const overOutcome = totalsMarket.outcomes?.find((o) => o.name === "Over" && o.point === 2.5);

      if (underOutcome && overOutcome) {
        bestUnderOdds = underOutcome.price;
        matchingOverOdds = overOutcome.price;
        break;
      }
    }
  }

  if (bestUnderOdds && matchingOverOdds) {
    // Proportional margin removal
    const rawPUnder = 1.0 / bestUnderOdds;
    const rawPOver = 1.0 / matchingOverOdds;
    const overround = rawPUnder + rawPOver;
    const fairUnder25Prob = rawPUnder / overround;
    const marginPct = (overround - 1.0) * 100;

    return {
      has_odds: true,
      bookmaker: matchEvent.bookmakers[0].title,
      under25_odds: bestUnderOdds,
      over25_odds: matchingOverOdds,
      under25_fair_prob: parseFloat(fairUnder25Prob.toFixed(4)),
      margin_pct: parseFloat(marginPct.toFixed(2)),
      // In bookmaker markets without explicit "3-in-a-row", under 2.5 serves as rigorous floor
      market_floor_prob: parseFloat(fairUnder25Prob.toFixed(4)),
    };
  }

  return {
    has_odds: false,
    reason: "Totals market (Under 2.5) not published yet.",
    under25_fair_prob: null,
  };
}

export default { fetchLeagueOdds, extractMatchOdds };
