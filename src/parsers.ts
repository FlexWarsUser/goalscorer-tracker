import { RawGoalEvent, SourceName } from "./normalizer";

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "application/json, text/html, */*",
};

async function fetch365Goals(
  matchKey: string,
  homeTeam: string,
  awayTeam: string,
  sourceUrls: Record<string, string>
): Promise<RawGoalEvent[]> {
  const gameId = sourceUrls["365scores_game_id"] || matchKey.match(/_365_(\d+)$/)?.[1];
  if (!gameId) return [];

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

interface LivescoreIncidentItem {
  Min?: number;
  Nm?: number;
  Fn?: string;
  Ln?: string;
  Pn?: string;
  IT?: number;
  Incs?: LivescoreIncidentItem[];
}

async function fetchLivescoreGoals(
  homeTeam: string,
  awayTeam: string,
  sourceUrls: Record<string, string>
): Promise<RawGoalEvent[]> {
  const eid = sourceUrls.livescore_eid;
  if (!eid) return [];

  try {
    const res = await fetch(`https://prod-public-api.livescore.com/v1/api/app/scoreboard/soccer/${eid}`, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      "Incs-s"?: Record<string, LivescoreIncidentItem[]>;
    };

    const topItems = Object.values(data["Incs-s"] ?? {}).flat();
    const flattened: LivescoreIncidentItem[] = [];
    for (const item of topItems) {
      if (Array.isArray(item.Incs)) {
        flattened.push(...item.Incs);
      } else {
        flattened.push(item);
      }
    }

    // IT codes on Livescore: 36 = Goal, 37 = Penalty goal, 39 = Own goal (63 = Assist, ignored)
    const goalIncs = flattened
      .filter((i) => i.IT === 36 || i.IT === 37 || i.IT === 39)
      .sort((a, b) => Number(a.Min ?? 0) - Number(b.Min ?? 0));

    let hSeq = 0;
    let aSeq = 0;

    return goalIncs.map((g) => {
      const isHome = g.Nm === 1;
      const isOwnGoal = g.IT === 39;
      const fullName = [g.Fn, g.Ln].filter(Boolean).join(" ").trim() || g.Pn || "Pending";
      return {
        scoringTeam: isHome ? homeTeam : awayTeam,
        goalSeq: isHome ? ++hSeq : ++aSeq,
        minute: Number(g.Min ?? 0),
        rawScorer: fullName,
        isOwnGoal,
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
    return fetch365Goals(matchKey, homeTeam, awayTeam, sourceUrls);
  }
  if (source === "livescore") {
    return fetchLivescoreGoals(homeTeam, awayTeam, sourceUrls);
  }
  return fetchHtmlFeedGoals(sourceUrls[source] ?? "", homeTeam, awayTeam);
}