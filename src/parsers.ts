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

    for (const block of raw.split("~AAÃƒÂ·")) {
      const id = block.split("Ã‚Â¬")[0]?.trim();
      if (!id || id.length > 16) continue;
      const homeMatch = block.match(/Ã‚Â¬AEÃƒÂ·([^Ã‚Â¬~]+)/);
      const awayMatch = block.match(/Ã‚Â¬AFÃƒÂ·([^Ã‚Â¬~]+)/);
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

  const normalizedRaw = raw.replace(/\u00c2\u00ac/g, "\u00ac").replace(/\u00c3\u00b7/g, "\u00f7");
  const goals: RawGoalEvent[] = [];
  let hSeq = 0;
  let aSeq = 0;

  for (const record of normalizedRaw.split("~")) {
    if (!record.includes("IK\u00f7")) continue;
    const fields: Record<string, string> = {};
    for (const part of record.split("\u00ac")) {
      const sep = part.indexOf("\u00f7");
      if (sep > 0) fields[part.slice(0, sep)] = part.slice(sep + 1);
    }

    const incidentKind = (fields.IK ?? "").toLowerCase();
    if (!incidentKind.includes("goal")) continue;

    const isHome = fields.IA === "1" || fields.IA === "home";
    const rawMin = String(fields.IB ?? "0").split("+")[0];
    const minute = parseInt(rawMin.replace(/[^0-9]/g, ""), 10) || 0;
    const rawScorer = (fields.IF ?? "").trim();
    if (!rawScorer || minute <= 0 || minute > 130) continue;

    goals.push({
      scoringTeam: isHome ? homeTeam : awayTeam,
      goalSeq: isHome ? ++hSeq : ++aSeq,
      minute,
      rawScorer,
      isOwnGoal: incidentKind.includes("own"),
    });
  }

  return goals;
}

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
      if (evTypeId !== 1 && !typeName.includes("goal")) continue;

      const isHome = ev.competitorId === homeId;
      const playerId = Number(ev.playerId ?? ev.athleteId ?? 0);
      const rawScorer =
        memberMap.get(playerId) ||
        ev.playerName ||
        ev.athlete?.name ||
        "Pending";

      goals.push({
        scoringTeam: isHome ? homeTeam : awayTeam,
        goalSeq: isHome ? ++hSeq : ++aSeq,
        minute: Number(ev.gameTime ?? ev.minute ?? 0),
        rawScorer,
        isOwnGoal: subTypeId === 3 || typeName.includes("own") || Boolean(ev.isOwnGoal),
      });
    }
    return goals;
  } catch {
    return [];
  }
}

const LEAGUE_SLUG_MAP: Record<string, string> = {
  epl: "eng.1",
  efl_ch: "eng.2",
  efl_l1: "eng.3",
  efl_l2: "eng.4",
  scot_prem: "sco.1",
  laliga: "esp.1",
  bundesliga: "ger.1",
  ligue1: "fra.1",
  seriea: "ita.1",
  eredivisie: "ned.1",
  primeira: "por.1",
  ucl: "uefa.champions",
  uel: "uefa.europa",
  uecl: "uefa.europa.conf",
  mls: "usa.1",
  aleague: "aus.1",
};

function resolveLeagueSlug(matchKey: string): string | null {
  const prefix = matchKey.split("_ls_")[0]?.toLowerCase() ?? "";
  return LEAGUE_SLUG_MAP[prefix] ?? null;
}

