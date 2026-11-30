export type SourceName = "livescore" | "flashscore" | "futbol24" | "sofascore" | "365scores" | "besoccer" | "opta" | "espn" | "worldcup26";

export const ALL_SOURCES: SourceName[] = ["livescore", "flashscore", "futbol24", "sofascore", "365scores", "besoccer", "opta", "espn", "worldcup26"];

export interface RawGoalEvent {
  scoringTeam: string;
  goalSeq: number;
  minute: number;
  rawScorer: string;
  isOwnGoal: boolean;
}

export interface NormalizedReading {
  rawScorer: string;
  normalizedPlayer: string;
  isOwnGoal: boolean;
  minute: number;
}

export function cleanName(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s*\((og|own goal|pen|p)\)\s*/gi, "")
    .replace(/\b(jr|sr|ii|iii|fc)\b\.?/gi, "")
    .toLowerCase()
    .replace(/[^a-z\s.-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function diceSimilarity(a: string, b: string): number {
  const s1 = a.replace(/[^a-z]/g, "");
  const s2 = b.replace(/[^a-z]/g, "");
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.length < 2 || s2.length < 2) return 0;

  const bigrams1 = new Map<string, number>();
  for (let i = 0; i < s1.length - 1; i++) {
    const bg = s1.slice(i, i + 2);
    bigrams1.set(bg, (bigrams1.get(bg) ?? 0) + 1);
  }

  let overlap = 0;
  for (let i = 0; i < s2.length - 1; i++) {
    const bg = s2.slice(i, i + 2);
    const count = bigrams1.get(bg) ?? 0;
    if (count > 0) {
      bigrams1.set(bg, count - 1);
      overlap++;
    }
  }

  return (2 * overlap) / (s1.length - 1 + (s2.length - 1));
}

export function isFuzzySamePlayer(nameA: string, nameB: string, threshold = 0.72): boolean {
  const a = cleanName(nameA);
  const b = cleanName(nameB);
  if (!a || !b) return false;
  if (a === b) return true;

  const tokensA = a.split(/[^a-z]+/).filter(Boolean);
  const tokensB = b.split(/[^a-z]+/).filter(Boolean);
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);

  const lastA = tokensA[tokensA.length - 1] ?? "";
  const lastB = tokensB[tokensB.length - 1] ?? "";

  if (lastA && lastB && lastA === lastB) {
    const firstA = tokensA[0] ?? "";
    const firstB = tokensB[0] ?? "";
    if (!firstA || !firstB || firstA[0] === firstB[0] || a.includes(b) || b.includes(a)) {
      return true;
    }
  }

  // Handle "Correia F." / "F. Correia" vs "Felix Correia" where surname appears in either position
  const sharedTokens = tokensA.filter((t) => t.length >= 2 && setB.has(t));
  if (sharedTokens.length > 0) {
    const initialsA = tokensA.filter((t) => t.length === 1);
    const initialsB = tokensB.filter((t) => t.length === 1);
    const nonSharedA = tokensA.filter((t) => t.length >= 2 && !setB.has(t));
    const nonSharedB = tokensB.filter((t) => t.length >= 2 && !setA.has(t));

    const initialsConflict =
      initialsA.length > 0 &&
      initialsB.length > 0 &&
      !initialsA.some((ia) => initialsB.includes(ia));

    const initialMatchesGivenA = initialsB.some((ib) => nonSharedA.some((na) => na.startsWith(ib)));
    const initialMatchesGivenB = initialsA.some((ia) => nonSharedB.some((nb) => nb.startsWith(ia)));

    if (!initialsConflict && (initialMatchesGivenA || initialMatchesGivenB || nonSharedA.length === 0 || nonSharedB.length === 0)) {
      return true;
    }
  }

  if (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a))) {
    return true;
  }

  return diceSimilarity(a, b) >= threshold;
}

export function normalizeGoal(raw: RawGoalEvent): NormalizedReading {
  const isOwnGoal = raw.isOwnGoal || /\b(own goal|og)\b/i.test(raw.rawScorer);
  const cleaned = cleanName(raw.rawScorer);
  const baseName = cleaned
    ? cleaned
        .split(" ")
        .map((w) => (w.length > 1 ? w[0].toUpperCase() + w.slice(1) : w.toUpperCase()))
        .join(" ")
    : "Pending";

  return {
    rawScorer: raw.rawScorer,
    normalizedPlayer: isOwnGoal ? `${baseName} (OG)` : baseName,
    isOwnGoal,
    minute: raw.minute,
  };
}

export async function fetchGoalsFromSource(
  source: SourceName,
  homeTeam: string,
  awayTeam: string,
  sourceUrls: Record<string, string>
): Promise<RawGoalEvent[]> {
  const endpoint = sourceUrls[source];
  if (!endpoint) return [];

  try {
    const res = await fetch(endpoint, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "application/json, text/plain, */*",
      },
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) return [];
    const text = (await res.text()).trim();

    if (text.startsWith("{") || text.startsWith("[")) {
      const data = JSON.parse(text) as {
        goals?: Array<{ team?: "home" | "away"; minute?: number; scorer?: string; ownGoal?: boolean }>;
      };

      if (Array.isArray(data.goals)) {
        let hSeq = 0;
        let aSeq = 0;
        return data.goals.map((g) => {
          const isAway = g.team === "away";
          return {
            scoringTeam: isAway ? awayTeam : homeTeam,
            goalSeq: isAway ? ++aSeq : ++hSeq,
            minute: Number(g.minute ?? 0),
            rawScorer: String(g.scorer ?? "Pending"),
            isOwnGoal: Boolean(g.ownGoal),
          };
        });
      }
    }

    return [];
  } catch {
    return [];
  }
}