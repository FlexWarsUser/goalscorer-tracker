import { useEffect, useState } from "react";

interface SourceReading {
  rawScorer: string;
  normalizedPlayer: string;
  isOwnGoal: boolean;
  minute: number;
}

interface DiscrepancyRow {
  id: number;
  match_key: string;
  league_code: string;
  home_team: string;
  away_team: string;
  status: string;
  kickoff_utc: string;
  scoring_team: string;
  goal_seq: number;
  minute: number;
  readings: Record<string, SourceReading>;
  has_discrepancy: boolean;
  updated_at: string;
}

interface LeagueOption {
  code: string;
  name: string;
  enabled: boolean;
}

const SOURCES = [
  "livescore",
  "flashscore",
  "futbol24",
  "sofascore",
  "365scores",
  "besoccer",
];

export function App() {
  const [rows, setRows] = useState<DiscrepancyRow[]>([]);
  const [leagues, setLeagues] = useState<LeagueOption[]>([]);
  const [league, setLeague] = useState<string>("ALL");
  const [onlyDiscrepancies, setOnlyDiscrepancies] = useState<boolean>(false);
  const [autoRefreshSec, setAutoRefreshSec] = useState<number>(120);
  const [lastChecked, setLastChecked] = useState<string>(new Date().toLocaleTimeString());
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/leagues.json")
      .then((r) => r.json())
      .then((data: LeagueOption[]) => setLeagues(data.filter((l) => l.enabled)))
      .catch(() => setLeagues([]));
  }, []);

  async function loadData(silent = false) {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        league,
        onlyDiscrepancies: String(onlyDiscrepancies),
      });
      const res = await fetch(`/api/discrepancies?${params.toString()}`);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as { rows: DiscrepancyRow[] };
      setRows(data.rows ?? []);
      setLastChecked(new Date().toLocaleTimeString());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load");
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    loadData(false);
  }, [league, onlyDiscrepancies]);

  useEffect(() => {
    if (autoRefreshSec <= 0) return;
    const id = window.setInterval(() => {
      loadData(true);
    }, autoRefreshSec * 1000);
  const [clearing, setClearing] = useState(false);

  const handleHardDelete = async () => {
    if (!window.confirm("Hard delete all stored matches and goal readings from the database?")) return;
    setClearing(true);
    try {
      const res = await fetch("/api/clear", { method: "DELETE" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      window.location.reload();
    } catch (err) {
      alert(`Hard delete failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setClearing(false);
    }
  };

    return () => window.clearInterval(id);
  }, [autoRefreshSec, league, onlyDiscrepancies]);
  const [clearing, setClearing] = useState(false);

  const handleHardDelete = async () => {
    if (!window.confirm("Hard delete all stored matches and goal readings from the database?")) return;
    setClearing(true);
    try {
      const res = await fetch("/api/clear", { method: "DELETE" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      window.location.reload();
    } catch (err) {
      alert(`Hard delete failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setClearing(false);
    }
  };


  return (
    <div style={{ maxWidth: 1120, margin: "0 auto", padding: 24, fontFamily: "system-ui, sans-serif" }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 24 }}>Goalscorer Discrepancy Tracker</h1>
          <p style={{ margin: "4px 0 0", color: "#666", fontSize: 14 }}>
            Live cross-source goal monitor ({leagues.length} leagues  5-min poll  Last synced {lastChecked})
          </p>
        </div>
        <button onClick={() => loadData(false)} style={{ padding: "8px 14px", cursor: "pointer" }}>
          Refresh Now
        </button>
      </header>

      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", alignItems: "center", marginBottom: 20 }}>
        <label>
          League:{" "}
          <select value={league} onChange={(e) => setLeague(e.target.value)}>
            <option value="ALL">All Leagues ({leagues.length})</option>
            {leagues.map((l) => (
              <option key={l.code} value={l.code}>
                {l.name} ({l.code})
              </option>
            ))}
          </select>
        </label>

        <label>
          Auto-refresh:{" "}
          <select value={autoRefreshSec} onChange={(e) => setAutoRefreshSec(Number(e.target.value))}>
            <option value={60}>Every 60s</option>
            <option value={120}>Every 2m</option>
            <option value={300}>Every 5m</option>
            <option value={0}>Off</option>
          </select>
        </label>

        <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <input
            type="checkbox"
            checked={onlyDiscrepancies}
            onChange={(e) => setOnlyDiscrepancies(e.target.checked)}
          />
          Discrepancies only
        </label>
      </div>

      {loading && <p>Loading readings...</p>}
      {error && <p style={{ color: "#b91c1c" }}>Error: {error}</p>}

      {!loading && !error && rows.length === 0 && (
        <p style={{ color: "#666" }}>No goal readings recorded yet.</p>
      )}

      <div style={{ display: "grid", gap: 12 }}>
        {rows.map((row) => (
          <div
            key={row.id}
            style={{
              border: row.has_discrepancy ? "2px solid #dc2626" : "1px solid #d1d5db",
              borderRadius: 8,
              padding: 16,
              background: row.has_discrepancy ? "#fef2f2" : "#fff",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 10 }}>
              <strong>
                [{row.league_code}] {row.home_team} vs {row.away_team}  {row.scoring_team} Goal #{row.goal_seq} ({row.minute}&apos;)
              </strong>
              <span
                style={{
                  fontWeight: 700,
                  color: row.has_discrepancy ? "#b91c1c" : "#15803d",
                }}
              >
                {row.has_discrepancy ? "DISCREPANCY" : "ALIGNED"}  {row.status}
              </span>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8, fontSize: 13 }}>
              {SOURCES.map((src) => {
                const reading = row.readings?.[src];
  const [clearing, setClearing] = useState(false);

  const handleHardDelete = async () => {
    if (!window.confirm("Hard delete all stored matches and goal readings from the database?")) return;
    setClearing(true);
    try {
      const res = await fetch("/api/clear", { method: "DELETE" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      window.location.reload();
    } catch (err) {
      alert(`Hard delete failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setClearing(false);
    }
  };

                return (
                  <div key={src} style={{ padding: "6px 10px", background: "#f9fafb", borderRadius: 6 }}>
                    <div style={{ fontWeight: 600, textTransform: "capitalize" }}>{src}</div>
                    <div>{reading ? `${reading.normalizedPlayer} (${reading.minute}')` : ""}</div>
                  </div>
                );
              })}
            </div>

            <div style={{ marginTop: 8, fontSize: 12, color: "#666" }}>
              Updated: {new Date(row.updated_at).toLocaleTimeString()}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export default App;