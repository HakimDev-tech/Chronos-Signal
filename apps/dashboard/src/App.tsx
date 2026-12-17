import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import type { DashboardServerMessage, DashboardSession, DashboardTelemetryEvent } from "../../../packages/contracts/src/index";

type ConnectionState = "disconnected" | "authenticating" | "connecting" | "connected";

function formatDuration(milliseconds: number | null): string {
  if (milliseconds === null) return "--:--";
  const seconds = Math.max(0, Math.ceil(milliseconds / 1_000));
  return Math.floor(seconds / 60).toString().padStart(2, "0") + ":" + (seconds % 60).toString().padStart(2, "0");
}

function statusLabel(status: DashboardSession["status"]): string {
  return status.replaceAll("_", " ");
}

function upsertSession(current: DashboardSession[], session: DashboardSession): DashboardSession[] {
  const index = current.findIndex((item) => item.id === session.id);
  if (index === -1) return [session, ...current];
  return current.map((item) => item.id === session.id ? session : item);
}

export default function App() {
  const [draftToken, setDraftToken] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [connection, setConnection] = useState<ConnectionState>("disconnected");
  const [error, setError] = useState("");
  const [sessions, setSessions] = useState<DashboardSession[]>([]);
  const [events, setEvents] = useState<DashboardTelemetryEvent[]>([]);
  const socketRef = useRef<WebSocket | null>(null);
  const tokenRef = useRef("");
  const reconnectTimer = useRef<number | null>(null);
  const retryCount = useRef(0);
  const connectRef = useRef<(token: string) => Promise<void>>(async () => undefined);

  const connect = useCallback(async (token: string) => {
    setConnection("authenticating");
    setError("");
    try {
      const response = await fetch("/dashboard/session", {
        method: "POST",
        cache: "no-store",
        headers: { authorization: "Bearer " + token }
      });
      if (response.status === 401) {
        tokenRef.current = "";
        setAccessToken("");
        throw new Error("Access denied. Check the dashboard access token.");
      }
      if (!response.ok) throw new Error("Dashboard authentication failed (HTTP " + response.status + ").");
      const payload = await response.json() as { ticket?: unknown };
      if (typeof payload.ticket !== "string" || !payload.ticket) throw new Error("Dashboard ticket response is invalid.");

      const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(
        scheme + "//" + window.location.host + "/dashboard/stream",
        ["chronos.signal.v1", "chronos.ticket." + payload.ticket]
      );
      socketRef.current = socket;
      setConnection("connecting");

      socket.onopen = () => {
        retryCount.current = 0;
        setConnection("connected");
        setError("");
      };
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(String(event.data)) as DashboardServerMessage;
          if (message.type === "snapshot") {
            setSessions(message.sessions);
            setEvents(message.events.slice(-100));
          } else if (message.type === "event") {
            setEvents((current) => [...current, message.event].slice(-100));
          } else if (message.type === "session_update") {
            setSessions((current) => upsertSession(current, message.session));
          } else if (message.type === "heartbeat") {
            setSessions((current) => current.map((session) => {
              const update = message.sessions.find((item) => item.id === session.id);
              return update ? { ...session, status: update.status, remainingMs: update.remainingMs } : session;
            }));
          }
        } catch {
          setError("Received an unreadable telemetry message.");
        }
      };
      socket.onerror = () => setError("Telemetry socket encountered a network error.");
      socket.onclose = () => {
        if (socketRef.current === socket) socketRef.current = null;
        setConnection("disconnected");
        if (tokenRef.current === token) {
          const delay = Math.min(1_000 * (2 ** retryCount.current), 10_000);
          retryCount.current += 1;
          reconnectTimer.current = window.setTimeout(() => {
            void connectRef.current(token);
          }, delay);
        }
      };
    } catch (cause) {
      setConnection("disconnected");
      setError(cause instanceof Error ? cause.message : "Unable to connect to mission telemetry.");
      if (tokenRef.current === token && !/Access denied/.test(cause instanceof Error ? cause.message : "")) {
        const delay = Math.min(1_000 * (2 ** retryCount.current), 10_000);
        retryCount.current += 1;
        reconnectTimer.current = window.setTimeout(() => {
          void connectRef.current(token);
        }, delay);
      }
    }
  }, []);

  connectRef.current = connect;

  useEffect(() => () => {
    tokenRef.current = "";
    if (reconnectTimer.current !== null) window.clearTimeout(reconnectTimer.current);
    socketRef.current?.close(1000, "Dashboard unmounted");
  }, []);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const token = draftToken.trim();
    if (!token) return;
    if (reconnectTimer.current !== null) window.clearTimeout(reconnectTimer.current);
    if (socketRef.current) {
      socketRef.current.onclose = null;
      socketRef.current.close(1000, "New dashboard authentication");
      socketRef.current = null;
    }
    tokenRef.current = token;
    setAccessToken(token);
    retryCount.current = 0;
    void connect(token);
  };

  const disconnect = () => {
    tokenRef.current = "";
    setAccessToken("");
    setDraftToken("");
    setConnection("disconnected");
    if (reconnectTimer.current !== null) window.clearTimeout(reconnectTimer.current);
    socketRef.current?.close(1000, "Operator disconnected");
    socketRef.current = null;
    setSessions([]);
    setEvents([]);
    setError("");
  };

  const activeSessions = sessions.filter((session) => !["won", "lost", "closed"].includes(session.status));
  const latencies = useMemo(() => events
    .filter((event) => event.type === "ai_request_completed" && typeof event.details.durationMs === "number")
    .map((event) => event.details.durationMs as number)
    .slice(-20), [events]);
  const averageLatency = latencies.length
    ? Math.round(latencies.reduce((total, value) => total + value, 0) / latencies.length)
    : null;
  const providerFailures = events.filter((event) => event.type.endsWith("_failed")).length;

  return (
    <main className="dashboard-shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Chronos Signal home">
          <span className="brand-mark">CS</span>
          <span>CHRONOS <strong>SIGNAL</strong></span>
        </a>
        <div className="topbar-right">
          <span className="environment">MISSION OPERATIONS / LIVE</span>
          <span className={"connection-state " + connection}>
            <span className="state-dot" />
            {connection}
          </span>
          {accessToken && <button className="quiet-button" onClick={disconnect}>Disconnect</button>}
        </div>
      </header>

      {!accessToken ? (
        <section className="login-panel">
          <p className="eyebrow">SECURE OPERATIONS CHANNEL</p>
          <h1>Mission control.</h1>
          <p className="muted-copy">Authenticate with the dashboard access token to open a read-only live telemetry stream.</p>
          <form className="login-form" onSubmit={handleSubmit}>
            <label htmlFor="dashboard-token">Access token</label>
            <input
              id="dashboard-token"
              type="password"
              autoComplete="off"
              value={draftToken}
              onChange={(event) => setDraftToken(event.target.value)}
              placeholder="Enter operator access token"
              required
            />
            <button type="submit" disabled={connection === "authenticating" || connection === "connecting"}>
              {connection === "authenticating" ? "Authenticating…" : "Open mission control"}
            </button>
          </form>
          {error && <p className="error-message" role="alert">{error}</p>}
          <p className="security-note">The token is held in memory only. The browser receives a short-lived, single-use WebSocket ticket.</p>
        </section>
      ) : (
        <div className="workspace">
          <section className="page-heading">
            <div>
              <p className="eyebrow">TELEMETRY FEED / READ ONLY</p>
              <h1>Mission overview</h1>
              <p className="muted-copy">Authoritative state and events emitted by the live Game Engine.</p>
            </div>
            <div className="heading-meta">
              <span className={"connection-state " + connection}><span className="state-dot" />{connection}</span>
              <span>{sessions.length} tracked sessions</span>
            </div>
          </section>

          {error && <p className="inline-error" role="status">{error}</p>}

          <section className="metrics-grid" aria-label="Operational metrics">
            <article className="metric-card">
              <span className="metric-label">ACTIVE MISSIONS</span>
              <strong>{activeSessions.length.toString().padStart(2, "0")}</strong>
              <span className="metric-foot">Non-terminal sessions</span>
            </article>
            <article className="metric-card">
              <span className="metric-label">AI AVG. LATENCY</span>
              <strong>{averageLatency === null ? "—" : averageLatency + " ms"}</strong>
              <span className="metric-foot">{latencies.length ? "Last " + latencies.length + " completed responses" : "Waiting for Gemini samples"}</span>
            </article>
            <article className="metric-card">
              <span className="metric-label">EVENT BUFFER</span>
              <strong>{events.length.toString().padStart(2, "0")}</strong>
              <span className="metric-foot">Most recent telemetry events</span>
            </article>
            <article className="metric-card">
              <span className="metric-label">PROVIDER FAILURES</span>
              <strong>{events.length ? providerFailures.toString().padStart(2, "0") : "—"}</strong>
              <span className="metric-foot">Gemini and Twilio failures in buffer</span>
            </article>
          </section>

          <section className="content-grid">
            <div className="panel sessions-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">GAME ENGINE</p>
                  <h2>Sessions</h2>
                </div>
                <span className="panel-count">{sessions.length}</span>
              </div>
              {sessions.length === 0 ? (
                <div className="empty-state">
                  <span className="empty-mark">∅</span>
                  <h3>No active telemetry</h3>
                  <p>Waiting for a real phone call. No demonstration data is injected.</p>
                </div>
              ) : (
                <div className="session-list">
                  {sessions.map((session) => {
                    const remaining = session.remainingMs;
                    const oxygen = remaining === null ? 0 : Math.max(0, Math.min(100, remaining / 165_000 * 100));
                    return (
                      <article className="session-card" key={session.id}>
                        <div className="session-topline">
                          <span className="session-id">{session.id.slice(0, 8).toUpperCase()}</span>
                          <span className={"status-pill status-" + session.status}>{statusLabel(session.status)}</span>
                        </div>
                        <div className="session-meta">
                          <span>LANGUAGE <strong>{session.language?.toUpperCase() ?? "—"}</strong></span>
                          <span>STARTED <strong>{session.missionStartedAt ? new Date(session.missionStartedAt).toLocaleTimeString() : "—"}</strong></span>
                        </div>
                        <div className="oxygen-row">
                          <span>OXYGEN REMAINING</span>
                          <strong className={remaining !== null && remaining <= 30_000 ? "critical-time" : ""}>{formatDuration(remaining)}</strong>
                        </div>
                        <div className="oxygen-track"><span style={{ width: oxygen + "%" }} /></div>
                        <div className="puzzle-progress">
                          <span className={session.progress.airlockInput || session.status !== "puzzle_1" ? "complete" : ""}>01 / AIRLOCK</span>
                          <span className={session.progress.powerCoreSolved ? "complete" : ""}>02 / POWER</span>
                          <span className={session.progress.navigationSolved ? "complete" : ""}>03 / NAVIGATION</span>
                        </div>
                        {session.progress.airlockInput && <p className="input-progress">DTMF BUFFER: {session.progress.airlockInput}</p>}
                      </article>
                    );
                  })}
                </div>
              )}
            </div>

            <aside className="panel events-panel">
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">SERVER EVENT STREAM</p>
                  <h2>Recent activity</h2>
                </div>
                <span className="live-tag">LIVE</span>
              </div>
              {events.length === 0 ? (
                <div className="empty-state compact">
                  <h3>No events received</h3>
                  <p>Events appear here as the backend processes real calls and puzzle inputs.</p>
                </div>
              ) : (
                <ol className="event-list">
                  {[...events].reverse().slice(0, 40).map((event) => (
                    <li key={event.sequence}>
                      <span className="event-sequence">{String(event.sequence).padStart(4, "0")}</span>
                      <div className="event-content">
                        <strong>{event.type.replaceAll("_", " ")}</strong>
                        <span>{new Date(event.occurredAt).toLocaleTimeString()} · {event.sessionId?.slice(0, 8) ?? "SYSTEM"}</span>
                        {Object.keys(event.details).length > 0 && (
                          <small>{Object.entries(event.details).map(([key, value]) => key + ": " + String(value)).join(" · ")}</small>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </aside>
          </section>
        </div>
      )}

      <footer>
        <span>CHRONOS SIGNAL / OPERATIONS</span>
        <span>BACKEND AUTHORITATIVE · DASHBOARD READ ONLY</span>
      </footer>
    </main>
  );
}
