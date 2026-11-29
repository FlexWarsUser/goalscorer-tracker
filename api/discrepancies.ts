import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Pool } from "pg";

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    const league = typeof req.query.league === "string" ? req.query.league.toUpperCase() : "ALL";
    const onlyDiscrepancies = req.query.onlyDiscrepancies === "true";

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (league && league !== "ALL") {
      params.push(league);
      conditions.push(`d.league_code = $${params.length}`);
    }

    if (onlyDiscrepancies) {
      conditions.push(`d.has_discrepancy = TRUE`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    const { rows } = await pool.query(
      `SELECT
         d.id,
         d.match_key,
         d.league_code,
         m.home_team,
         m.away_team,
         m.status,
         m.kickoff_utc,
         d.scoring_team,
         d.goal_seq,
         d.minute,
         d.readings,
         d.has_discrepancy,
         d.updated_at
       FROM goal_discrepancies d
       JOIN matches m ON m.match_key = d.match_key
       ${whereClause}
       ORDER BY d.has_discrepancy DESC, d.updated_at DESC
       LIMIT 200`,
      params
    );

    res.status(200).json({ count: rows.length, rows });
  } catch (err) {
    console.error("API error:", err);
    res.status(500).json({ error: "Failed to load goal discrepancies" });
  }
}