import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { Link } from "react-router-dom";

import {
  assignImportRow,
  commitImport,
  getLatestImportBatch,
  previewImport,
  resolveImport,
  searchTitles,
  skipImportRow,
} from "../api";
import { KIND_LABEL, STATUS_LABEL, aspectLabel } from "../labels";
import type {
  CommitResult,
  ImportDecision,
  ImportFormat,
  ImportPreview,
  ImportRow,
  Title,
} from "../types";

const SAMPLE_CSV = `Title,Year,Type,Status,Rating,Liked,Disliked,Vibes,TMDB ID
Dune,2021,movie,watched,9,story;music;world-building,pacing,epic;desert,438631
Breaking Bad,2008,tv,watched,10,characters;story;tone,,slow burn;crime,1396
Frieren,2023,anime,watching,8.5,animation;music;world-building,pacing,cozy;fantasy,209867
`;

type Busy = "idle" | "previewing" | "resolving" | "committing";

const DECISION_LABEL: Record<ImportDecision, string> = {
  pending: "Waiting",
  accepted: "Imported",
  skipped: "Skipped",
};

function matchLabel(row: ImportRow): string {
  if (row.matched) {
    if (row.matchMethod === "externalId") return `Matched by provider id · ${row.matched.title}`;
    if (row.matchMethod === "localTitle") return `Matched locally · ${row.matched.title}`;
    if (row.matchMethod === "manual") return `Matched by hand or provider lookup · ${row.matched.title}`;
  }
  return "Not matched yet";
}

function rowTaste(row: ImportRow): string {
  const parts: string[] = [];
  if (row.likedAspects.length > 0) {
    parts.push(`+ ${row.likedAspects.map(aspectLabel).join(", ")}`);
  }
  if (row.dislikedAspects.length > 0) {
    parts.push(`− ${row.dislikedAspects.map(aspectLabel).join(", ")}`);
  }
  if (row.vibeTags.length > 0) parts.push(row.vibeTags.join(" · "));
  return parts.join("  ·  ");
}

