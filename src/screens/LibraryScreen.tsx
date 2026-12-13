import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { listLibrary } from "../api";
import { LibraryEditor } from "../components/LibraryEditor";
import { Poster } from "../components/Poster";
import { KIND_LABEL, STATUS_LABEL, STATUS_ORDER, aspectLabel, formatDate } from "../labels";
import type {
  LibraryFilter,
  LibraryPage,
  LibraryRow,
  LibrarySort,
  LibraryStatus,
  TitleKind,
} from "../types";

const KIND_FILTERS: { value: TitleKind | "all"; label: string }[] = [
  { value: "all", label: "Everything" },
  { value: "movie", label: "Films" },
  { value: "tv", label: "Series" },
  { value: "anime", label: "Anime" },
];

const RATING_FILTERS: { value: string; label: string; min?: number; max?: number; rated?: boolean }[] = [
  { value: "any", label: "Any rating" },
  { value: "9", label: "9 and up", min: 9 },
  { value: "8", label: "8 and up", min: 8 },
  { value: "7", label: "7 and up", min: 7 },
  { value: "5", label: "5 and under", max: 5 },
  { value: "unrated", label: "Unrated", rated: false },
  { value: "rated", label: "Rated", rated: true },
];

const SORTS: { value: LibrarySort; label: string }[] = [
  { value: "recent", label: "Recently changed" },
  { value: "rating", label: "Highest rated" },
  { value: "lastWatched", label: "Last watched" },
  { value: "year", label: "Newest release" },
  { value: "title", label: "Title A–Z" },
];

function ratingLabel(row: LibraryRow): string {
  if (row.rating == null) return "—";
  return row.rating.toFixed(1);
}

function tasteSummary(row: LibraryRow): string[] {
  const liked = row.likedAspects.map(aspectLabel);
  const disliked = row.dislikedAspects.map(aspectLabel);
  const parts: string[] = [];
  if (liked.length > 0) parts.push(`+ ${liked.join(", ")}`);
  if (disliked.length > 0) parts.push(`− ${disliked.join(", ")}`);
  if (parts.length === 0 && row.vibeTags.length > 0) {
    parts.push(row.vibeTags.join(" · "));
  }
  return parts;
}

