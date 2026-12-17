import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { DashboardSession, DashboardTelemetrySnapshot, DashboardSessionResponse } from "@chronos/contracts";

type Connection = "disconnected" | "connecting" | "connected" | "error";

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");
const MISSION_DURATION_MS = 165_000;

function formatDuration(milliseconds: number | null): string {
  if (milliseconds === null) return "—";
  const seconds = Math.max(0, Math.ceil(milliseconds / 1_000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function formatTime(timestamp: number): string {
  return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(timestamp);
}

function statusLabel(status: string): string {
  return status.replaceAll("_", " ");
}

function OxygenMeter({ session, now, clockOffset }: { session: DashboardSession; now: number; clockOffset: number }) {
  const remaining = session.deadlineAt === null ? null : Math.max(0, session.deadlineAt - (now + clockOffset));
  const percentage = remaining === null ? 0 : Math.max(0, Math.min(100, remaining / MISSION_DURATION_MS * 100));
  return (
    <div className="oxygen">
      <div className="oxygen-heading">
        <span>OXYGEN RESERVE</span>
        <strong className={remaining !== null && remaining <= 30_000 ? "critical" : ""}>{formatDuration(remaining)}</strong>
      </div>
      <div className="meter"><span style={{ width: `${percentage}%` }} /></div>
    </div>
  );
}

function SessionCard({ session, now, clockOffset }: { session: DashboardSession; now: number; clockOffset: number }) {
  const active = ["puzzle_1", "puzzle_2", "puzzle_3"].includes(session.status);
  return (
    <article className="session-card">
      <div className="session-top">
        <div>
          <p className="eyebrow">SESSION · {session.id.slice(0, 8).toUpperCase()}</p>
          <h3>{statusLabel(session.status)}</h3>
        </div>
        <span className={`state-pill ${active ? "live" : session.status === "won" ? "won" : "ended"}`}>
          {active ? "LIVE" : session.status === "won" ? "SUCCESS" : "ENDED"}
        </span>
      </div>
      <div className="session-meta">
        <span>LANGUAGE <b>{session.language?.toUpperCase() ?? "—"}</b></span>
        <span>STARTED <b>{formatTime(session.createdAt)}</b></span>
      </div>
      <OxygenMeter session={session} now={now} clockOffset={clockOffset} />
      <div className="puzzle-progress">
        <span className="progress-label">MISSION OBJECTIVES</span>
        <div className="objective-row">
          <span className={session.progress.airlockSolved ? "complete" : ""}>01 · AIRLOCK {session.progress.airlockSolved ? "✓" : session.progress.airlockInputLength ? "…" : ""}</span>
          <span className={session.progress.powerCoreSolved ? "complete" : ""}>02 · POWER CORE</span>
          <span className={session.progress.navigationSolved ? "complete" : ""}>03 · NAVIGATION</span>
        </div>
      </div>
    </article>
  );
}

export default function App() {
  const [token, setToken] = useState("");
  const [connection, setConnection] = useState<Connection>("disconnected");
  const [snapshot, setSnapshot] = useState<DashboardTelemetrySnapshot | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now());
  const [clockOffset, setClockOffset] = useState(0);

  const connect = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    if (!token.trim()) {
      setError("Enter the dashboard access token.");
      return;
    }
    setConnection("connecting");
    setError("");
    try {
      const response = await fetch(`${API_BASE}/dashboard/session`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token })
      });
      if (!response.ok) throw new Error(response.status === 401 ? "Access denied. Check the dashboard token." : `Dashboard authentication failed (HTTP ${response.status}).`);
      const issued = await response.json() as DashboardSessionResponse;
      const socketUrl = new URL(`${API_BASE}/dashboard/stream`, window.location.origin);
      socketUrl.protocol = socketUrl.protocol === "https:" ? "wss:" : "ws:";
      socketUrl.searchParams.set("ticket", issued.ticket);
      const socket = new WebSocket(socketUrl);
      setToken("");
      socket.onopen = () => setConnection("connected");
      socket.onmessage = (message) => {
        try {
          const data = JSON.parse(String(message.data)) as DashboardTelemetrySnapshot;
          if (data.type !== "snapshot") return;
          setSnapshot(data);
          setClockOffset(data.serverNow - Date.now());
          setNow(Date.now());
        } catch {
          setError("Received an invalid telemetry payload.");
        }
      };
      socket.onerror = () => {
        setConnection("error");
        setError("Telemetry WebSocket connection failed.");
      };
      socket.onclose = () => setConnection((current) => current === "error" ? current : "disconnected");
    } catch (cause) {
      setConnection("error");
      setError(cause instanceof Error ? cause.message : "Unable to connect to telemetry.");
    }
  };

  // The server supplies an absolute deadline; this local display clock never changes game state.
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(interval);
  }, []);

  const activeSessions = snapshot?.sessions.filter((session) => ["puzzle_1", "puzzle_2", "puzzle_3"].includes(session.status)) ?? [];

  return (
    <main className="dashboard-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Chronos Signal home">
          <span className="brand-mark">CS</span>
          <span>CHRONOS <strong>SIGNAL</strong></span>
        </a>
        <div className="topbar-right">
          <span className="environment">MISSION OPERATIONS / TELEMETRY</span>
          <span className={`connection ${connection}`}><i />{connection.toUpperCase()}</span>
        </div>
      </header>

      {!snapshot ? (
        <section className="access-panel">
          <p className="eyebrow">RESTRICTED OPERATIONS CHANNEL</p>
          <h1>Mission control.</h1>
          <p className="description">Authenticate to access live mission telemetry. No sample or simulated mission data is displayed.</p>
          <form onSubmit={(event) => void connect(event)}>
            <label htmlFor="dashboard-token">DASHBOARD ACCESS TOKEN</label>
            <input id="dashboard-token" type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} placeholder="Enter access token" />
            <button type="submit" disabled={connection === "connecting"}>{connection === "connecting" ? "CONNECTING…" : "CONNECT TO TELEMETRY"}</button>
          </form>
          {error && <p className="error-message" role="alert">{error}</p>}
        </section>
      ) : (
        <>
          <section className="page-heading">
            <div>
              <p className="eyebrow">LIVE OPERATIONS · {formatTime(snapshot.generatedAt)}</p>
              <h1>Mission overview<span>.</span></h1>
              <p className="description">Authoritative game state streamed directly from the Chronos Signal API.</p>
            </div>
            <button className="secondary-button" onClick={() => window.location.reload()}>RECONNECT</button>
          </section>

          <section className="metrics-grid" aria-label="Mission metrics">
            <Metric label="ACTIVE MISSIONS" value={snapshot.totals.active} detail="Currently consuming oxygen" />
            <Metric label="MISSIONS COMPLETED" value={snapshot.totals.won} detail="Successful outcomes" />
            <Metric label="MISSIONS LOST" value={snapshot.totals.lost} detail="Failed or timed out" />
            <Metric label="AI AVG LATENCY" value={snapshot.latency.aiAverageMs === null ? "—" : `${snapshot.latency.aiAverageMs} ms`} detail={`P95 ${snapshot.latency.aiP95Ms === null ? "—" : `${snapshot.latency.aiP95Ms} ms`} · ${snapshot.latency.aiSamples} samples`} />
            <Metric label="VOICE AVG LATENCY" value={snapshot.latency.voiceAverageMs === null ? "—" : `${snapshot.latency.voiceAverageMs} ms`} detail={`${snapshot.latency.voiceSamples} measured turns`} />
            <Metric label="ERRORS · 15 MIN" value={snapshot.errorsLast15m} detail="AI, voice and SMS failures" alert={snapshot.errorsLast15m > 0} />
          </section>

          <section className="content-section">
            <div className="section-heading">
              <div><p className="eyebrow">SESSION REGISTRY</p><h2>Active missions <span>{snapshot.totals.active}</span></h2></div>
              <span className="section-note">Showing latest {snapshot.sessions.length} sessions</span>
            </div>
            {snapshot.sessions.length === 0 ? (
              <div className="empty-state"><span>⌁</span><h3>No missions yet</h3><p>New calls will appear here when the voice integration creates a game session.</p></div>
            ) : (
              <div className="sessions-grid">
                {snapshot.sessions.map((session) => <SessionCard key={session.id} session={session} now={now} clockOffset={clockOffset} />)}
              </div>
            )}
          </section>

          <section className="content-section event-section">
            <div className="section-heading">
              <div><p className="eyebrow">SYSTEM ACTIVITY</p><h2>Event stream</h2></div>
              <span className="section-note">Latest {snapshot.events.length} events · server timestamp</span>
            </div>
            {snapshot.events.length === 0 ? (
              <div className="empty-state compact"><h3>Awaiting telemetry</h3><p>Game and provider events will be recorded as missions progress.</p></div>
            ) : (
              <div className="event-table">
                {snapshot.events.map((event) => (
                  <div className="event-row" key={event.id}>
                    <time>{formatTime(event.occurredAt)}</time>
                    <span className={`event-category ${event.category}`}>{event.category.toUpperCase()}</span>
                    <span className="event-message">{event.message}</span>
                    <span className="event-duration">{event.durationMs === undefined ? "—" : `${event.durationMs} ms`}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
          <footer><span>CHRONOS SIGNAL · OPERATIONS</span><span>SERVER TIME {formatTime(snapshot.serverNow)} · LIVE STREAM</span></footer>
        </>
      )}
    </main>
  );
}

function Metric({ label, value, detail, alert = false }: { label: string; value: string | number; detail: string; alert?: boolean }) {
  return (
    <article className={`metric-card ${alert ? "alert" : ""}`}>
      <p>{label}</p><strong>{value}</strong><span>{detail}</span>
    </article>
  );
}
