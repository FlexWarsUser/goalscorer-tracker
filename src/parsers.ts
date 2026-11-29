import { RawGoalEvent, SourceName, cleanName } from "./normalizer";

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "application/json, text/plain, */*",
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

const ESPN_SLUGS: Record<string, string> = {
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

interface EspnEvent {
  competitions?: Array<{
    competitors?: Array<{ homeAway?: string; team?: { id?: string; displayName?: string; shortDisplayName?: string } }>;
    details?: Array<{
      scoringPlay?: boolean;
      ownGoal?: boolean;
      shootout?: boolean;
      clock?: { value?: number; displayValue?: string };
      team?: { id?: string };
      athletesInvolved?: Array<{ displayName?: string; shortName?: string }>;
    }>;
  }>;
}

const espnCache = new Map<string, { ts: number; events: EspnEvent[] }>();

async function getEspnEvents(slug: string): Promise<EspnEvent[]> {
  const cached = espnCache.get(slug);
  if (cached && Date.now() - cached.ts < 60_000) {
    return cached.events;
  }

  const dates = [
    new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10).replace(/-/g, ""),
    new Date().toISOString().slice(0, 10).replace(/-/g, ""),
  ];

  const allEvents: EspnEvent[] = [];
  for (const d of dates) {
    try {
      const res = await fetch(
        `https://site.api.espn.com/apis/site/v2/sports/soccer/${slug}/scoreboard?dates=${d}`,
        { headers: BROWSER_HEADERS, signal: AbortSignal.timeout(8000) }
      );
      if (!res.ok) continue;
      const json = (await res.json()) as { events?: EspnEvent[] };
      if (Array.isArray(json.events)) allEvents.push(...json.events);
    } catch {
      // continue on single date timeout
    }
  }

  espnCache.set(slug, { ts: Date.now(), events: allEvents });
  return allEvents;
}

async function fetchEspnGoals(
  matchKey: string,
  homeTeam: string,
  awayTeam: string
): Promise<RawGoalEvent[]> {
  const prefix = matchKey.split("_ls_")[0]?.toLowerCase() ?? "";
  const slug = ESPN_SLUGS[prefix];
  if (!slug) return [];

  const events = await getEspnEvents(slug);
  const matched = events.find((ev) => {
    const comps = ev.competitions?.[0]?.competitors ?? [];
    const h = comps.find((c) => c.homeAway === "home")?.team?.displayName ?? "";
    const a = comps.find((c) => c.homeAway === "away")?.team?.displayName ?? "";
    return clubMatch(h, homeTeam) && clubMatch(a, awayTeam);
  });

  const comp = matched?.competitions?.[0];
  if (!comp || !Array.isArray(comp.details)) return [];

  const homeId = comp.competitors?.find((c) => c.homeAway === "home")?.team?.id;
  let hSeq = 0;
  let aSeq = 0;
  const goals: RawGoalEvent[] = [];

  for (const d of comp.details) {
    if (!d.scoringPlay || d.shootout) continue;
    const isHome = d.team?.id === homeId;
    const minStr = (d.clock?.displayValue ?? "").replace(/[^0-9+]/g, "");
    const minute = minStr ? parseInt(minStr.split("+")[0], 10) : Math.max(1, Math.round((d.clock?.value ?? 0) / 60));
    const player = d.athletesInvolved?.[0]?.displayName ?? "Pending";

    goals.push({
      scoringTeam: isHome ? homeTeam : awayTeam,
      goalSeq: isHome ? ++hSeq : ++aSeq,
      minute,
      rawScorer: player,
      isOwnGoal: Boolean(d.ownGoal),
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
  if (source === "livescore") {
    return fetchLivescoreGoals(homeTeam, awayTeam, sourceUrls);
  }
  if (source === "365scores") {
    return fetchEspnGoals(matchKey, homeTeam, awayTeam);
  }
  return [];
}