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
        SELECT gd.id, gd.match_key, m.league_code, m.home_team, m.away_team, gd.scoring_team,
               gd.goal_seq, gd.minute,
               COALESCE((gd.readings->'livescore'->>'isOwnGoal')::boolean, false) AS is_own_goal,
               gd.readings, gd.has_discrepancy, gd.first_detected_at, gd.updated_at
        FROM goal_discrepancies gd
        JOIN matches m ON m.match_key = gd.match_key
        WHERE m.league_code = ${league} AND gd.has_discrepancy = true
        ORDER BY gd.has_discrepancy DESC, gd.updated_at DESC
        LIMIT 200
      `;
    } else if (league && league !== "ALL") {
      rows = await sql`
        SELECT gd.id, gd.match_key, m.league_code, m.home_team, m.away_team, gd.scoring_team,
               gd.goal_seq, gd.minute,
               COALESCE((gd.readings->'livescore'->>'isOwnGoal')::boolean, false) AS is_own_goal,
               gd.readings, gd.has_discrepancy, gd.first_detected_at, gd.updated_at
        FROM goal_discrepancies gd
        JOIN matches m ON m.match_key = gd.match_key
        WHERE m.league_code = ${league}
        ORDER BY gd.has_discrepancy DESC, gd.updated_at DESC
        LIMIT 200
      `;
    } else if (onlyDiscrepancies) {
      rows = await sql`
        SELECT gd.id, gd.match_key, m.league_code, m.home_team, m.away_team, gd.scoring_team,
               gd.goal_seq, gd.minute,
               COALESCE((gd.readings->'livescore'->>'isOwnGoal')::boolean, false) AS is_own_goal,
               gd.readings, gd.has_discrepancy, gd.first_detected_at, gd.updated_at
        FROM goal_discrepancies gd
        JOIN matches m ON m.match_key = gd.match_key
        WHERE gd.has_discrepancy = true
        ORDER BY gd.has_discrepancy DESC, gd.updated_at DESC
        LIMIT 200
      `;
    } else {
      rows = await sql`
        SELECT gd.id, gd.match_key, m.league_code, m.home_team, m.away_team, gd.scoring_team,
               gd.goal_seq, gd.minute,
               COALESCE((gd.readings->'livescore'->>'isOwnGoal')::boolean, false) AS is_own_goal,
               gd.readings, gd.has_discrepancy, gd.first_detected_at, gd.updated_at
        FROM goal_discrepancies gd
        JOIN matches m ON m.match_key = gd.match_key
        ORDER BY gd.has_discrepancy DESC, gd.updated_at DESC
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