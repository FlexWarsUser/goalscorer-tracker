import { pool } from "./db";
import { cleanName } from "./normalizer";

export interface LeagueConfig {
  code: string;
  name: string;
  enabled: boolean;
  sources: Record<string, string>;
}

interface Scores365Game {
  id?: number;
  startTime?: string;
  competitors?: Array<{ name?: string }>;
}

interface LivescoreEvent {
  Eid?: string;
  Esd?: number;
  Eps?: string;
  T1?: Array<{ Nm?: string }>;
  T2?: Array<{ Nm?: string }>;
}

interface LivescoreStage {
  Cnm?: string;
  Ccd?: string;
  Snm?: string;
  Scd?: string;
  Events?: LivescoreEvent[];
}

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
};

function clubMatch(a: string, b: string): boolean {
  const ca = cleanName(a).replace(/\b(fc|cf|sc|ac|as|afc|utd|united|city|town|rovers|albion|wanderers)\b/g, "").trim();
  const cb = cleanName(b).replace(/\b(fc|cf|sc|ac|as|afc|utd|united|city|town|rovers|albion|wanderers)\b/g, "").trim();
  if (!ca || !cb) return false;
  return ca === cb || ca.includes(cb) || cb.includes(ca);
}

function matchLeagueByStage(stage: LivescoreStage, leagues: LeagueConfig[]): LeagueConfig | null {
  const ccd = (stage.Ccd ?? "").toLowerCase();
  const scd = (stage.Scd ?? "").toLowerCase();
  const snm = cleanName(stage.Snm ?? "");

  const rules: Array<{ code: string; ccd: string; scdExact?: string[]; snmExact?: string[] }> = [
    { code: "EPL", ccd: "england", scdExact: ["premier-league"], snmExact: ["premier league"] },
    { code: "EFL_CH", ccd: "england", scdExact: ["championship"], snmExact: ["championship"] },
    { code: "EFL_L1", ccd: "england", scdExact: ["league-1", "league-one"], snmExact: ["league one", "league 1"] },
    { code: "EFL_L2", ccd: "england", scdExact: ["league-2", "league-two"], snmExact: ["league two", "league 2"] },
    { code: "SCOT_PREM", ccd: "scotland", scdExact: ["premiership"], snmExact: ["premiership"] },
    { code: "LALIGA", ccd: "spain", scdExact: ["laliga", "primera-division"], snmExact: ["laliga", "la liga"] },
    { code: "BUNDESLIGA", ccd: "germany", scdExact: ["bundesliga"], snmExact: ["bundesliga"] },
    { code: "LIGUE1", ccd: "france", scdExact: ["ligue-1"], snmExact: ["ligue 1"] },
    { code: "SERIEA", ccd: "italy", scdExact: ["serie-a"], snmExact: ["serie a"] },
    { code: "EREDIVISIE", ccd: "netherlands", scdExact: ["eredivisie"], snmExact: ["eredivisie"] },
    { code: "PRIMEIRA", ccd: "portugal", scdExact: ["primeira-liga", "liga-portugal"], snmExact: ["primeira liga", "liga portugal"] },
    { code: "UCL", ccd: "champions-league", scdExact: ["league-stage", "knockout-stage", "play-offs"], snmExact: ["champions league", "league stage"] },
    { code: "UEL", ccd: "europa-league", scdExact: ["league-stage", "knockout-stage", "play-offs"], snmExact: ["europa league", "league stage"] },
    { code: "UECL", ccd: "conference-league", scdExact: ["league-stage", "knockout-stage", "play-offs"], snmExact: ["conference league", "league stage"] },
    { code: "MLS", ccd: "usa", scdExact: ["mls"], snmExact: ["mls", "major league soccer"] },
    { code: "ALEAGUE", ccd: "australia", scdExact: ["a-league-men", "a-league"], snmExact: ["a league men", "a league"] },
  ];

  for (const r of rules) {
    if (ccd !== r.ccd) continue;
    const scdOk = !r.scdExact || r.scdExact.includes(scd);
    const snmOk = !r.snmExact || r.snmExact.includes(snm);
    if (scdOk || snmOk) {
      const found = leagues.find((l) => l.code === r.code);
      if (found) return found;
    }
  }
  return null;
}

