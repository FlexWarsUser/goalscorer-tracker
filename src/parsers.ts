import { RawGoalEvent, SourceName, cleanName } from "./normalizer";

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "application/json, text/html, */*",
  "Accept-Language": "en-GB,en;q=0.9",
};

function clubMatch(a: string, b: string): boolean {
  const norm = (s: string) =>
    cleanName(s)
      .replace(/\b(fc|cf|sc|ac|as|afc|utd|united|city|town|rovers|albion|wanderers|1907|1899|04)\b/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const ca = norm(a);
  const cb = norm(b);
  if (!ca || !cb) return false;
  if (ca === cb || ca.includes(cb) || cb.includes(ca)) return true;
  const wa = ca.split(" ")[0];
  const wb = cb.split(" ")[0];
  return wa.length >= 4 && wa === wb;
}

const textCache = new Map<string, { ts: number; body: string }>();

async function getCachedBody(url: string, extraHeaders?: Record<string, string>): Promise<string> {
  const cached = textCache.get(url);
  if (cached && Date.now() - cached.ts < 60_000) return cached.body;
  try {
    const res = await fetch(url, {
      headers: { ...BROWSER_HEADERS, ...(extraHeaders ?? {}) },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return "";
    const body = await res.text();
    textCache.set(url, { ts: Date.now(), body });
    return body;
  } catch {
    return "";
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
    const raw = await getCachedBody(`https://prod-public-api.livescore.com/v1/api/app/scoreboard/soccer/${eid}`);
    if (!raw) return [];
    const data = JSON.parse(raw) as {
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

async function fetchSofascoreGoals(homeTeam: string, awayTeam: string): Promise<RawGoalEvent[]> {
  const dates = [
    new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    new Date().toISOString().slice(0, 10),
  ];

  let eventId: number | null = null;
  for (const d of dates) {
    const raw = await getCachedBody(`https://www.sofascore.com/api/v1/sport/football/scheduled-events/${d}`, {
      Referer: "https://www.sofascore.com/",
      Origin: "https://www.sofascore.com",
    });
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as {
        events?: Array<{
          id?: number;
          homeTeam?: { name?: string };
          awayTeam?: { name?: string };
        }>;
      };
      const hit = (parsed.events ?? []).find(
        (e) =>
          clubMatch(e.homeTeam?.name ?? "", homeTeam) &&
          clubMatch(e.awayTeam?.name ?? "", awayTeam)
      );
      if (hit?.id) {
        eventId = hit.id;
        break;
      }
    } catch {
      // ignore parse error
    }
  }

  if (!eventId) return [];

  const incRaw = await getCachedBody(`https://www.sofascore.com/api/v1/event/${eventId}/incidents`, {
    Referer: "https://www.sofascore.com/",
    Origin: "https://www.sofascore.com",
  });
  if (!incRaw) return [];

  try {
    const parsed = JSON.parse(incRaw) as {
      incidents?: Array<{
        incidentType?: string;
        incidentClass?: string;
        isHome?: boolean;
        time?: number;
        player?: { name?: string };
      }>;
    };

    const goalItems = (parsed.incidents ?? [])
      .filter((i) => i.incidentType === "goal")
      .sort((a, b) => Number(a.time ?? 0) - Number(b.time ?? 0));

    let hSeq = 0;
    let aSeq = 0;
    return goalItems.map((g) => {
      const isHome = Boolean(g.isHome);
      const isOwnGoal = String(g.incidentClass ?? "").toLowerCase().includes("own");
      return {
        scoringTeam: isHome ? homeTeam : awayTeam,
        goalSeq: isHome ? ++hSeq : ++aSeq,
        minute: Number(g.time ?? 0),
        rawScorer: g.player?.name ?? "Pending",
        isOwnGoal,
      };
    });
  } catch {
    return [];
  }
}

async function fetch365scoresGoals(
  homeTeam: string,
  awayTeam: string,
  sourceUrls: Record<string, string>
): Promise<RawGoalEvent[]> {
  let gameUrl = sourceUrls["365scores"];

  if (!gameUrl) {
    const d = new Date().toLocaleDateString("en-GB");
    const listRaw = await getCachedBody(
      `https://webws.365scores.com/web/games/allscores/?appTypeId=5&langId=1&timezoneName=Europe/London&userCountryId=1&sports=1&startDate=${d}&endDate=${d}`,
      { Referer: "https://www.365scores.com/" }
    );
    if (listRaw) {
      try {
        const listJson = JSON.parse(listRaw) as {
          games?: Array<{
            id?: number;
            homeCompetitor?: { name?: string };
            awayCompetitor?: { name?: string };
          }>;
        };
        const hit = (listJson.games ?? []).find(
          (g) =>
            clubMatch(g.homeCompetitor?.name ?? "", homeTeam) &&
            clubMatch(g.awayCompetitor?.name ?? "", awayTeam)
        );
        if (hit?.id) {
          gameUrl = `https://webws.365scores.com/web/game/?appTypeId=5&langId=1&timezoneName=Europe/London&userCountryId=1&gameId=${hit.id}`;
        }
      } catch {
        // ignore parse error
      }
    }
  }

  if (!gameUrl) return [];

  try {
    const raw = await getCachedBody(gameUrl, { Referer: "https://www.365scores.com/" });
    if (!raw) return [];
    const data = JSON.parse(raw);
    const homeId = data?.game?.homeCompetitor?.id;
    const events: any[] = data?.game?.events ?? data?.events ?? [];
    let hSeq = 0;
    let aSeq = 0;
    const goals: RawGoalEvent[] = [];

    for (const ev of events) {
      const evType = Number(ev.eventType?.id ?? ev.eventType ?? ev.type ?? 0);
      const subType = Number(ev.eventType?.subTypeId ?? ev.subTypeId ?? 0);
      if (evType !== 1) continue;
      const isHome = ev.competitorId === homeId || ev.isHome === true;
      const player = ev.playerName ?? ev.athlete?.name ?? ev.name ?? "";
      if (!player) continue;
      goals.push({
        scoringTeam: isHome ? homeTeam : awayTeam,
        goalSeq: isHome ? ++hSeq : ++aSeq,
        minute: Number(ev.gameTime ?? ev.minute ?? 0),
        rawScorer: player,
        isOwnGoal: subType === 3 || Boolean(ev.isOwnGoal),
      });
    }
    return goals;
  } catch {
    return [];
  }
}

async function fetchFlashscoreGoals(
  homeTeam: string,
  awayTeam: string,
  sourceUrls: Record<string, string>
): Promise<RawGoalEvent[]> {
  const url = sourceUrls.flashscore || "https://local-global.flashscore.ninja/2/x/feed/f_1_0_0_en_1";
  const raw = await getCachedBody(url, {
    Referer: "https://www.flashscore.com/",
    "X-Fsign": "SW9D1eZo",
  });
  if (!raw || raw.length < 20) return [];

  const matchIdx = raw.toLowerCase().indexOf(homeTeam.toLowerCase().split(" ")[0]);
  if (matchIdx === -1) return [];
  const chunk = raw.slice(matchIdx, matchIdx + 2000);
  if (!chunk.toLowerCase().includes(awayTeam.toLowerCase().split(" ")[0])) return [];

  const goals: RawGoalEvent[] = [];
  let hSeq = 0;
  let aSeq = 0;

  for (const part of chunk.split("¬")) {
    if (!part.startsWith("IP~") && !part.startsWith("IM~")) continue;
    const minMatch = part.match(/(\d{1,3})'/);
    const playerMatch = part.match(/([A-Z][a-zÀ-ÿ'-]+(?:\s+[A-Z][a-zÀ-ÿ'-]+){0,2})/);
    if (minMatch && playerMatch) {
      goals.push({
        scoringTeam: homeTeam,
        goalSeq: ++hSeq,
        minute: parseInt(minMatch[1], 10),
        rawScorer: playerMatch[1].trim(),
        isOwnGoal: /own goal|\(og\)/i.test(part),
      });
    }
  }
  return goals;
}

async function fetchFutbol24Goals(
  homeTeam: string,
  awayTeam: string,
  sourceUrls: Record<string, string>
): Promise<RawGoalEvent[]> {
  const url = sourceUrls.futbol24 || "https://www.futbol24.com/Live/";
  const html = await getCachedBody(url);
  if (!html) return [];

  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const pos = text.toLowerCase().indexOf(homeTeam.toLowerCase().split(" ")[0]);
  if (pos === -1) return [];

  const block = text.slice(pos, pos + 1500);
  if (!block.toLowerCase().includes(awayTeam.toLowerCase().split(" ")[0])) return [];

  const re = /(\d{1,3})'\s*([A-Z][a-zÀ-ÿ'-]+(?:\s+[A-Z][a-zÀ-ÿ'-]+){0,2})(?:\s*\((OG|Pen)\))?/g;
  const goals: RawGoalEvent[] = [];
  let hSeq = 0;
  let aSeq = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(block)) !== null) {
    goals.push({
      scoringTeam: homeTeam,
      goalSeq: ++hSeq,
      minute: parseInt(m[1], 10),
      rawScorer: m[2].trim(),
      isOwnGoal: (m[3] ?? "").toUpperCase() === "OG",
    });
  }
  return goals;
}

async function fetchBesoccerGoals(
  homeTeam: string,
  awayTeam: string,
  sourceUrls: Record<string, string>
): Promise<RawGoalEvent[]> {
  const url = sourceUrls.besoccer_match_url || sourceUrls.besoccer;
  if (!url) return [];
  const html = await getCachedBody(url, { Referer: "https://www.besoccer.com/" });
  if (!html) return [];

  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const re = /([A-Z][a-zÀ-ÿ'-]+(?:\s+[A-Z][a-zÀ-ÿ'-]+){0,2})\s*\((\d{1,3}(?:\+\d+)?)'(?:\s*(og|own goal|pen))?\)/gi;
  const goals: RawGoalEvent[] = [];
  let hSeq = 0;
  let aSeq = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(text)) !== null) {
    const player = m[1].trim();
    const minute = parseInt(m[2].split("+")[0], 10);
    const isOwnGoal = Boolean(m[3] && /og|own/i.test(m[3]));
    const isAway = awayTeam.toLowerCase().includes(player.toLowerCase().split(" ")[0]);
    goals.push({
      scoringTeam: isAway ? awayTeam : homeTeam,
      goalSeq: isAway ? ++aSeq : ++hSeq,
      minute,
      rawScorer: player,
      isOwnGoal,
    });
  }
  return goals;
}

async function fetchOptaGoals(
  homeTeam: string,
  awayTeam: string,
  sourceUrls: Record<string, string>
): Promise<RawGoalEvent[]> {
  const url = sourceUrls.opta || "https://optaplayerstats.statsperform.com/en_GB/soccer";
  const html = await getCachedBody(url, { Referer: "https://optaplayerstats.statsperform.com/" });
  if (!html) return [];

  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const pos = text.toLowerCase().indexOf(homeTeam.toLowerCase().split(" ")[0]);
  if (pos === -1) return [];

  const block = text.slice(pos, pos + 1500);
  if (!block.toLowerCase().includes(awayTeam.toLowerCase().split(" ")[0])) return [];

  const re = /([A-Z][a-zÀ-ÿ'-]+(?:\s+[A-Z][a-zÀ-ÿ'-]+){0,2})\s*\((\d{1,3}(?:\+\d+)?)'(?:\s*(og|own goal|pen))?\)/gi;
  const goals: RawGoalEvent[] = [];
  let hSeq = 0;
  let aSeq = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(block)) !== null) {
    const player = m[1].trim();
    const minute = parseInt(m[2].split("+")[0], 10);
    const isOwnGoal = Boolean(m[3] && /og|own/i.test(m[3]));
    const isAway = awayTeam.toLowerCase().includes(player.toLowerCase().split(" ")[0]);
    goals.push({
      scoringTeam: isAway ? awayTeam : homeTeam,
      goalSeq: isAway ? ++aSeq : ++hSeq,
      minute,
      rawScorer: player,
      isOwnGoal,
    });
  }
  return goals;
}

export async function extractSourceGoals(
  source: SourceName,
  _matchKey: string,
  homeTeam: string,
  awayTeam: string,
  sourceUrls: Record<string, string>
): Promise<RawGoalEvent[]> {
  if (source === "livescore") return fetchLivescoreGoals(homeTeam, awayTeam, sourceUrls);
  if (source === "flashscore") return fetchFlashscoreGoals(homeTeam, awayTeam, sourceUrls);
  if (source === "futbol24") return fetchFutbol24Goals(homeTeam, awayTeam, sourceUrls);
  if (source === "sofascore") return fetchSofascoreGoals(homeTeam, awayTeam);
  if (source === "365scores") return fetch365scoresGoals(homeTeam, awayTeam, sourceUrls);
  if (source === "besoccer") return fetchBesoccerGoals(homeTeam, awayTeam, sourceUrls);
  if (source === "opta") return fetchOptaGoals(homeTeam, awayTeam, sourceUrls);
  return [];
}