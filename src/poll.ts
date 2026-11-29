import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import { initSchema, pool } from "./db";
import { discoverLeagueMatches, LeagueConfig } from "./discover";
import { ALL_SOURCES, SourceName, RawGoalEvent } from "./normalizer";
import { extractSourceGoals } from "./parsers";
import { MatchRow, recordGoalReadings } from "./tracker";

dotenv.config();

async function runPoll(): Promise<void> {
  await initSchema();

  const leaguesPath = path.resolve(__dirname, "../config/leagues.json");
  const leagues = (JSON.parse(fs.readFileSync(leaguesPath, "utf8")) as LeagueConfig[]).filter(
    (l) => l.enabled
  );

  console.log(`Loaded ${leagues.length} enabled leagues.`);

  let discoveredTotal = 0;
  for (const league of leagues) {
    const count = await discoverLeagueMatches(league);
    discoveredTotal += count;
  }
  console.log(`Discovered/synced ${discoveredTotal} matches across enabled leagues.`);

  const forceRun = process.env.FORCE_RUN === "true";

  const { rows } = await pool.query<MatchRow>(
    forceRun
      ? `SELECT * FROM matches ORDER BY kickoff_utc DESC LIMIT 50`
      : `SELECT * FROM matches
         WHERE status = 'LIVE'
            OR (status = 'SCHEDULED' AND kickoff_utc <= NOW() + INTERVAL '15 minutes')
            OR (status = 'FT' AND finished_at >= NOW() - INTERVAL '45 minutes')`
  );

  console.log(`Active matches to poll: ${rows.length} (FORCE_RUN=${forceRun})`);

  for (const match of rows) {
    const sourceReadings: Partial<Record<SourceName, RawGoalEvent[]>> = {};

    await Promise.all(
      ALL_SOURCES.map(async (source) => {
        const events = await extractSourceGoals(
          source,
          match.match_key,
          match.home_team,
          match.away_team,
          match.source_urls || {}
        );
        if (events.length > 0) {
          sourceReadings[source] = events;
        }
      })
    );

    if (Object.keys(sourceReadings).length > 0) {
      await recordGoalReadings(match, sourceReadings);
      console.log(`Updated readings for ${match.match_key} (${match.home_team} vs ${match.away_team})`);
    }
  }
}

runPoll()
  .then(() => console.log("Poll complete."))
  .catch((err) => {
    console.error("Poll error:", err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await pool.end();
    process.exit();
  });