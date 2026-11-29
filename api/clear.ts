import type { VercelRequest, VercelResponse } from "@vercel/node";
import { pool } from "../src/db";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "DELETE" && req.method !== "POST") {
    res.setHeader("Allow", "DELETE, POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    await pool.query("TRUNCATE TABLE goal_discrepancies, matches RESTART IDENTITY CASCADE");
    return res.status(200).json({ ok: true, deleted: true });
  } catch (err) {
    console.error("Hard delete failed:", err);
    return res.status(500).json({
      error: "Failed to hard delete records",
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}