async function fetchEspnGoals(
  matchKey: string,
  homeTeam: string,
  awayTeam: string
): Promise<RawGoalEvent[]> {
  const slug = resolveLeagueSlug(matchKey);
  if (!slug) return [];

  const dates = [
    new Date(Date.now() - 86400_000).toISOString().slice(0, 10).replace(/-/g, ""),
    new Date().toISOString().slice(0, 10).replace(/-/g, ""),
  ];

  for (const d of dates) {
    const raw = await getCachedBody(
      `https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/scoreboard?dates=${d}`
    );
    if (!raw) continue;
    try {
      const json = JSON.parse(raw) as {
        events?: Array<{
          competitions?: Array<{
            competitors?: Array<{ homeAway?: string; team?: { id?: string; displayName?: string } }>;
            details?: Array<{
              scoringPlay?: boolean;
              ownGoal?: boolean;
              shootout?: boolean;
              clock?: { value?: number; displayValue?: string };
              team?: { id?: string };
              athletesInvolved?: Array<{ displayName?: string }>;
            }>;
          }>;
        }>;
      };

      const matched = (json.events ?? []).find((ev) => {
        const comps = ev.competitions?.[0]?.competitors ?? [];
        const h = comps.find((c) => c.homeAway === "home")?.team?.displayName ?? "";
        const a = comps.find((c) => c.homeAway === "away")?.team?.displayName ?? "";
        return clubMatch(h, homeTeam) && clubMatch(a, awayTeam);
      });

      const comp = matched?.competitions?.[0];
      if (!comp || !Array.isArray(comp.details)) continue;

      const homeId = comp.competitors?.find((c) => c.homeAway === "home")?.team?.id;
      let hSeq = 0;
      let aSeq = 0;
      const goals: RawGoalEvent[] = [];

      for (const det of comp.details) {
        if (!det.scoringPlay || det.shootout) continue;
        const isHome = det.team?.id === homeId;
        const minStr = (det.clock?.displayValue ?? "").replace(/[^0-9+]/g, "");
        const minute = minStr
          ? parseInt(minStr.split("+")[0], 10)
          : Math.max(1, Math.round((det.clock?.value ?? 0) / 60));
        const player = det.athletesInvolved?.[0]?.displayName ?? "Pending";

        goals.push({
          scoringTeam: isHome ? homeTeam : awayTeam,
          goalSeq: isHome ? ++hSeq : ++aSeq,
          minute,
          rawScorer: player,
          isOwnGoal: Boolean(det.ownGoal),
        });
      }

      if (goals.length > 0) return goals;
    } catch {
      // ignore
    }
  }
  return [];
}

async function fetchWorldcup26Goals(
  matchKey: string,
  homeTeam: string,
  awayTeam: string
): Promise<RawGoalEvent[]> {
  const slug = resolveLeagueSlug(matchKey);
  if (!slug) return [];

  const dates = [
    new Date(Date.now() - 86400_000).toISOString().slice(0, 10).replace(/-/g, ""),
    new Date().toISOString().slice(0, 10).replace(/-/g, ""),
  ];

  for (const d of dates) {
    const raw = await getCachedBody(
      `https://worldcup26.ir/get/soccer/${slug}/scoreboard?dates=${d}`
    );
    if (!raw) continue;

    try {
      const json = JSON.parse(raw) as {
        events?: Array<{
          id?: string;
          competitions?: Array<{
            competitors?: Array<{ homeAway?: string; team?: { id?: string; displayName?: string } }>;
            details?: Array<{
              scoringPlay?: boolean;
              ownGoal?: boolean;
              shootout?: boolean;
              clock?: { displayValue?: string };
              team?: { id?: string };
              athletesInvolved?: Array<{ displayName?: string }>;
            }>;
          }>;
        }>;
      };

      const matched = (json.events ?? []).find((ev) => {
        const comps = ev.competitions?.[0]?.competitors ?? [];
        const h = comps.find((c) => c.homeAway === "home")?.team?.displayName ?? "";
        const a = comps.find((c) => c.homeAway === "away")?.team?.displayName ?? "";
        return clubMatch(h, homeTeam) && clubMatch(a, awayTeam);
      });

      const comp = matched?.competitions?.[0];
      if (comp && Array.isArray(comp.details) && comp.details.length > 0) {
        const homeId = comp.competitors?.find((c) => c.homeAway === "home")?.team?.id;
        let hSeq = 0;
        let aSeq = 0;
        const goals: RawGoalEvent[] = [];
        for (const det of comp.details) {
          if (!det.scoringPlay || det.shootout) continue;
          const isHome = det.team?.id === homeId;
          const minute = parseInt((det.clock?.displayValue ?? "0").split("+")[0], 10) || 0;
          const player = det.athletesInvolved?.[0]?.displayName ?? "Pending";
          goals.push({
            scoringTeam: isHome ? homeTeam : awayTeam,
            goalSeq: isHome ? ++hSeq : ++aSeq,
            minute,
            rawScorer: player,
            isOwnGoal: Boolean(det.ownGoal),
          });
        }
        if (goals.length > 0) return goals;
      }

      if (matched?.id) {
        const playsRaw = await getCachedBody(
          `https://worldcup26.ir/get/soccer/${slug}/events/${matched.id}/plays`
        );
        if (playsRaw) {
          const playsJson = JSON.parse(playsRaw);
          const items: any[] = Array.isArray(playsJson) ? playsJson : playsJson?.plays ?? playsJson?.items ?? [];
          let hSeq = 0;
          let aSeq = 0;
          const goals: RawGoalEvent[] = [];
          for (const p of items) {
            const text = String(p.type ?? p.text ?? p.description ?? "").toLowerCase();
            if (!text.includes("goal")) continue;
            const isHome = p.isHome === true || String(p.side ?? "").toLowerCase() === "home";
            const minute = parseInt(String(p.minute ?? p.clock ?? "0").split("+")[0], 10) || 0;
            const player = p.playerName ?? p.athlete ?? p.scorer ?? "Pending";
            goals.push({
              scoringTeam: isHome ? homeTeam : awayTeam,
              goalSeq: isHome ? ++hSeq : ++aSeq,
              minute,
              rawScorer: player,
              isOwnGoal: text.includes("own") || Boolean(p.ownGoal),
            });
          }
          if (goals.length > 0) return goals;
        }
      }
    } catch {
      // ignore
    }
  }
  return [];
}

