// db/football-schema.js
import pool from "./client.js";

const schemaSQL = `
-- Football Teams
CREATE TABLE IF NOT EXISTS football_teams (
  id SERIAL PRIMARY KEY,
  external_id INTEGER UNIQUE NOT NULL,
  name VARCHAR(255) NOT NULL,
  league_id INTEGER,
  country VARCHAR(100),
  created_at TIMESTAMP DEFAULT NOW()
);

-- Football Fixtures
CREATE TABLE IF NOT EXISTS football_fixtures (
  id SERIAL PRIMARY KEY,
  fixture_id INTEGER UNIQUE NOT NULL,
  league_id INTEGER NOT NULL,
  league_name VARCHAR(100),
  home_team_name VARCHAR(255) NOT NULL,
  away_team_name VARCHAR(255) NOT NULL,
  kickoff_at TIMESTAMP NOT NULL,
  status VARCHAR(50) DEFAULT 'NS',
  home_score INTEGER,
  away_score INTEGER,
  events_json JSONB,
  stats_json JSONB,
  three_in_a_row_occurred BOOLEAN,
  outcome_no INTEGER, -- 1 for NO 3-in-a-row (Complement), 0 for YES streak
  streak_team VARCHAR(50),
  streak_minute INTEGER,
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);

-- Football Picks Log
CREATE TABLE IF NOT EXISTS football_picks (
  id SERIAL PRIMARY KEY,
  fixture_external_id INTEGER NOT NULL,
  match_name VARCHAR(255) NOT NULL,
  league_name VARCHAR(100) NOT NULL,
  kickoff_at TIMESTAMP NOT NULL,
  calibrated_prob_no NUMERIC(6,4) NOT NULL,
  fair_odds NUMERIC(6,2) NOT NULL,
  market_odds NUMERIC(6,2),
  market_fair_prob NUMERIC(6,4),
  under25_implied_prob NUMERIC(6,4),
  edge_pct NUMERIC(6,2),
  ev_pct NUMERIC(6,2),
  composite_score INTEGER NOT NULL,
  stars INTEGER NOT NULL,
  confidence VARCHAR(20) NOT NULL,
  top_drivers JSONB,
  alerted_telegram BOOLEAN DEFAULT FALSE,
  alerted_at TIMESTAMP,
  model_version VARCHAR(50) NOT NULL,
  status VARCHAR(20) DEFAULT 'PENDING', -- 'PENDING', 'WON', 'LOST', 'VOID'
  actual_outcome_no INTEGER,
  settled_at TIMESTAMP,
  brier_contribution NUMERIC(8,6),
  created_at TIMESTAMP DEFAULT NOW()
);

-- Model Performance & Health Tracking
CREATE TABLE IF NOT EXISTS football_model_logs (
  id SERIAL PRIMARY KEY,
  timestamp TIMESTAMP DEFAULT NOW(),
  model_version VARCHAR(50) NOT NULL,
  matches_evaluated INTEGER DEFAULT 0,
  picks_generated INTEGER DEFAULT 0,
  rolling_brier NUMERIC(8,6),
  rolling_hit_rate NUMERIC(6,4),
  auto_suppressed BOOLEAN DEFAULT FALSE,
  suppression_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_football_fixtures_kickoff ON football_fixtures (kickoff_at);
CREATE INDEX IF NOT EXISTS idx_football_picks_status ON football_picks (status);
CREATE INDEX IF NOT EXISTS idx_football_picks_fixture ON football_picks (fixture_external_id);
`;

export async function setupFootballSchema() {
  try {
    console.log("[Football-DB] Setting up PostgreSQL schema for Football Bot...");
    await pool.query(schemaSQL);
    console.log("[Football-DB] ✅ Schema initialized successfully.");
    return true;
  } catch (err) {
    console.error("[Football-DB] ❌ Schema initialization failed:", err.message);
    throw err;
  }
}

export default { setupFootballSchema };
