import { pool } from "./db";

export interface LeagueConfig {
  code: string;
  name: string;
  enabled: boolean;
  sources: Record<string, string>;
}

interface Scores365Competitor {
  name?: string;
  shortName?: string;
  score?: number;
}

interface Scores365Game {
  id?: number;
  startTime?: string;
  statusText?: string;
  isActive?: boolean;
  isFinished?: boolean;
  competitors?: Scores365Competitor[];
}

interface Scores365Response {
  games?: Scores365Game[];
}

function mapStatus(game: Scores365Game): "LIVE" | "FT" | "SCHEDULED" {
  if (game.isActive) return "LIVE";
  if (game.isFinished) return "FT";
  const txt = (game.statusText ?? "").toLowerCase();
  if (txt.includes("ft") || txt.includes("final") || txt.includes("ended")) return "FT";
  if (txt.includes("'") || txt.includes("ht") || txt.includes("live") || txt.includes("half")) return "LIVE";
  return "SCHEDULED";
}

function teamCodeFromName(name: string, fallback: string): string {
  const clean = name.replace(/[^a-zA-Z0-9 ]/g, "").trim();
  if (!clean) return fallback;
  const parts = clean.split(/\s+/);
  if (parts.length > 1) {
    return parts
      .slice(0, 3)
      .map((p) => p[0]?.toUpperCase() ?? "")
      .join("")
      .padEnd(3, "X")
      .slice(0, 8);
  }
  return clean.slice(0, 4).toUpperCase();
}

export async function discoverLeagueMatches(league: LeagueConfig): Promise<number> {
  const endpoint = league.sources["365scores"];
  if (!endpoint || !endpoint.includes("365scores.com")) return 0;

  try {
    const res = await fetch(endpoint, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "application/json, text/plain, */*",
      },
      signal: AbortSignal.timeout(10000),
    });

    if (!res.ok) return 0;
    const data = (await res.json()) as Scores365Response;
    const games = Array.isArray(data.games) ? data.games : [];

    let upserted = 0;
    for (const g of games) {
      if (!g.id || !g.competitors || g.competitors.length < 2) continue;
      const homeName = g.competitors[0]?.name ?? "Home";
      const awayName = g.competitors[1]?.name ?? "Away";
      const homeCode = g.competitors[0]?.shortName || teamCodeFromName(homeName, "HOM");
      const awayCode = g.competitors[1]?.shortName || teamCodeFromName(awayName, "AWY");
      const status = mapStatus(g);
      const kickoffUtc = g.startTime ? new Date(g.startTime).toISOString() : new Date().toISOString();
      const matchKey = `${league.code.toLowerCase()}_365_${g.id}`;

      await pool.query(
        `INSERT INTO matches (match_key, league_code, kickoff_utc, home_team, away_team, status, finished_at, source_urls)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
         ON CONFLICT (match_key) DO UPDATE
         SET kickoff_utc = EXCLUDED.kickoff_utc,
             home_team = EXCLUDED.home_team,
             away_team = EXCLUDED.away_team,
             status = EXCLUDED.status,
             finished_at = CASE
               WHEN EXCLUDED.status = 'FT' AND matches.finished_at IS NULL THEN NOW()
               ELSE matches.finished_at
             END,
             source_urls = matches.source_urls || EXCLUDED.source_urls`,
        [
          matchKey,
          league.code,
          kickoffUtc,
          homeCode,
          awayCode,
          status,
          status === "FT" ? new Date().toISOString() : null,
          JSON.stringify(league.sources),
        ]
      );
      upserted++;
    }

    return upserted;
  } catch {
    return 0;
  }
}