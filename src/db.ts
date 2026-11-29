import { Pool } from "pg";
import dotenv from "dotenv";

dotenv.config();

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL is missing in .env or environment variables");
}

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 15000,
});

export async function initSchema(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS matches (
      match_key VARCHAR(64) PRIMARY KEY,
      league_code VARCHAR(16) NOT NULL,
      kickoff_utc TIMESTAMPTZ NOT NULL,
      home_team VARCHAR(32) NOT NULL,
      away_team VARCHAR(32) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'SCHEDULED',
      finished_at TIMESTAMPTZ,
      source_urls JSONB NOT NULL DEFAULT '{}'
    );

    CREATE TABLE IF NOT EXISTS goal_discrepancies (
      id SERIAL PRIMARY KEY,
      match_key VARCHAR(64) NOT NULL REFERENCES matches(match_key) ON DELETE CASCADE,
      league_code VARCHAR(16) NOT NULL,
      scoring_team VARCHAR(32) NOT NULL,
      goal_seq INT NOT NULL,
      minute INT NOT NULL,
      readings JSONB NOT NULL DEFAULT '{}',
      has_discrepancy BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (match_key, scoring_team, goal_seq)
    );
  `);
}