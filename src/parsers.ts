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

// 365SCORES: Lookup game ID from 1.2MB allscores feed, then fetch /web/game/ & map members -> events
interface ThreeSixFiveGameSummary {
  id?: number;
  homeCompetitor?: { id?: number; name?: string };
  awayCompetitor?: { id?: number; name?: string };
}

let cached365Games: { ts: number; games: ThreeSixFiveGameSummary[] } | null = null;

async function get365Games(): Promise<ThreeSixFiveGameSummary[]> {
  if (cached365Games && Date.now() - cached365Games.ts < 60_000) {
    return cached365Games.games;
  }
  const games: ThreeSixFiveGameSummary[] = [];
  for (const offsetDays of [-1, 0]) {
    const d = new Date(Date.now() + offsetDays * 86400_000).toLocaleDateString("en-GB");
    const raw = await getCachedBody(
      `https://webws.365scores.com/web/games/allscores/?appTypeId=5&langId=1&timezoneName=Europe/London&userCountryId=1&sports=1&startDate=${d}&endDate=${d}`,
      { Referer: "https://www.365scores.com/" }
    );
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw) as { games?: ThreeSixFiveGameSummary[] };
      if (Array.isArray(parsed.games)) games.push(...parsed.games);
    } catch {
      // ignore
    }
  }
  cached365Games = { ts: Date.now(), games };
  return games;
}

async function fetch365scoresGoals(
  homeTeam: string,
  awayTeam: string,
  sourceUrls: Record<string, string>
): Promise<RawGoalEvent[]> {
  let gameUrl = sourceUrls["365scores"];
  if (!gameUrl) {
    const games = await get365Games();
    const hit = games.find(
      (g) =>
        clubMatch(g.homeCompetitor?.name ?? "", homeTeam) &&
        clubMatch(g.awayCompetitor?.name ?? "", awayTeam)
    );
    if (hit?.id) {
      gameUrl = `https://webws.365scores.com/web/game/?appTypeId=5&langId=1&timezoneName=Europe/London&userCountryId=1&gameId=${hit.id}`;
    }
  }
  if (!gameUrl) return [];

  const raw = await getCachedBody(gameUrl, { Referer: "https://www.365scores.com/" });
  if (!raw) return [];

  try {
    const data = JSON.parse(raw);
    const game = data?.game ?? data;
    const homeId = game?.homeCompetitor?.id;

    // 365scores stores player names in game.members keyed by athlete/player id
    const memberMap = new Map<number, string>();
    for (const m of game?.members ?? []) {
      if (typeof m?.id === "number" && m?.name) {
        memberMap.set(m.id, String(m.name));
      }
    }

    const events: any[] = game?.events ?? [];
    let hSeq = 0;
    let aSeq = 0;
    const goals: RawGoalEvent[] = [];

    for (const ev of events) {
      const evTypeId = Number(ev.eventType?.id ?? ev.eventType ?? 0);
      const subTypeId = Number(ev.eventType?.subTypeId ?? 0);
      const typeName = String(ev.eventType?.name ?? "").toLowerCase();
      const isGoal = evTypeId === 1 || typeName.includes("goal");
      if (!isGoal) continue;

      const isHome = ev.competitorId === homeId;
      const playerId = Number(ev.playerId ?? ev.athleteId ?? 0);
      const rawScorer =
        memberMap.get(playerId) ||
        ev.playerName ||
        ev.athlete?.name ||
        "Pending";

      const isOwnGoal =
        subTypeId === 3 ||
        typeName.includes("own") ||
        Boolean(ev.isOwnGoal);

      goals.push({
        scoringTeam: isHome ? homeTeam : awayTeam,
        goalSeq: isHome ? ++hSeq : ++aSeq,
        minute: Number(ev.gameTime ?? ev.minute ?? 0),
        rawScorer,
        isOwnGoal,
      });
    }
    return goals;
  } catch {
    return [];
  }
}

// FLASHSCORE: Parse AA÷<id>, AE÷<home>, AF÷<away> from f_1_0_0_en_1, then fetch df_sui_1_<id>
interface FlashscoreMatchIndex {
  id: string;
  home: string;
  away: string;
}

let cachedFsIndex: { ts: number; matches: FlashscoreMatchIndex[] } | null = null;

async function getFlashscoreIndex(): Promise<FlashscoreMatchIndex[]> {
  if (cachedFsIndex && Date.now() - cachedFsIndex.ts < 60_000) {
    return cachedFsIndex.matches;
  }
  const matches: FlashscoreMatchIndex[] = [];
  for (const feed of ["f_1_-1_0_en_1", "f_1_0_0_en_1"]) {
    const raw = await getCachedBody(`https://local-global.flashscore.ninja/2/x/feed/${feed}`, {
      Referer: "https://www.flashscore.com/",
      "X-Fsign": "SW9D1eZo",
    });
    if (!raw || raw.length < 50) continue;

    for (const block of raw.split("~AA÷")) {
      const id = block.split("¬")[0]?.trim();
      if (!id || id.length > 16) continue;
      const homeMatch = block.match(/¬AE÷([^¬~]+)/);
      const awayMatch = block.match(/¬AF÷([^¬~]+)/);
      if (homeMatch && awayMatch) {
        matches.push({ id, home: homeMatch[1].trim(), away: awayMatch[1].trim() });
      }
    }
  }
  cachedFsIndex = { ts: Date.now(), matches };
  return matches;
}