export function LibraryScreen() {
  const [filter, setFilter] = useState<LibraryFilter>({ sort: "recent" });
  const [search, setSearch] = useState("");
  const [ratingFilter, setRatingFilter] = useState("any");
  const [page, setPage] = useState<LibraryPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setFilter((current) => {
        const next = search.trim() || null;
        if (current.query === next) return current;
        return { ...current, query: next };
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    listLibrary(filter)
      .then((result) => {
        if (cancelled) return;
        setPage(result);
        // Keep a selection across refreshes, and start on the first row so the
        // editor is ready without an extra click.
        setSelectedId((current) => current ?? result.rows[0]?.titleId ?? null);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(String(reason));
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [filter, refreshKey]);

  const refresh = useCallback(() => setRefreshKey((value) => value + 1), []);

  const rows = page?.rows ?? [];
  const selected = useMemo(
    () => rows.find((row) => row.titleId === selectedId) ?? rows[0] ?? null,
    [rows, selectedId],
  );

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 84,
    overscan: 8,
  });

  function chooseRating(value: string) {
    setRatingFilter(value);
    const preset = RATING_FILTERS.find((item) => item.value === value);
    setFilter((current) => ({
      ...current,
      minRating: preset?.min ?? null,
      maxRating: preset?.max ?? null,
      rated: preset?.rated ?? null,
    }));
  }

  function resetFilters() {
    setSearch("");
    setRatingFilter("any");
    setFilter({ sort: filter.sort });
  }

  const filtersActive =
    Boolean(filter.kind || filter.status || filter.genre || filter.query) ||
    filter.rated !== null && filter.rated !== undefined ||
    filter.minRating != null ||
    filter.maxRating != null ||
    filter.yearFrom != null ||
    filter.yearTo != null;

  const counts = page?.counts;

  return (
    <div className="library-screen">
      <header className="library-head">
        <div>
          <p className="eyebrow">Your library · local only</p>
          <h1 className="library-title">Your shelf, on your machine.</h1>
          <p className="library-sub">
            Every title you add stays in one SQLite file. Status, ratings, reasons and notes are
            yours — there is no account and nothing leaves this computer.
          </p>
        </div>
        <div className="library-head-actions">
          <Link to="/" className="button">
            Search titles
          </Link>
          <Link to="/import" className="button button-primary">
            Import history
          </Link>
        </div>
      </header>

      <section className="library-stats" aria-label="Library summary">
        <div className="stat">
          <span className="stat-value">{counts?.total ?? 0}</span>
          <span className="stat-label">on the shelf</span>
        </div>
        <div className="stat">
          <span className="stat-value">{counts?.watched ?? 0}</span>
          <span className="stat-label">watched</span>
        </div>
        <div className="stat">
          <span className="stat-value">{counts?.watching ?? 0}</span>
          <span className="stat-label">watching</span>
        </div>
        <div className="stat">
          <span className="stat-value">{counts?.rated ?? 0}</span>
          <span className="stat-label">rated with a reason</span>
        </div>
      </section>

      <div className="library-filters">
        <input
          className="input library-search"
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Filter by title…"
          aria-label="Filter library by title"
        />

        <div className="filter-chip-line">
        <div className="chip-row chip-row-tight" role="group" aria-label="Filter by kind">
          {KIND_FILTERS.map((item) => {
            const active = item.value === "all" ? !filter.kind : filter.kind === item.value;
            return (
              <button
                key={item.value}
                type="button"
                className={`chip ${active ? "chip-active" : ""}`}
                onClick={() =>
                  setFilter((current) => ({
                    ...current,
                    kind: item.value === "all" ? null : item.value,
                  }))
                }
                aria-pressed={active}
              >
                {item.label}
              </button>
            );
          })}
        </div>

        <div className="chip-row chip-row-tight" role="group" aria-label="Filter by status">
          <button
            type="button"
            className={`chip ${!filter.status ? "chip-active" : ""}`}
            onClick={() => setFilter((current) => ({ ...current, status: null }))}
            aria-pressed={!filter.status}
          >
            All · {counts?.total ?? 0}
          </button>
          {STATUS_ORDER.map((status: LibraryStatus) => (
            <button
              key={status}
              type="button"
              className={`chip ${filter.status === status ? "chip-active" : ""}`}
              onClick={() =>
                setFilter((current) => ({
                  ...current,
                  status: current.status === status ? null : status,
                }))
              }
              aria-pressed={filter.status === status}
            >
              {STATUS_LABEL[status]} · {counts?.[status] ?? 0}
            </button>
          ))}
        </div>
        </div>

        <div className="library-filter-row">
          <label className="field compact-field">
            <span className="field-label">Rating</span>
            <select
              className="input select"
              value={ratingFilter}
              onChange={(event) => chooseRating(event.target.value)}
            >
              {RATING_FILTERS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>

          <label className="field compact-field">
            <span className="field-label">Genre</span>
            <select
              className="input select"
              value={filter.genre ?? ""}
              onChange={(event) =>
                setFilter((current) => ({ ...current, genre: event.target.value || null }))
              }
            >
              <option value="">Any genre</option>
              {(page?.facets.genres ?? []).map((genre) => (
                <option key={genre} value={genre}>
                  {genre}
                </option>
              ))}
            </select>
          </label>

          <label className="field compact-field">
            <span className="field-label">From year</span>
            <input
              className="input"
              type="number"
              min={1888}
              max={2200}
              placeholder="Any"
              value={filter.yearFrom ?? ""}
              onChange={(event) =>
                setFilter((current) => ({
                  ...current,
                  yearFrom: event.target.value ? Number(event.target.value) : null,
                }))
              }
            />
          </label>

          <label className="field compact-field">
            <span className="field-label">To year</span>
            <input
              className="input"
              type="number"
              min={1888}
              max={2200}
              placeholder="Any"
              value={filter.yearTo ?? ""}
              onChange={(event) =>
                setFilter((current) => ({
                  ...current,
                  yearTo: event.target.value ? Number(event.target.value) : null,
                }))
              }
            />
          </label>

          <label className="field compact-field">
            <span className="field-label">Sort</span>
            <select
              className="input select"
              value={filter.sort ?? "recent"}
              onChange={(event) =>
                setFilter((current) => ({ ...current, sort: event.target.value as LibrarySort }))
              }
            >
              {SORTS.map((sort) => (
                <option key={sort.value} value={sort.value}>
                  {sort.label}
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            className="button button-quiet reset-filters"
            onClick={resetFilters}
            disabled={!filtersActive}
          >
            Reset
          </button>
        </div>
      </div>

      {error ? (
        <div className="banner banner-error" role="alert">
          <strong>The library could not be read.</strong>
          <p>{error}</p>
        </div>
      ) : null}

      <div className="library-body">
        <div className="library-list-wrap">
          {loading && !page ? (
            <div className="shelf-list" aria-busy="true">
              {Array.from({ length: 6 }).map((_, index) => (
                <div key={index} className="shelf-row shelf-row-skeleton">
                  <div className="skeleton shelf-poster" />
                  <div className="shelf-main">
                    <div className="skeleton skeleton-line wide" />
                    <div className="skeleton skeleton-line short" />
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          {!loading && rows.length === 0 && counts?.total === 0 ? (
            <div className="empty">
              <h1>Nothing on the shelf yet</h1>
              <p className="muted">
                Search for a title and add it, or bring your past history across in one import.
              </p>
              <div className="empty-actions">
                <Link to="/" className="button button-primary">
                  Search a title
                </Link>
                <Link to="/import" className="button">
                  Import history
                </Link>
              </div>
            </div>
          ) : null}

          {!loading && rows.length === 0 && counts && counts.total > 0 ? (
            <div className="empty">
              <h1>No titles match those filters</h1>
              <p className="muted">Widen a filter or reset them to see the whole shelf.</p>
              <button type="button" className="button" onClick={resetFilters}>
                Clear filters
              </button>
            </div>
          ) : null}

          {rows.length > 0 ? (
            <div className="shelf-list" ref={scrollRef}>
              <div
                className="shelf-virtual"
                style={{ height: `${virtualizer.getTotalSize()}px` }}
              >
                {virtualizer.getVirtualItems().map((virtualRow) => {
                  const row = rows[virtualRow.index];
                  const taste = tasteSummary(row);
                  const active = row.titleId === selectedId;
                  return (
                    <button
                      key={row.titleId}
                      type="button"
                      className={`shelf-row ${active ? "is-selected" : ""}`}
                      style={{
                        transform: `translateY(${virtualRow.start}px)`,
                        height: `${virtualRow.size - 8}px`,
                      }}
                      onClick={() => setSelectedId(row.titleId)}
                      aria-pressed={active}
                    >
                      <div className="shelf-poster">
                        <Poster url={row.posterUrl} title={row.title} />
                      </div>

                      <div className="shelf-main">
                        <span className="shelf-name">{row.title}</span>
                        <span className="shelf-meta">
                          {row.year ?? "—"} · {KIND_LABEL[row.kind]}
                          {row.genres.length > 0 ? ` · ${row.genres.slice(0, 2).join(", ")}` : ""}
                          {row.rewatchCount > 0 ? ` · ${row.rewatchCount} ${row.rewatchCount === 1 ? "rewatch" : "rewatches"}` : ""}
                        </span>
                        {taste.length > 0 ? (
                          <span className="shelf-taste">
                            {taste.map((line) => (
                              <span key={line}>{line}</span>
                            ))}
                          </span>
                        ) : null}
                        {row.lastWatchedAt ? (
                          <span className="shelf-meta">Last watched {formatDate(row.lastWatchedAt)}</span>
                        ) : null}
                      </div>

                      <div className="shelf-side">
                        <span className={`shelf-status shelf-status-${row.status}`}>
                          {STATUS_LABEL[row.status]}
                        </span>
                        <span className={`shelf-rating ${row.rating == null ? "is-empty" : ""}`}>
                          {ratingLabel(row)}
                        </span>
                        {row.recommend ? (
                          <span className="shelf-recommend" title="Would recommend to a friend">
                            ★ recommend
                          </span>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
        </div>

        <aside className="library-side">
          {selected ? (
            <LibraryEditor
              key={selected.titleId}
              titleId={selected.titleId}
              titleName={selected.title}
              onSaved={refresh}
              onRemoved={() => {
                setSelectedId(null);
                refresh();
              }}
              heading="Selected title"
            />
          ) : (
            <section className="panel shelf-placeholder">
              <p className="eyebrow">Nothing selected</p>
              <h2>Pick a title to rate it</h2>
              <p className="muted">
                Select a row to set its status, rating, what worked and what didn’t. One title at a
                time, without leaving the shelf.
              </p>
              {pagesHint(counts?.total ?? 0)}
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}

function pagesHint(total: number) {
  if (total === 0) return null;
  return (
    <div className="shelf-placeholder-facts">
      <p>
        <strong>{total}</strong> {total === 1 ? "title" : "titles"} stored locally, with{" "}
        <strong>0</strong> telemetry calls.
      </p>
    </div>
  );
}
