import { HashRouter, NavLink, Route, Routes } from "react-router-dom";

import { DetailScreen } from "./screens/DetailScreen";
import { ImportScreen } from "./screens/ImportScreen";
import { LibraryScreen } from "./screens/LibraryScreen";
import { SearchScreen } from "./screens/SearchScreen";
import { SettingsScreen } from "./screens/SettingsScreen";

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
      </div>
    </HashRouter>
  );
}
