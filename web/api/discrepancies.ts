import type { VercelRequest, VercelResponse } from "@vercel/node";
import { neon } from "@neondatabase/serverless";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    const dbUrl = process.env.DATABASE_URL;
    if (!dbUrl) {
      return res.status(500).json({
        error: "DATABASE_URL is not configured in Vercel Environment Variables",
      });
    }

    const sql = neon(dbUrl);
    const league = typeof req.query.league === "string" ? req.query.league.toUpperCase() : "ALL";
    const onlyDiscrepancies = req.query.onlyDiscrepancies === "true";

    let rows;
    if (league && league !== "ALL" && onlyDiscrepancies) {
      rows = await sql`
        SELECT id, match_key, league_code, home_team, away_team, scoring_team,
               goal_seq, minute, is_own_goal, readings, has_discrepancy,
               first_detected_at, updated_at
        FROM goal_discrepancies
        WHERE league_code = ${league} AND has_discrepancy = true
        ORDER BY has_discrepancy DESC, updated_at DESC
        LIMIT 200
      `;
    } else if (league && league !== "ALL") {
      rows = await sql`
        SELECT id, match_key, league_code, home_team, away_team, scoring_team,
               goal_seq, minute, is_own_goal, readings, has_discrepancy,
               first_detected_at, updated_at
        FROM goal_discrepancies
        WHERE league_code = ${league}
        ORDER BY has_discrepancy DESC, updated_at DESC
        LIMIT 200
      `;
    } else if (onlyDiscrepancies) {
      rows = await sql`
        SELECT id, match_key, league_code, home_team, away_team, scoring_team,
               goal_seq, minute, is_own_goal, readings, has_discrepancy,
               first_detected_at, updated_at
        FROM goal_discrepancies
        WHERE has_discrepancy = true
        ORDER BY has_discrepancy DESC, updated_at DESC
        LIMIT 200
      `;
    } else {
      rows = await sql`
        SELECT id, match_key, league_code, home_team, away_team, scoring_team,
               goal_seq, minute, is_own_goal, readings, has_discrepancy,
               first_detected_at, updated_at
        FROM goal_discrepancies
        ORDER BY has_discrepancy DESC, updated_at DESC
        LIMIT 200
      `;
    }

    res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=60");
    return res.status(200).json({ items: rows });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown database error";
    console.error("API /api/discrepancies error:", message);
    return res.status(500).json({ error: message });
  }
}