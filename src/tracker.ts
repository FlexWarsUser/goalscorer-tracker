import { pool } from "./db";
import {
  ALL_SOURCES,
  SourceName,
  RawGoalEvent,
  NormalizedReading,
  normalizeGoal,
  isFuzzySamePlayer,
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
    for (const ev of events) {
      const key = `${ev.scoringTeam}::${ev.goalSeq}`;
      const existing = grouped.get(key) ?? {};
      existing[source] = normalizeGoal(ev);
      grouped.set(key, existing);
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