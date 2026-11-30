import type { VercelRequest, VercelResponse } from "@vercel/node";
import { pool } from "../src/db";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "DELETE" && req.method !== "POST") {
    res.setHeader("Allow", "DELETE, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const queryMatchKey = typeof req.query.matchKey === "string" ? req.query.matchKey.trim() : "";
  const bodyMatchKey =
    req.body && typeof req.body === "object" && typeof (req.body as { matchKey?: unknown }).matchKey === "string"
      ? ((req.body as { matchKey: string }).matchKey).trim()
      : "";
  const matchKey = queryMatchKey || bodyMatchKey;

  try {
    if (matchKey) {
      await pool.query("DELETE FROM goal_discrepancies WHERE match_key = $1", [matchKey]);
      await pool.query("DELETE FROM matches WHERE match_key = $1", [matchKey]);
      return res.status(200).json({ ok: true, deleted: true, matchKey });
    }

    await pool.query("TRUNCATE TABLE goal_discrepancies, matches RESTART IDENTITY CASCADE");
    return res.status(200).json({ ok: true, deleted: true, all: true });
  } catch (err) {
    console.error("Hard delete failed:", err);
    return res.status(500).json({
      error: "Failed to hard delete records",
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}