import type { VercelRequest, VercelResponse } from "@vercel/node";
import pg from "pg";

const { Pool } = pg;

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    if (!process.env.DATABASE_URL) {
      return res.status(500).json({
        error: "DATABASE_URL is not configured in Vercel Environment Variables",
      });
    }

    const league = typeof req.query.league === "string" ? req.query.league.toUpperCase() : "ALL";
    const onlyDiscrepancies = req.query.onlyDiscrepancies === "true";

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (league && league !== "ALL") {
      params.push(league);
      conditions.push(`league_code = $${params.length}`);
    }

    if (onlyDiscrepancies) {
      conditions.push(`has_discrepancy = true`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

    const { rows } = await pool.query(
      `SELECT id, match_key, league_code, home_team, away_team, scoring_team,
              goal_seq, minute, is_own_goal, readings, has_discrepancy,
              first_detected_at, updated_at
       FROM goal_discrepancies
       ${whereClause}
       ORDER BY has_discrepancy DESC, updated_at DESC
       LIMIT 200`,
      params
    );

    res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=60");
    return res.status(200).json({ items: rows });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown database error";
    console.error("API /api/discrepancies error:", message);
    return res.status(500).json({ error: message });
  }
}