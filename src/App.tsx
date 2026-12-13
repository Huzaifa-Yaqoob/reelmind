import { HashRouter, NavLink, Route, Routes } from "react-router-dom";

import { DetailScreen } from "./screens/DetailScreen";
import { ImportScreen } from "./screens/ImportScreen";
import { InboxScreen } from "./screens/InboxScreen";
import { LibraryScreen } from "./screens/LibraryScreen";
import { QueueScreen } from "./screens/QueueScreen";
import { SearchScreen } from "./screens/SearchScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { useLiveData } from "./live";

export function App() {
  return (
    <HashRouter>
      <div className="app">
        <header className="topbar">
          <NavLink to="/" className="wordmark" aria-label="ReelMind home">
            <span className="wordmark-mark" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
            <span className="wordmark-text">ReelMind</span>
          </NavLink>

          <nav className="topnav" aria-label="Primary">
            <NavLink to="/" end className="topnav-link">
              Search
            </NavLink>
            <NavLink to="/inbox" className="topnav-link">
              Inbox
            </NavLink>
            <NavLink to="/library" className="topnav-link">
              Library
            </NavLink>
            <NavLink to="/settings" className="topnav-link">
              <span className="topnav-gear" aria-hidden="true" />
              Settings
            </NavLink>
          </nav>
        </header>

        <main className="main">
          <Routes>
            <Route path="/" element={<SearchScreen />} />
            <Route path="/inbox" element={<InboxScreen />} />
            <Route path="/queue" element={<QueueScreen />} />
            <Route path="/library" element={<LibraryScreen />} />
            <Route path="/import" element={<ImportScreen />} />
            <Route path="/title/:id" element={<DetailScreen />} />
            <Route path="/settings" element={<SettingsScreen />} />
            <Route
              path="*"
              element={
                <div className="empty">
                  <h1>That page does not exist</h1>
                  <p className="muted">Head back to search to keep browsing.</p>
                </div>
              }
            />
          </Routes>
        </main>
        <LiveToast />
      </div>
    </HashRouter>
  );
}

function LiveToast() {
  const { toast, dismissToast } = useLiveData();
  if (!toast) return null;

  return (
    <div className="toast" role="status">
      <span>{toast}</span>
      <NavLink to="/inbox" className="toast-link" onClick={dismissToast}>
        Open inbox
      </NavLink>
      <button type="button" className="toast-close" onClick={dismissToast} aria-label="Dismiss">
        ×
      </button>
    </div>
  );
}