async function fetchFotmobGoals(homeTeam: string, awayTeam: string): Promise<RawGoalEvent[]> {
  for (const offsetDays of [-1, 0]) {
    const d = new Date(Date.now() + offsetDays * 86400_000).toISOString().slice(0, 10).replace(/-/g, "");
    const raw = await getCachedBody(`https://www.fotmob.com/api/matches?date=${d}`, {
      Referer: "https://www.fotmob.com/",
      Origin: "https://www.fotmob.com",
    });
    if (!raw) continue;
    try {
      const data = JSON.parse(raw) as {
        leagues?: Array<{ matches?: Array<{ id?: number; home?: { name?: string }; away?: { name?: string } }> }>;
      };
      const allMatches = (data.leagues ?? []).flatMap((l) => l.matches ?? []);
      const hit = allMatches.find(
        (m) => clubMatch(m.home?.name ?? "", homeTeam) && clubMatch(m.away?.name ?? "", awayTeam)
      );
      if (!hit?.id) continue;

      const detRaw = await getCachedBody(`https://www.fotmob.com/api/matchDetails?matchId=${hit.id}`, {
        Referer: "https://www.fotmob.com/",
        Origin: "https://www.fotmob.com",
      });
      if (!detRaw) return [];
      const det = JSON.parse(detRaw) as {
        header?: {
          events?: {
            homeTeamGoals?: Record<string, Array<{ nameStr?: string; fullName?: string; time?: number; ownGoal?: boolean }>>;
            awayTeamGoals?: Record<string, Array<{ nameStr?: string; fullName?: string; time?: number; ownGoal?: boolean }>>;
          };
        };
      };

      const goals: RawGoalEvent[] = [];
      let hSeq = 0;
      let aSeq = 0;

      const homeGroups = Object.values(det.header?.events?.homeTeamGoals ?? {}).flat();
      homeGroups.sort((a, b) => Number(a.time ?? 0) - Number(b.time ?? 0));
      for (const g of homeGroups) {
        goals.push({
          scoringTeam: homeTeam,
          goalSeq: ++hSeq,
          minute: Number(g.time ?? 0),
          rawScorer: String(g.fullName || g.nameStr || "Pending"),
          isOwnGoal: Boolean(g.ownGoal),
        });
      }

      const awayGroups = Object.values(det.header?.events?.awayTeamGoals ?? {}).flat();
      awayGroups.sort((a, b) => Number(a.time ?? 0) - Number(b.time ?? 0));
      for (const g of awayGroups) {
        goals.push({
          scoringTeam: awayTeam,
          goalSeq: ++aSeq,
          minute: Number(g.time ?? 0),
          rawScorer: String(g.fullName || g.nameStr || "Pending"),
          isOwnGoal: Boolean(g.ownGoal),
        });
      }

      return goals;
    } catch {
      continue;
    }
  }
  return [];
}