export function ImportScreen() {
  const [text, setText] = useState("");
  const [format, setFormat] = useState<ImportFormat>("auto");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [busy, setBusy] = useState<Busy>("idle");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [result, setResult] = useState<CommitResult | null>(null);
  const [matchRow, setMatchRow] = useState<string | null>(null);
  const [matchQuery, setMatchQuery] = useState("");
  const [matchResults, setMatchResults] = useState<Title[]>([]);
  const [matchBusy, setMatchBusy] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [sourceOpen, setSourceOpen] = useState(true);
  const fileInput = useRef<HTMLInputElement>(null);

  // A batch is persisted, so a half-reviewed import is waiting after a restart.
  useEffect(() => {
    let cancelled = false;
    getLatestImportBatch()
      .then((batch) => {
        if (!cancelled && batch) {
          setPreview((current) => current ?? batch);
          setSourceOpen(false);
        }
      })
      .catch(() => {
        // No batch yet is a normal first run; the paste panel is the empty state.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const unmatchable = useMemo(
    () =>
      preview?.rows.filter((row) => !row.matched && row.decision === "pending").length ?? 0,
    [preview],
  );

  const importable = useMemo(
    () =>
      preview?.rows.filter((row) => row.matched && row.decision === "pending").length ?? 0,
    [preview],
  );

  async function runPreview() {
    setBusy("previewing");
    setError(null);
    setNotice(null);
    setResult(null);
    try {
      const next = await previewImport(text, format);
      setPreview(next);
      setSourceOpen(false);
      setMatchRow(null);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy("idle");
    }
  }

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setText(content);
      setFileName(file.name);
      setFormat(
        file.name.toLowerCase().endsWith(".json")
          ? "json"
          : file.name.toLowerCase().endsWith(".csv")
            ? "csv"
            : "auto",
      );
      setPreview(null);
      setResult(null);
      setError(null);
    } catch (reason) {
      setError(`That file could not be read: ${String(reason)}`);
    } finally {
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function runResolve() {
    if (!preview) return;
    setBusy("resolving");
    setError(null);
    setNotice(null);
    try {
      const resolved = await resolveImport(preview.batchId);
      setPreview(resolved.preview);
      setResult(null);
      setNotice(
        `Looked up ${unmatchable} ${unmatchable === 1 ? "row" : "rows"}: ${resolved.resolved} matched, ${resolved.stillUnmatched} still need a human.`,
      );
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy("idle");
    }
  }

  async function runCommit() {
    if (!preview) return;
    setBusy("committing");
    setError(null);
    setNotice(null);
    try {
      const committed = await commitImport(preview.batchId);
      setPreview(committed.preview);
      setResult(committed);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy("idle");
    }
  }

  async function onSkip(row: ImportRow) {
    if (!preview) return;
    try {
      const next = await skipImportRow(
        preview.batchId,
        row.key,
        row.decision !== "skipped",
      );
      setPreview(next);
      setResult(null);
    } catch (reason) {
      setError(String(reason));
    }
  }

  function openMatch(row: ImportRow) {
    setMatchRow(row.key);
    setMatchQuery(row.title);
    setMatchResults([]);
    setError(null);
  }

  async function runMatchSearch() {
    const query = matchQuery.trim();
    if (query.length < 2) return;
    setMatchBusy(true);
    setError(null);
    try {
      const response = await searchTitles(query, "all");
      setMatchResults(response.hits);
    } catch (reason) {
      setError(String(reason));
    } finally {
      setMatchBusy(false);
    }
  }

  async function assign(row: ImportRow, title: Title) {
    if (!preview) return;
    try {
      const next = await assignImportRow(preview.batchId, row.key, title.id);
      setPreview(next);
      setResult(null);
      setMatchRow(null);
      setMatchResults([]);
      setNotice(`Assigned “${title.title}”.`);
    } catch (reason) {
      setError(String(reason));
    }
  }

  const canCommit = Boolean(preview && importable > 0 && !result);

  return (
    <div className="import-screen">
      <header className="library-head">
        <div>
          <p className="eyebrow">Bulk import · paste or file</p>
          <h1 className="library-title">Bring your past history across.</h1>
          <p className="library-sub">
            Paste CSV or JSON, or point at a file. Rows are matched to provider ids first, then to
            a unique local title. Anything ambiguous waits for you — nothing is guessed.
          </p>
        </div>
        <div className="library-head-actions">
          <Link to="/library" className="button">
            Back to library
          </Link>
        </div>
      </header>

      <details
        className="panel import-source"
        open={sourceOpen}
        onToggle={(event) => setSourceOpen(event.currentTarget.open)}
      >
        <summary className="import-source-summary">
          <span>1 · Paste or choose a file</span>
          <span className="muted">
            {preview ? "Collapsed while you review. Click to start another import." : "CSV or JSON"}
          </span>
        </summary>
        <div className="panel-head">
          <div>
            <h2>1 · Paste or choose a file</h2>
            <p>
              Header names are forgiving: <code>title</code> or <code>name</code>,{" "}
              <code>tmdb_id</code>, <code>imdb_id</code>, <code>rating</code>,{" "}
              <code>liked</code>, <code>status</code>. CSV and JSON both work.
            </p>
          </div>
          <span className="status status-neutral">{text.trim() ? `${text.split("\n").length} lines` : "Empty"}</span>
        </div>

        <textarea
          className="input textarea import-textarea"
          rows={10}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setPreview(null);
            setResult(null);
          }}
          placeholder={SAMPLE_CSV}
          aria-label="Paste CSV or JSON history"
          spellCheck={false}
        />

        <div className="import-controls">
          <div className="segmented segmented-small" role="group" aria-label="Import format">
            {(["auto", "csv", "json"] as ImportFormat[]).map((value) => (
              <button
                key={value}
                type="button"
                className={format === value ? "segmented-item is-active" : "segmented-item"}
                onClick={() => setFormat(value)}
                aria-pressed={format === value}
              >
                {value === "auto" ? "Auto-detect" : value.toUpperCase()}
              </button>
            ))}
          </div>

          <label className="button file-button">
            <input
              ref={fileInput}
              type="file"
              accept=".csv,.json,.txt,text/csv,application/json,text/plain"
              onChange={onFile}
            />
            Choose a file
          </label>
          {fileName ? <span className="muted">{fileName}</span> : null}

          <button
            type="button"
            className="button"
            onClick={() => {
              setText(SAMPLE_CSV);
              setFormat("auto");
              setPreview(null);
              setResult(null);
              setError(null);
            }}
          >
            Load sample
          </button>

          <button
            type="button"
            className="button button-primary"
            onClick={() => void runPreview()}
            disabled={busy !== "idle" || text.trim().length === 0}
          >
            {busy === "previewing" ? "Reading…" : "Preview import"}
          </button>
        </div>
      </details>

      {error ? (
        <div className="banner banner-error" role="alert">
          <strong>That step did not finish.</strong>
          <p>{error}</p>
        </div>
      ) : null}

      {notice ? (
        <div className="banner banner-ok" role="status">
          {notice}
        </div>
      ) : null}

      {result ? (
        <div className={`banner ${result.remaining > 0 ? "banner-warn" : "banner-ok"}`} role="status">
          <strong>
            {result.saved} {result.saved === 1 ? "title" : "titles"} imported
            {result.remaining > 0 ? `, ${result.remaining} still waiting` : ""}.
          </strong>
          <p>
            {result.heldRatings > 0
              ? `${result.heldRatings} imported ${result.heldRatings === 1 ? "rating was" : "ratings were"} held back because they had no structured reason. Add a reason in the library and the rating can be set there.`
              : "Every imported rating carried at least one structured reason."}
          </p>
          {result.messages.length > 0 ? (
            <ul>
              {result.messages.slice(0, 5).map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          ) : null}
          <p>
            <Link to="/library" className="chip chip-link">
              Open the library
            </Link>
          </p>
        </div>
      ) : null}

      {preview ? (
        <section className="panel import-preview">
          <div className="panel-head">
            <div>
              <h2>2 · Review {preview.counts.total} rows</h2>
              <p>
                {preview.source.toUpperCase()} detected. {preview.counts.matched} matched,{" "}
                {preview.counts.unmatched} unmatched, {preview.counts.needsAttention} need
                attention.
              </p>
            </div>
            <span className={`status ${preview.committedAt ? "status-ok" : "status-neutral"}`}>
              {preview.committedAt ? "Committed" : "Reviewing"}
            </span>
          </div>

          <div className="import-stats">
            <div className="stat">
              <span className="stat-value">{preview.counts.total}</span>
              <span className="stat-label">rows</span>
            </div>
            <div className="stat">
              <span className="stat-value">{preview.counts.matched}</span>
              <span className="stat-label">matched</span>
            </div>
            <div className="stat">
              <span className="stat-value">{preview.counts.unmatched}</span>
              <span className="stat-label">unmatched</span>
            </div>
            <div className="stat">
              <span className="stat-value">{preview.counts.needsAttention}</span>
              <span className="stat-label">need attention</span>
            </div>
            <div className="stat">
              <span className="stat-value">{preview.counts.accepted}</span>
              <span className="stat-label">imported</span>
            </div>
          </div>

          <div className="import-actions">
            <button
              type="button"
              className="button"
              onClick={() => void runResolve()}
              disabled={busy !== "idle" || unmatchable === 0}
            >
              {busy === "resolving" ? "Searching providers…" : `Find matches for ${unmatchable}`}
            </button>
            <button
              type="button"
              className="button button-primary"
              onClick={() => void runCommit()}
              disabled={busy !== "idle" || !canCommit}
            >
              {busy === "committing"
                ? "Importing…"
                : `Import ${importable} matched ${importable === 1 ? "title" : "titles"}`}
            </button>
            <span className="muted">
              Unmatched and skipped rows stay here; matching them later never loses the batch.
            </span>
          </div>

          <div className="import-rows">
            {preview.rows.map((row) => {
              const expanded = matchRow === row.key;
              return (
                <div
                  key={row.key}
                  className={`import-row ${row.decision === "skipped" ? "is-skipped" : ""} ${row.decision === "accepted" ? "is-accepted" : ""}`}
                >
                  <div className="import-row-top">
                    <div className="import-row-name">
                      <strong>{row.title || "(no title)"}</strong>
                      <span className="muted">
                        {row.year ?? "—"} · {row.kindHint ? KIND_LABEL[row.kindHint] : "kind unknown"} ·{" "}
                        {STATUS_LABEL[row.status]}
                        {row.rating != null ? ` · ${row.rating.toFixed(1)}/10` : ""}
                      </span>
                      <span className={row.matched ? "import-match" : "import-match is-missing"}>
                        {matchLabel(row)}
                      </span>
                      {rowTaste(row) ? <span className="import-taste">{rowTaste(row)}</span> : null}
                    </div>

                    <div className="import-row-side">
                      <span
                        className={`status ${
                          row.decision === "accepted"
                            ? "status-ok"
                            : row.decision === "skipped"
                              ? "status-off"
                              : row.matched
                                ? "status-neutral"
                                : "status-off"
                        }`}
                      >
                        {DECISION_LABEL[row.decision]}
                      </span>
                      {row.decision !== "accepted" ? (
                        <>
                          <button
                            type="button"
                            className="button button-tiny"
                            onClick={() => openMatch(row)}
                          >
                            {expanded ? "Close" : "Find match"}
                          </button>
                          <button
                            type="button"
                            className="button button-tiny button-quiet"
                            onClick={() => void onSkip(row)}
                          >
                            {row.decision === "skipped" ? "Unskip" : "Skip"}
                          </button>
                        </>
                      ) : null}
                    </div>
                  </div>

                  {row.issue ? <p className="import-issue">{row.issue}</p> : null}

                  {expanded ? (
                    <div className="import-match-panel">
                      <div className="tag-input-row">
                        <input
                          className="input"
                          value={matchQuery}
                          onChange={(event) => setMatchQuery(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") {
                              event.preventDefault();
                              void runMatchSearch();
                            }
                          }}
                          placeholder="Search TMDB and AniList for this title"
                          aria-label={`Search a match for ${row.title}`}
                        />
                        <button
                          type="button"
                          className="button"
                          onClick={() => void runMatchSearch()}
                          disabled={matchBusy || matchQuery.trim().length < 2}
                        >
                          {matchBusy ? "Searching…" : "Search"}
                        </button>
                      </div>

                      {matchResults.length > 0 ? (
                        <div className="import-candidates">
                          {matchResults.slice(0, 8).map((hit) => (
                            <button
                              key={hit.id}
                              type="button"
                              className="import-candidate"
                              onClick={() => void assign(row, hit)}
                            >
                              {hit.posterUrl ? (
                                <img src={hit.posterUrl} alt="" loading="lazy" />
                              ) : (
                                <span className="import-candidate-empty" aria-hidden="true" />
                              )}
                              <span>
                                <strong>{hit.title}</strong>
                                <small>
                                  {hit.year ?? "—"} · {KIND_LABEL[hit.kind]}
                                </small>
                              </span>
                            </button>
                          ))}
                        </div>
                      ) : matchBusy ? null : (
                        <p className="hint">
                          Search finds titles through the same providers as the search screen and
                          stores the one you pick locally.
                        </p>
                      )}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}