async function fetchFlashscoreGoals(
  homeTeam: string,
  awayTeam: string,
  sourceUrls: Record<string, string>
): Promise<RawGoalEvent[]> {
  let fsId = sourceUrls.flashscore_id;
  if (!fsId) {
    const idx = await getFlashscoreIndex();
    const hit = idx.find((m) => clubMatch(m.home, homeTeam) && clubMatch(m.away, awayTeam));
    if (hit) fsId = hit.id;
  }
  if (!fsId) return [];

  const raw = await getCachedBody(`https://local-global.flashscore.ninja/2/x/feed/df_sui_1_${fsId}`, {
    Referer: "https://www.flashscore.com/",
    "X-Fsign": "SW9D1eZo",
  });
  if (!raw || raw.length < 20) return [];

  const goals: RawGoalEvent[] = [];
  let hSeq = 0;
  let aSeq = 0;

  for (const record of raw.split("~")) {
    if (!record.includes("IK÷")) continue;
    const fields: Record<string, string> = {};
    for (const part of record.split("¬")) {
      const sep = part.indexOf("÷");
      if (sep > 0) fields[part.slice(0, sep)] = part.slice(sep + 1);
    }

    const incidentKind = (fields.IK ?? "").toLowerCase();
    if (!incidentKind.includes("goal")) continue;

    // IA÷ = team side ("1" = home, "2" = away), IB÷ = minute, IF÷ = player name
    const isHome = fields.IA === "1";
    const minute = parseInt((fields.IB ?? "0").replace(/[^0-9]/g, ""), 10) || 0;
    const rawScorer = (fields.IF ?? "").trim();
    if (!rawScorer) continue;

    const isOwnGoal = incidentKind.includes("own");
    goals.push({
      scoringTeam: isHome ? homeTeam : awayTeam,
      goalSeq: isHome ? ++hSeq : ++aSeq,
      minute,
      rawScorer,
      isOwnGoal,
    });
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

  const clean = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
  const hWord = homeTeam.split(" ")[0];
  const aWord = awayTeam.split(" ")[0];
  const pos = clean.toLowerCase().indexOf(hWord.toLowerCase());
  if (pos === -1) return [];

  const windowHtml = clean.slice(Math.max(0, pos - 300), pos + 3000);
  if (!windowHtml.toLowerCase().includes(aWord.toLowerCase())) return [];

  const text = windowHtml.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const re = /(\d{1,3}(?:\+\d+)?)'\s*([A-Z][a-zÀ-ÿ'.-]+(?:\s+[A-Z][a-zÀ-ÿ'.-]+){0,2})(?:\s*\((OG|Pen)\))?/g;
  const goals: RawGoalEvent[] = [];
  let hSeq = 0;
  let aSeq = 0;
  let m: RegExpExecArray | null;

  while ((m = re.exec(text)) !== null) {
    goals.push({
      scoringTeam: homeTeam,
      goalSeq: ++hSeq,
      minute: parseInt(m[1].split("+")[0], 10),
      rawScorer: m[2].trim(),
      isOwnGoal: (m[3] ?? "").toUpperCase() === "OG",
    });
  }
  return goals;
}

async function fetchSofascoreGoals(homeTeam: string, awayTeam: string): Promise<RawGoalEvent[]> {
  const today = new Date().toISOString().slice(0, 10);
  const raw = await getCachedBody(`https://www.sofascore.com/api/v1/sport/football/scheduled-events/${today}`, {
    Referer: "https://www.sofascore.com/",
    Origin: "https://www.sofascore.com",
  });
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as {
      events?: Array<{ id?: number; homeTeam?: { name?: string }; awayTeam?: { name?: string } }>;
    };
    const hit = (parsed.events ?? []).find(
      (e) => clubMatch(e.homeTeam?.name ?? "", homeTeam) && clubMatch(e.awayTeam?.name ?? "", awayTeam)
    );
    if (!hit?.id) return [];

    const incRaw = await getCachedBody(`https://www.sofascore.com/api/v1/event/${hit.id}/incidents`, {
      Referer: "https://www.sofascore.com/",
      Origin: "https://www.sofascore.com",
    });
    if (!incRaw) return [];
    const incJson = JSON.parse(incRaw) as {
      incidents?: Array<{
        incidentType?: string;
        incidentClass?: string;
        isHome?: boolean;
        time?: number;
        player?: { name?: string };
      }>;
    };
    let hSeq = 0;
    let aSeq = 0;
    return (incJson.incidents ?? [])
      .filter((i) => i.incidentType === "goal")
      .sort((a, b) => Number(a.time ?? 0) - Number(b.time ?? 0))
      .map((g) => {
        const isHome = Boolean(g.isHome);
        return {
          scoringTeam: isHome ? homeTeam : awayTeam,
          goalSeq: isHome ? ++hSeq : ++aSeq,
          minute: Number(g.time ?? 0),
          rawScorer: g.player?.name ?? "Pending",
          isOwnGoal: String(g.incidentClass ?? "").toLowerCase().includes("own"),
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
  if (!html || html.length < 5000) return [];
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