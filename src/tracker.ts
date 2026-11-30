import { pool } from "./db";
import {
  ALL_SOURCES,
  SourceName,
  RawGoalEvent,
  NormalizedReading,
  normalizeGoal,
  isFuzzySamePlayer,
  cleanName,
} from "./normalizer";

export interface MatchRow {
  match_key: string;
  league_code: string;
  kickoff_utc: string;
  home_team: string;
  away_team: string;
  status: string;
  finished_at: string | null;
  source_urls: Record<string, string>;
}

function canonicalScoringTeam(rawTeam: string, homeTeam: string, awayTeam: string): string {
  const cleanedTeam = cleanName(rawTeam);
  if (!cleanedTeam) return homeTeam;

  if (isFuzzySamePlayer(rawTeam, homeTeam)) return homeTeam;
  if (isFuzzySamePlayer(rawTeam, awayTeam)) return awayTeam;

  const cleanedHome = cleanName(homeTeam);
  const cleanedAway = cleanName(awayTeam);

  const homeFirstWord = cleanedHome.split(" ")[0] ?? "";
  const awayFirstWord = cleanedAway.split(" ")[0] ?? "";

  if (homeFirstWord.length >= 4 && cleanedTeam.includes(homeFirstWord)) return homeTeam;
  if (awayFirstWord.length >= 4 && cleanedTeam.includes(awayFirstWord)) return awayTeam;

  return rawTeam.trim();
}

export function detectDiscrepancy(readingsBySource: Record<string, NormalizedReading>): boolean {
  const entries = Object.values(readingsBySource);
  if (entries.length < 2) return false;

  const ogFlags = new Set(entries.map((r) => r.isOwnGoal));
  if (ogFlags.size > 1) return true;

  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      if (!isFuzzySamePlayer(entries[i].normalizedPlayer, entries[j].normalizedPlayer)) {
        return true;
      }
      if (Math.abs(entries[i].minute - entries[j].minute) > 2) {
        return true;
      }
    }
  }

  return false;
}

export async function recordGoalReadings(
  match: MatchRow,
  sourceReadings: Partial<Record<SourceName, RawGoalEvent[]>>
): Promise<void> {
  const grouped = new Map<string, Partial<Record<SourceName, NormalizedReading>>>();

  for (const source of ALL_SOURCES) {
    const events = sourceReadings[source] ?? [];
    const byTeam = new Map<string, RawGoalEvent[]>();

    for (const ev of events) {
      const canonicalTeam = canonicalScoringTeam(ev.scoringTeam, match.home_team, match.away_team);
      const list = byTeam.get(canonicalTeam) ?? [];
      list.push({ ...ev, scoringTeam: canonicalTeam });
      byTeam.set(canonicalTeam, list);
    }

    for (const [canonicalTeam, teamEvents] of byTeam.entries()) {
      const sorted = [...teamEvents].sort((a, b) => a.minute - b.minute);
      sorted.forEach((ev, idx) => {
        const slotSeq = idx + 1;
        const key = `${canonicalTeam}::${slotSeq}`;
        const existing = grouped.get(key) ?? {};
        existing[source] = normalizeGoal({ ...ev, goalSeq: slotSeq });
        grouped.set(key, existing);
      });
    }
  }

  for (const [key, readingsMap] of grouped.entries()) {
    const [scoringTeam, seqStr] = key.split("::");
    const goalSeq = Number(seqStr);
    const firstReading = Object.values(readingsMap)[0];
    const minute = firstReading?.minute ?? 0;
    const hasDiscrepancy = detectDiscrepancy(readingsMap as Record<string, NormalizedReading>);

    await pool.query(
      `INSERT INTO goal_discrepancies (match_key, league_code, scoring_team, goal_seq, minute, readings, has_discrepancy, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, NOW())
       ON CONFLICT (match_key, scoring_team, goal_seq) DO UPDATE
       SET minute = EXCLUDED.minute,
           readings = EXCLUDED.readings,
           has_discrepancy = EXCLUDED.has_discrepancy,
           updated_at = NOW()`,
      [match.match_key, match.league_code, scoringTeam, goalSeq, minute, JSON.stringify(readingsMap), hasDiscrepancy]
    );
  }
}