async function fetchBbcGoals(homeTeam: string, awayTeam: string): Promise<RawGoalEvent[]> {
  for (const offsetDays of [-1, 0]) {
    const d = new Date(Date.now() + offsetDays * 86400_000).toISOString().slice(0, 10);
    const html = await getCachedBody(`https://www.bbc.co.uk/sport/football/scores-fixtures/${d}`, {
      Referer: "https://www.bbc.co.uk/sport/football/scores-fixtures",
    });
    if (!html) continue;

    const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const homeWord = homeTeam.toLowerCase().split(" ")[0];
    const awayWord = awayTeam.toLowerCase().split(" ")[0];
    const idx = text.toLowerCase().indexOf(homeWord);
    if (idx === -1) continue;

    const windowText = text.slice(Math.max(0, idx - 120), idx + 900);
    if (!windowText.toLowerCase().includes(awayWord)) continue;

    const goals: RawGoalEvent[] = [];
    let seq = 0;
    const re = /([A-Z][A-Za-z\u00C0-\u00FF'-]+(?:\s+[A-Z][A-Za-z\u00C0-\u00FF'-]+){0,2})\s*\((\d{1,3})(?:\+\d+)?'(?:\s*(og|own goal|pen))?\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(windowText)) !== null) {
      const flag = (m[3] ?? "").toLowerCase();
      goals.push({
        scoringTeam: homeTeam,
        goalSeq: ++seq,
        minute: Number(m[2]),
        rawScorer: m[1].trim(),
        isOwnGoal: flag === "og" || flag === "own goal",
      });
    }
    if (goals.length > 0) return goals;
  }
  return [];
}

async function fetchSkySportsGoals(homeTeam: string, awayTeam: string): Promise<RawGoalEvent[]> {
  const html = await getCachedBody("https://www.skysports.com/scorecentre", {
    Referer: "https://www.skysports.com/",
  });
  if (!html) return [];

  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const homeWord = homeTeam.toLowerCase().split(" ")[0];
  const awayWord = awayTeam.toLowerCase().split(" ")[0];
  const idx = text.toLowerCase().indexOf(homeWord);
  if (idx === -1) return [];

  const block = text.slice(idx, idx + 700);
  if (!block.toLowerCase().includes(awayWord)) return [];

  const goals: RawGoalEvent[] = [];
  let seq = 0;
  // Matches Sky Score Centre blocks like "Frimpong 25 (og)" or "Son 22" or "Foster 90+4"
  const re = /\b([A-Z][A-Za-z\u00C0-\u00FF'-]+(?:\s+[A-Z][A-Za-z\u00C0-\u00FF'-]+)?)\s+(\d{1,3})(?:\+\d+)?(?:\s*\((og|pen)\))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(block)) !== null) {
    const candidate = m[1].trim();
    if (/^(GOAL|HT|FT|OFF|MLS|EPL|LG1)$/i.test(candidate)) continue;
    const min = Number(m[2]);
    if (min < 1 || min > 130) continue;
    goals.push({
      scoringTeam: homeTeam,
      goalSeq: ++seq,
      minute: min,
      rawScorer: candidate,
      isOwnGoal: (m[3] ?? "").toLowerCase() === "og",
    });
  }
  return goals;
}

export async function extractSourceGoals(
  source: SourceName,
  matchKey: string,
  homeTeam: string,
  awayTeam: string,
  sourceUrls: Record<string, string>
): Promise<RawGoalEvent[]> {
  if (source === "livescore") return fetchLivescoreGoals(homeTeam, awayTeam, sourceUrls);
  if (source === "flashscore") return fetchFlashscoreGoals(homeTeam, awayTeam, sourceUrls);
  if (source === "365scores") return fetch365scoresGoals(homeTeam, awayTeam, sourceUrls);
  if (source === "espn") return fetchEspnGoals(matchKey, homeTeam, awayTeam);
  if (source === "worldcup26") return fetchWorldcup26Goals(matchKey, homeTeam, awayTeam);
  if (source === "fotmob") return fetchFotmobGoals(homeTeam, awayTeam);
  if (source === "bbc") return fetchBbcGoals(homeTeam, awayTeam);
  if (source === "skysports") return fetchSkySportsGoals(homeTeam, awayTeam);
  return [];
}