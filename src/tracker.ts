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
      if (Math.abs(entries[i].minute - entries[j].minute) > 3) {
        return true;
      }
    }
  }

  return false;
}

interface GoalCluster {
  scoringTeam: string;
  anchorMinute: number;
  readings: Partial<Record<SourceName, NormalizedReading>>;
}

export async function recordGoalReadings(
  match: MatchRow,
  sourceReadings: Partial<Record<SourceName, RawGoalEvent[]>>
): Promise<void> {
  const clusters: GoalCluster[] = [];

  for (const source of ALL_SOURCES) {
    const events = [...(sourceReadings[source] ?? [])].sort((a, b) => a.minute - b.minute);

    for (const ev of events) {
      const canonicalTeam = canonicalScoringTeam(ev.scoringTeam, match.home_team, match.away_team);
      const reading = normalizeGoal(ev);

      // Find an existing cluster for the same team within ±3 minutes that doesn't already have this source
      const existingCluster = clusters.find(
        (c) =>
          c.scoringTeam === canonicalTeam &&
          !c.readings[source] &&
          Math.abs(c.anchorMinute - ev.minute) <= 3
      );

      if (existingCluster) {
        existingCluster.readings[source] = reading;
      } else {
        clusters.push({
          scoringTeam: canonicalTeam,
          anchorMinute: ev.minute,
          readings: { [source]: reading },
        });
      }
    }
  }

  // Group clusters per team in chronological order and assign goal_seq 1..N
  const byTeam = new Map<string, GoalCluster[]>();
  for (const c of clusters) {
    const list = byTeam.get(c.scoringTeam) ?? [];
    list.push(c);
    byTeam.set(c.scoringTeam, list);
  }

  // Replace stale goal rows for this match so shifted sequence numbers don't linger
  await pool.query("DELETE FROM goal_discrepancies WHERE match_key = $1", [match.match_key]);

  for (const [scoringTeam, teamClusters] of byTeam.entries()) {
    teamClusters.sort((a, b) => a.anchorMinute - b.anchorMinute);

    for (let idx = 0; idx < teamClusters.length; idx++) {
      const cluster = teamClusters[idx];
      const goalSeq = idx + 1;
      const minute = cluster.anchorMinute;
      const hasDiscrepancy = detectDiscrepancy(cluster.readings as Record<string, NormalizedReading>);

      await pool.query(
        `INSERT INTO goal_discrepancies (match_key, league_code, scoring_team, goal_seq, minute, readings, has_discrepancy, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, NOW())`,
        [match.match_key, match.league_code, scoringTeam, goalSeq, minute, JSON.stringify(cluster.readings), hasDiscrepancy]
      );
    }
  }
}