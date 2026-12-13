import { useCallback, useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";

import {
  clearTmdbKey,
  getDbInfo,
  getSettings,
  setTmdbKey,
  testTmdb,
} from "../api";
import type { DbInfo, SettingsView } from "../types";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatCount(value: number): string {
  return new Intl.NumberFormat().format(value);
}

type Notice = { tone: "ok" | "warn" | "error"; message: string } | null;

export function SettingsScreen() {
  const [settings, setSettings] = useState<SettingsView | null>(null);
  const [db, setDb] = useState<DbInfo | null>(null);
  const [keyInput, setKeyInput] = useState("");
  const [busy, setBusy] = useState<"save" | "test" | "clear" | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [update, setUpdate] = useState<Update | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const isPackaged = !import.meta.env.DEV;
  const isAndroid = typeof navigator !== "undefined" && /Android/i.test(navigator.userAgent);

  const refresh = useCallback(async () => {
    const [settingsView, dbInfo] = await Promise.all([getSettings(), getDbInfo()]);
    setSettings(settingsView);
    setDb(dbInfo);
  }, []);

  useEffect(() => {
    refresh().catch((reason: unknown) => setLoadError(String(reason)));
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      getVersion().then(setVersion).catch(() => setVersion(null));
    }
  }, [refresh]);

  async function copySetupCommand() {
    const command = isPackaged
      ? "reelmind-mcp --install-agents"
      : "node packages/mcp-server/dist/index.js --install-agents";
    try {
      await navigator.clipboard.writeText(command);
      setNotice({ tone: "ok", message: "Setup command copied." });
    } catch {
      setNotice({
        tone: "warn",
        message: `Copy failed. Run this yourself: ${command}`,
      });
    }
  }

  async function checkForUpdates() {
    setChecking(true);
    setNotice(null);
    try {
      const found = await check();
      setUpdate(found);
      setNotice(
        found
          ? { tone: "ok", message: `ReelMind ${found.version} is available.` }
          : { tone: "ok", message: "You are running the latest release." },
      );
    } catch (reason) {
      setNotice({
        tone: "warn",
        message: `Update check did not finish: ${String(reason)}`,
      });
    } finally {
      setChecking(false);
    }
  }

  async function installUpdate() {
    if (!update) return;
    setInstalling(true);
    setNotice(null);
    try {
      await update.downloadAndInstall();
      await relaunch();
    } catch (reason) {
      setNotice({ tone: "error", message: `Install failed: ${String(reason)}` });
      setInstalling(false);
    }
  }

  async function save() {
    const trimmed = keyInput.trim();
    if (!trimmed) return;

    setBusy("save");
    setNotice(null);
    try {
      const view = await setTmdbKey(trimmed);
      setSettings(view);
      setKeyInput("");
      setNotice({ tone: "ok", message: "Key saved on this device. Testing it now…" });

      const status = await testTmdb();
      setNotice(
        status.ok
          ? { tone: "ok", message: `Key saved and verified. ${status.message}` }
          : { tone: "warn", message: status.message },
      );
      await refresh();
    } catch (reason: unknown) {
      setNotice({ tone: "error", message: String(reason) });
    } finally {
      setBusy(null);
    }
  }

  async function test() {
    setBusy("test");
    setNotice(null);
    try {
      const status = await testTmdb();
      setNotice({ tone: status.ok ? "ok" : "warn", message: status.message });
    } catch (reason: unknown) {
      setNotice({ tone: "error", message: String(reason) });
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!window.confirm("Remove the TMDB key from this device?")) return;

    setBusy("clear");
    setNotice(null);
    try {
      const view = await clearTmdbKey();
      setSettings(view);
      setNotice({ tone: "warn", message: "Key removed. Movies and TV will be skipped until a new key is added." });
      await refresh();
    } catch (reason: unknown) {
      setNotice({ tone: "error", message: String(reason) });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="settings">
      <header className="settings-head">
        <h1>Settings</h1>
        <p className="muted">
          ReelMind runs entirely on this machine. Nothing here is uploaded, and there is no account
          to sign into.
        </p>
      </header>

      {loadError ? (
        <div className="banner banner-error" role="alert">
          <strong>Settings could not load.</strong>
          <p>{loadError}</p>
        </div>
      ) : null}

      {notice ? (
        <div className={`banner banner-${notice.tone}`} role="status">
          {notice.message}
        </div>
      ) : null}

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>TMDB</h2>
            <p className="muted">Supplies films, series, artwork and IMDb ids.</p>
          </div>
          <span className={`status ${settings?.tmdbConfigured ? "status-ok" : "status-off"}`}>
            {settings?.tmdbConfigured ? "Configured" : "Not configured"}
          </span>
        </div>

        {settings?.tmdbConfigured ? (
          <p className="panel-line">
            Using key <code>{settings.tmdbHint}</code> from {settings.tmdbSource === "environment" ? "an environment variable" : "this device's settings"}.
          </p>
        ) : (
          <p className="panel-line">
            Create a free key at themoviedb.org → Settings → API, then paste it below. A v3 key or a
            v4 read token both work.
          </p>
        )}

        <form
          className="key-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="field">
            <span className="field-label">API key</span>
            <input
              className="input"
              type="password"
              value={keyInput}
              onChange={(event) => setKeyInput(event.target.value)}
              placeholder={settings?.tmdbConfigured ? "Paste a new key to replace the old one" : "Paste your TMDB key"}
              autoComplete="off"
              spellCheck={false}
            />
          </label>

          <div className="actions">
            <button
              type="submit"
              className="button button-primary"
              disabled={!keyInput.trim() || busy !== null}
            >
              {busy === "save" ? "Saving…" : "Save key"}
            </button>
            <button
              type="button"
              className="button"
              onClick={() => void test()}
              disabled={busy !== null || !settings?.tmdbConfigured}
            >
              {busy === "test" ? "Testing…" : "Test connection"}
            </button>
            {settings?.tmdbConfigured && settings.tmdbSource === "settings" ? (
              <button
                type="button"
                className="button button-quiet"
                onClick={() => void remove()}
                disabled={busy !== null}
              >
                {busy === "clear" ? "Removing…" : "Remove key"}
              </button>
            ) : null}
          </div>
        </form>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>AniList</h2>
            <p className="muted">Supplies anime titles, episode counts and MAL ids.</p>
          </div>
          <span className="status status-ok">Always available</span>
        </div>
        <p className="panel-line">AniList's public GraphQL API needs no key and no account.</p>
      </section>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Agent connection</h2>
            <p className="muted">
              Connect Claude Code, OpenCode or Gemini CLI to this library over stdio.
            </p>
          </div>
          <span className="status status-neutral">MCP</span>
        </div>

        <p className="panel-line">
          Run this once on this machine. It detects installed agents, backs up their config, then
          adds the ReelMind server. The agent reads and writes the same database as this window.
        </p>

        <div className="command-row">
          <code>
            {isPackaged
              ? "reelmind-mcp --install-agents"
              : "node packages/mcp-server/dist/index.js --install-agents"}
          </code>
          <button type="button" className="button button-tiny" onClick={() => void copySetupCommand()}>
            Copy
          </button>
        </div>

        <p className="hint">
          Add <code>--dry-run</code> to see the plan first. Add <code>--all</code> to register even
          when an agent is not installed. The server is also available with{" "}
          <code>--print-config</code> if you prefer to paste the JSON yourself.
        </p>

        {isAndroid ? (
          <div className="banner banner-warn" role="note">
            <strong>Agents run on your computer, not on Android.</strong>
            <p>
              This Android build can browse, rate and keep the library. The local MCP server needs a
              desktop install because agents run in a terminal on the same machine.
            </p>
          </div>
        ) : null}
      </section>

      {!isAndroid ? (
      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Updates</h2>
            <p className="muted">Signed releases from the GitHub release feed.</p>
          </div>
          <span className="status status-neutral">{version ? `v${version}` : "Local build"}</span>
        </div>
        <p className="panel-line">
          Updates are signed and verified before they install. A packaged build checks the latest
          GitHub release; a development build does not.
        </p>
        <div className="actions">
          <button
            type="button"
            className="button"
            onClick={() => void checkForUpdates()}
            disabled={checking || !isPackaged}
          >
            {checking ? "Checking…" : "Check for updates"}
          </button>
          {update ? (
            <button
              type="button"
              className="button button-primary"
              onClick={() => void installUpdate()}
              disabled={installing}
            >
              {installing ? "Installing…" : `Install ${update.version}`}
            </button>
          ) : null}
          {!isPackaged ? (
            <span className="muted">Update checks are disabled in development.</span>
          ) : null}
        </div>
      </section>
      ) : null}

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Local store</h2>
            <p className="muted">One SQLite file shared by the app and the MCP server.</p>
          </div>
          <span className="status status-neutral">SQLite</span>
        </div>

        {db ? (
          <dl className="facts">
            <div>
              <dt>Database file</dt>
              <dd>
                <code>{db.path}</code>
              </dd>
            </div>
            <div>
              <dt>Size</dt>
              <dd>{formatBytes(db.sizeBytes)}</dd>
            </div>
            <div>
              <dt>Titles stored</dt>
              <dd>{formatCount(db.titleCount)}</dd>
            </div>
            <div>
              <dt>Cached responses</dt>
              <dd>{formatCount(db.cacheRows)}</dd>
            </div>
            <div>
              <dt>Schema version</dt>
              <dd>{db.schemaVersion}</dd>
            </div>
          </dl>
        ) : (
          <p className="muted">Reading the database…</p>
        )}
      </section>
    </div>
  );
}
