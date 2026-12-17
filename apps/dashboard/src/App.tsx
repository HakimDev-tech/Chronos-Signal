export default function App() {
  return (
    <main className="shell">
      <header className="topbar">
        <a className="brand" href="/" aria-label="Chronos Signal home">
          <span className="brand-mark" aria-hidden="true">CS</span>
          <span>CHRONOS <strong>SIGNAL</strong></span>
        </a>
        <span className="environment">SYSTEM FOUNDATION</span>
      </header>

      <section className="intro" aria-labelledby="page-title">
        <p className="eyebrow">MISSION OPERATIONS</p>
        <h1 id="page-title">Mission control is being prepared.</h1>
        <p className="description">
          The dashboard shell is online. Live mission data will appear here when
          the game engine and telemetry stream are implemented.
        </p>
        <div className="status-line">
          <span className="status-dot" />
          <span>API connection not configured</span>
        </div>
      </section>

      <footer>
        <span>CHRONOS SIGNAL</span>
        <span>PHASE 1 · FOUNDATION</span>
      </footer>
    </main>
  );
}
