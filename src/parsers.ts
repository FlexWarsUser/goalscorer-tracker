import { RawGoalEvent, SourceName, cleanName } from "./normalizer";

function clubMatch(a: string, b: string): boolean {
  const ca = cleanName(a).replace(/\b(fc|cf|sc|ac|as|afc|utd|united|city|town|rovers|albion|wanderers)\b/g, "").trim();
  const cb = cleanName(b).replace(/\b(fc|cf|sc|ac|as|afc|utd|united|city|town|rovers|albion|wanderers)\b/g, "").trim();
  if (!ca || !cb) return false;
  return ca === cb || ca.includes(cb) || cb.includes(ca);
}

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "application/json, text/html, */*",
};

async function fetch365Goals(matchKey: string, homeTeam: string, awayTeam: string): Promise<RawGoalEvent[]> {
  const idMatch = matchKey.match(/_365_(\d+)$/);
  if (!idMatch) return [];
  const gameId = idMatch[1];

  try {
    const res = await fetch(`https://webws.365scores.com/web/game/?gameId=${gameId}`, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      game?: {
        homeCompetitor?: { id?: number };
        awayCompetitor?: { id?: number };
        events?: Array<{
          competitorId?: number;
          gameTime?: number;
          playerName?: string;
          eventType?: { id?: number; subTypeId?: number; name?: string };
        }>;
      };
    };

    const game = data.game;
    if (!game || !Array.isArray(game.events)) return [];
    const homeId = game.homeCompetitor?.id;

    let hSeq = 0;
    let aSeq = 0;
    const goals: RawGoalEvent[] = [];

    for (const ev of game.events) {
      if (ev.eventType?.id !== 1) continue;
      const isHome = ev.competitorId === homeId;
      const isOwnGoal =
        ev.eventType?.subTypeId === 2 ||
        /own/i.test(ev.eventType?.name ?? "") ||
        /\(og\)/i.test(ev.playerName ?? "");

      goals.push({
        scoringTeam: isHome ? homeTeam : awayTeam,
        goalSeq: isHome ? ++hSeq : ++aSeq,
        minute: Number(ev.gameTime ?? 0),
        rawScorer: String(ev.playerName ?? "Pending"),
        isOwnGoal,
      });
    }

    return goals;
  } catch {
    return [];
  }
}

let sofaLiveCache: { ts: number; events: Array<{ id: number; homeTeam?: { name?: string }; awayTeam?: { name?: string } }> } | null = null;

async function fetchSofascoreGoals(homeTeam: string, awayTeam: string): Promise<RawGoalEvent[]> {
  try {
    if (!sofaLiveCache || Date.now() - sofaLiveCache.ts > 60_000) {
      const today = new Date().toISOString().slice(0, 10);
      const res = await fetch(`https://api.sofascore.com/api/v1/sport/football/scheduled-events/${today}`, {
        headers: BROWSER_HEADERS,
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return [];
      const json = (await res.json()) as {
        events?: Array<{ id: number; homeTeam?: { name?: string }; awayTeam?: { name?: string } }>;
      };
      sofaLiveCache = { ts: Date.now(), events: json.events ?? [] };
    }

    const matched = sofaLiveCache.events.find(
      (e) =>
        clubMatch(e.homeTeam?.name ?? "", homeTeam) &&
        clubMatch(e.awayTeam?.name ?? "", awayTeam)
    );
    if (!matched) return [];

    const incRes = await fetch(`https://api.sofascore.com/api/v1/event/${matched.id}/incidents`, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(8000),
    });
    if (!incRes.ok) return [];
    const incJson = (await incRes.json()) as {
      incidents?: Array<{
        incidentType?: string;
        incidentClass?: string;
        isHome?: boolean;
        time?: number;
        player?: { name?: string };
      }>;
    };

    const rawIncidents = (incJson.incidents ?? [])
      .filter((i) => i.incidentType === "goal")
      .reverse();

    let hSeq = 0;
    let aSeq = 0;

    return rawIncidents.map((g) => {
      const isHome = Boolean(g.isHome);
      return {
        scoringTeam: isHome ? homeTeam : awayTeam,
        goalSeq: isHome ? ++hSeq : ++aSeq,
        minute: Number(g.time ?? 0),
        rawScorer: String(g.player?.name ?? "Pending"),
        isOwnGoal: g.incidentClass === "ownGoal",
      };
    });
  } catch {
    return [];
  }
}

async function fetchHtmlFeedGoals(
  endpoint: string,
  homeTeam: string,
  awayTeam: string
): Promise<RawGoalEvent[]> {
  if (!endpoint) return [];
  try {
    const res = await fetch(endpoint, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const html = await res.text();

    // Parse embedded JSON goal payloads if present in SSR state
    const jsonMatch = html.match(/"goals"\s*:\s*(\[[\s\S]*?\])/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[1]) as Array<{
        team?: string;
        minute?: number;
        scorer?: string;
        player?: string;
        ownGoal?: boolean;
      }>;
      let hSeq = 0;
      let aSeq = 0;
      return parsed.map((g) => {
        const isAway = g.team === "away";
        return {
          scoringTeam: isAway ? awayTeam : homeTeam,
          goalSeq: isAway ? ++aSeq : ++hSeq,
          minute: Number(g.minute ?? 0),
          rawScorer: String(g.scorer ?? g.player ?? "Pending"),
          isOwnGoal: Boolean(g.ownGoal),
        };
      });
    }

    return [];
  } catch {
    return [];
  }
}

export async function extractSourceGoals(
  source: SourceName,
  matchKey: string,
  homeTeam: string,
  awayTeam: string,
  sourceUrls: Record<string, string>
): Promise<RawGoalEvent[]> {
  if (source === "365scores") {
    return fetch365Goals(matchKey, homeTeam, awayTeam);
  }
  if (source === "sofascore") {
    return fetchSofascoreGoals(homeTeam, awayTeam);
  }
  return fetchHtmlFeedGoals(sourceUrls[source] ?? "", homeTeam, awayTeam);
}