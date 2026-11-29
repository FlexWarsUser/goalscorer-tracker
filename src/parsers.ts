import { RawGoalEvent, SourceName } from "./normalizer";

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "application/json, text/html, */*",
};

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

async function fetchBesoccerGoals(
  homeTeam: string,
  awayTeam: string,
  sourceUrls: Record<string, string>
): Promise<RawGoalEvent[]> {
  const matchUrl = sourceUrls.besoccer_match_url;
  if (!matchUrl || !matchUrl.startsWith("http")) return [];

  try {
    const res = await fetch(matchUrl, {
      headers: BROWSER_HEADERS,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const html = await res.text();

    // Extract goal minutes and player names from BeSoccer match timeline HTML
    const goalMatches: Array<{ minute: number; scorer: string; isAway: boolean; isOwnGoal: boolean }> = [];
    const rowRe = /class="[^"]*(?:minute|time)[^"]*"[^>]*>\s*(\d{1,3}(?:\+\d{1,2})?)'?\s*<[\s\S]*?href="[^"]*\/player\/[^"]+"[^>]*>([^<]+)<\/a>/gi;
    let m: RegExpExecArray | null;
    while ((m = rowRe.exec(html)) !== null) {
      const min = parseInt(m[1].split("+")[0], 10);
      const scorer = m[2].replace(/\s+/g, " ").trim();
      const context = m[0].toLowerCase();
      if (!Number.isNaN(min) && scorer.length > 1) {
        goalMatches.push({
          minute: min,
          scorer,
          isAway: context.includes("right") || context.includes("away"),
          isOwnGoal: /\b(og|own goal|p\.p\.)\b/i.test(context) || /\(og\)/i.test(scorer),
        });
      }
    }

    let hSeq = 0;
    let aSeq = 0;
    return goalMatches.map((g) => ({
      scoringTeam: g.isAway ? awayTeam : homeTeam,
      goalSeq: g.isAway ? ++aSeq : ++hSeq,
      minute: g.minute,
      rawScorer: g.scorer,
      isOwnGoal: g.isOwnGoal,
    }));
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
  if (source === "livescore") {
    return fetchLivescoreGoals(homeTeam, awayTeam, sourceUrls);
  }
  if (source === "besoccer") {
    return fetchBesoccerGoals(homeTeam, awayTeam, sourceUrls);
  }
  return [];
}