function mapLivescoreStatus(eps?: string): "LIVE" | "FT" | "SCHEDULED" {
  const s = (eps ?? "").trim().toUpperCase();
  if (s === "FT" || s === "AET" || s === "AP" || s === "POST" || s === "CANC") return "FT";
  if (s === "NS" || s === "" || s === "SCHED") return "SCHEDULED";
  return "LIVE";
}

function parseEsdToIso(esd?: number): string {
  if (!esd) return new Date().toISOString();
  const str = String(esd);
  if (str.length >= 14) {
    const iso = `${str.slice(0, 4)}-${str.slice(4, 6)}-${str.slice(6, 8)}T${str.slice(8, 10)}:${str.slice(10, 12)}:${str.slice(12, 14)}Z`;
    const dt = new Date(iso);
    if (!Number.isNaN(dt.getTime())) return dt.toISOString();
  }
  return new Date().toISOString();
}

function formatDmy(ts: number): string {
  const d = new Date(ts);
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const yyyy = d.getUTCFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

async function fetch365Lookup(leagues: LeagueConfig[]): Promise<Scores365Game[]> {
  const ids = leagues
    .map((l) => l.sources["365scores"]?.match(/competitions=(\d+)/)?.[1])
    .filter((x): x is string => Boolean(x))
    .join(",");
  if (!ids) return [];

  const startDate = formatDmy(Date.now() - 24 * 60 * 60 * 1000);
  const endDate = formatDmy(Date.now() + 24 * 60 * 60 * 1000);

  try {
    const url = `https://webws.365scores.com/web/games/allscores/?appTypeId=5&langId=1&timezoneName=Europe/London&userCountryId=1&competitions=${ids}&startDate=${startDate}&endDate=${endDate}`;
    const res = await fetch(url, { headers: BROWSER_HEADERS, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    const json = (await res.json()) as { games?: Scores365Game[] };
    return Array.isArray(json.games) ? json.games : [];
  } catch {
    return [];
  }
}

export async function discoverAllMatches(leagues: LeagueConfig[]): Promise<number> {
  const dates = [
    new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10).replace(/-/g, ""),
    new Date().toISOString().slice(0, 10).replace(/-/g, ""),
    new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10).replace(/-/g, ""),
  ];

  const matchedPairs: Array<{ league: LeagueConfig; ev: LivescoreEvent }> = [];

  for (const d of dates) {
    try {
      const res = await fetch(`https://prod-public-api.livescore.com/v1/api/app/date/soccer/${d}/0`, {
        headers: BROWSER_HEADERS,
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) continue;
      const json = (await res.json()) as { Stages?: LivescoreStage[] };
      for (const stage of json.Stages ?? []) {
        const league = matchLeagueByStage(stage, leagues);
        if (!league) continue;
        for (const ev of stage.Events ?? []) {
          if (ev.Eid) matchedPairs.push({ league, ev });
        }
      }
    } catch {
      // continue on single date timeout
    }
  }

  const games365 = await fetch365Lookup(leagues);
  let upserted = 0;

  for (const { league, ev } of matchedPairs) {
    const homeName = ev.T1?.[0]?.Nm ?? "Home";
    const awayName = ev.T2?.[0]?.Nm ?? "Away";
    const status = mapLivescoreStatus(ev.Eps);
    const kickoffUtc = parseEsdToIso(ev.Esd);

    const matched365 = games365.find(
      (g) =>
        g.competitors &&
        g.competitors.length >= 2 &&
        clubMatch(g.competitors[0]?.name ?? "", homeName) &&
        clubMatch(g.competitors[1]?.name ?? "", awayName)
    );

    const matchKey = `${league.code.toLowerCase()}_ls_${ev.Eid}`;
    const enrichedUrls = {
      ...league.sources,
      livescore_eid: String(ev.Eid),
      ...(matched365?.id ? { "365scores_game_id": String(matched365.id) } : {}),
    };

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
        homeName.slice(0, 32),
        awayName.slice(0, 32),
        status,
        status === "FT" ? new Date().toISOString() : null,
        JSON.stringify(enrichedUrls),
      ]
    );
    upserted++;
  }

  return upserted;
}