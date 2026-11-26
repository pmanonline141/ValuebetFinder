// tests/football-picks-selector.test.js
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { evaluateAndSelectPicks } from "../services/football-picks-selector.js";

describe("Football Picks Selector Tests", () => {
  const dummyFixtures = [
    {
      fixture_id: 101,
      home_team: "Arsenal",
      away_team: "Chelsea",
      league_name: "Premier League",
      kickoff_at: new Date(Date.now() + 4 * 3600 * 1000).toISOString(),
    },
    {
      fixture_id: 102,
      home_team: "Real Madrid",
      away_team: "Barcelona",
      league_name: "La Liga",
      kickoff_at: new Date(Date.now() + 8 * 3600 * 1000).toISOString(),
    },
    {
      fixture_id: 103,
      home_team: "Atletico Madrid",
      away_team: "Getafe",
      league_name: "La Liga",
      kickoff_at: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
    },
    {
      fixture_id: 104,
      home_team: "Bayern Munich",
      away_team: "Borussia Dortmund",
      league_name: "Bundesliga",
      kickoff_at: new Date(Date.now() + 16 * 3600 * 1000).toISOString(),
    },
    {
      fixture_id: 105,
      home_team: "Inter",
      away_team: "Juventus",
      league_name: "Serie A",
      kickoff_at: new Date(Date.now() + 20 * 3600 * 1000).toISOString(),
    },
  ];

  test("Picks selector scores matches and filters below minCompositeScore", async () => {
    const result = await evaluateAndSelectPicks(dummyFixtures, {}, { minCompositeScore: 55, maxPicksPerDay: 5 });
    assert.equal(result.total_evaluated, 5);
    assert.ok(result.top_picks.length <= 5);
    for (const pick of result.top_picks) {
      assert.ok(pick.composite_score >= 55);
      assert.ok(pick.calibrated_prob_no >= 0.60);
      assert.ok(pick.stars >= 1 && pick.stars <= 5);
      assert.ok(["ELITE", "HIGH", "MEDIUM", "LOW"].includes(pick.confidence));
      assert.ok(pick.drivers.length >= 2);
    }
  });

  test("Picks are strictly sorted by composite score descending", async () => {
    const result = await evaluateAndSelectPicks(dummyFixtures, {}, { minCompositeScore: 50 });
    for (let i = 0; i < result.top_picks.length - 1; i++) {
      assert.ok(
        result.top_picks[i].composite_score >= result.top_picks[i + 1].composite_score,
        "Picks must be sorted descending by composite_score"
      );
    }
  });

  test("Under 2.5 Market Floor Check: Flags discrepancy if model P(NO) < P(Under 2.5)", async () => {
    const fixture = [dummyFixtures[0]];
    const mockOdds = {
      101: {
        has_odds: true,
        under25_fair_prob: 0.95, // Artificially high Under 2.5 floor
        market_odds_no: 1.25,
      },
    };
    const result = await evaluateAndSelectPicks(fixture, mockOdds, { minCompositeScore: 30, minCalibratedProb: 0.50 });
    assert.equal(result.total_evaluated, 1);
    assert.ok(result.top_picks.length >= 1, "Should have 1 scored pick");
    const pick = result.top_picks[0];
    assert.ok(pick);
    // Because calibrated P(NO) is around ~0.75-0.85, it is lower than 0.95 floor -> must flag disagreement
    assert.equal(pick.market.under25_disagreement, true);
  });
});
