import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { actOnRecommendation, listRecommendations } from "../api";
import { Poster } from "../components/Poster";
import { KIND_LABEL } from "../labels";
import { useLiveData } from "../live";
import type {
  FeedbackReason,
  Recommendation,
  RecommendationAction,
  RecommendationSignal,
} from "../types";

const FILTERS: { value: "new" | "saved" | "all" | "dismissed" | "watched"; label: string }[] = [
  { value: "new", label: "New" },
  { value: "saved", label: "Watchlist" },
  { value: "watched", label: "Watched" },
  { value: "dismissed", label: "Dismissed" },
  { value: "all", label: "Everything" },
];

const SOURCE_LABEL: Record<string, string> = {
  affinity: "Your shelf pattern",
  tmdb_recommendations: "TMDB recommendations",
  tmdb_similar: "TMDB similar",
  anilist_recommendations: "AniList recommendations",
  library: "Your watchlist",
};

const REASONS: { value: FeedbackReason; label: string }[] = [
  { value: "too-slow", label: "Too slow" },
  { value: "too-fast", label: "Too fast" },
  { value: "wrong-mood", label: "Wrong mood" },
  { value: "too-violent", label: "Too violent" },
  { value: "not-my-genre", label: "Not my genre" },
  { value: "already-seen", label: "Already seen it" },
  { value: "other", label: "Something else" },
];

function sourceLabel(source?: string): string {
  if (!source) return "Agent pick";
  return SOURCE_LABEL[source] ?? source;
}

function signalLabel(signal: RecommendationSignal): string {
  return signal.label ?? signal.key.replace(/^[a-z]+:/, "").replace(/-/g, " ");
}

function scoreLabel(score?: number): string {
  if (score == null) return "—";
  return score.toFixed(2);
}

function matchesFilter(rec: Recommendation, filter: string): boolean {
  return filter === "all" ? true : rec.status === filter;
}

export function InboxScreen() {
  const { version } = useLiveData();
  const [recs, setRecs] = useState<Recommendation[]>([]);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["value"]>("new");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [reasonFor, setReasonFor] = useState<string | null>(null);
  const [reasonNote, setReasonNote] = useState("");
  const [active, setActive] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const cardRefs = useRef<Array<HTMLElement | null>>([]);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    listRecommendations(undefined, 200)
      .then((rows) => {
        setRecs(rows);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        setError(String(reason));
        setLoading(false);
      });
  }, []);

  useEffect(load, [load, version]);

  const visible = useMemo(
    () => recs.filter((rec) => matchesFilter(rec, filter)),
    [recs, filter],
  );

  useEffect(() => {
    setActive(0);
    setReasonFor(null);
  }, [filter]);

  useEffect(() => {
    if (active >= visible.length) setActive(Math.max(0, visible.length - 1));
    cardRefs.current[active]?.scrollIntoView({ block: "nearest" });
  }, [active, visible.length]);

  const counts = useMemo(
    () =>
      FILTERS.reduce<Record<string, number>>((out, item) => {
        out[item.value] =
          item.value === "all"
            ? recs.length
            : recs.filter((rec) => rec.status === item.value).length;
        return out;
      }, {}),
    [recs],
  );

  const act = useCallback(
    async (
      rec: Recommendation,
      action: RecommendationAction,
      reason?: FeedbackReason,
      note?: string,
    ) => {
      setBusy(rec.id);
      setError(null);
      setMessage(null);
      try {
        await actOnRecommendation(rec.id, action, reason ?? null, note ?? null);
        setReasonFor(null);
        setReasonNote("");
        setMessage(
          action === "save"
            ? `Added ${rec.title.title} to your watchlist.`
            : action === "watched"
              ? `Marked ${rec.title.title} watched.`
              : action === "reject"
                ? `Noted: ${REASONS.find((item) => item.value === reason)?.label ?? "rejected"}. The next run will learn from it.`
                : `Dismissed ${rec.title.title}.`,
        );
        load();
      } catch (failure) {
        setError(String(failure));
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;

      const current = visible[active];

      if (event.key === "j" || event.key === "ArrowDown") {
        event.preventDefault();
        setActive((value) => Math.min(visible.length - 1, value + 1));
      } else if (event.key === "k" || event.key === "ArrowUp") {
        event.preventDefault();
        setActive((value) => Math.max(0, value - 1));
      } else if (event.key === "Enter" && current) {
        event.preventDefault();
        setExpanded((previous) => {
          const next = new Set(previous);
          if (next.has(current.id)) next.delete(current.id);
          else next.add(current.id);
          return next;
        });
      } else if (event.key === "a" && current) {
        event.preventDefault();
        void act(current, "save");
      } else if (event.key === "w" && current) {
        event.preventDefault();
        void act(current, "watched");
      } else if (event.key === "x" && current) {
        event.preventDefault();
        setReasonFor(current.id);
      } else if (event.key === "d" && current) {
        event.preventDefault();
        void act(current, "dismiss");
      }
    }

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, act, visible]);

  function toggleWhy(id: string) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  return (
    <div className="inbox-screen">
      <header className="inbox-head">
        <div>
          <p className="eyebrow">Inbox · written by the agent</p>
          <h1 className="library-title">What to watch next.</h1>
          <p className="library-sub">
            The agent writes picks into the same local database. They arrive here live, with the
            reasons and the evidence it used. Nothing about the ranking is hidden.
          </p>
        </div>
        <div className="library-head-actions">
          <Link to="/queue" className="button">
            Watchlist queue
          </Link>
          <button type="button" className="button" onClick={load} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </header>

      <div className="inbox-filter-line">
        <div className="chip-row" role="group" aria-label="Filter recommendations">
          {FILTERS.map((item) => (
            <button
              key={item.value}
              type="button"
              className={`chip ${filter === item.value ? "chip-active" : ""}`}
              onClick={() => setFilter(item.value)}
              aria-pressed={filter === item.value}
            >
              {item.label} · {counts[item.value] ?? 0}
            </button>
          ))}
        </div>
        <p className="keyboard-hint">
          <kbd>j</kbd>/<kbd>k</kbd> move · <kbd>Enter</kbd> why · <kbd>a</kbd> watchlist ·{" "}
          <kbd>w</kbd> watched · <kbd>x</kbd> not for me · <kbd>d</kbd> dismiss
        </p>
      </div>

      {error ? (
        <div className="banner banner-error" role="alert">
          <strong>That action did not finish.</strong>
          <p>{error}</p>
        </div>
      ) : null}

      {message ? (
        <div className="banner banner-ok" role="status">
          {message}
        </div>
      ) : null}

      {loading && recs.length === 0 ? (
        <div className="rec-list" aria-busy="true">
          {Array.from({ length: 3 }).map((_, index) => (
            <div key={index} className="rec-card rec-card-skeleton">
              <div className="skeleton rec-poster" />
              <div className="rec-body">
                <div className="skeleton skeleton-line wide" />
                <div className="skeleton skeleton-line" />
                <div className="skeleton skeleton-line short" />
              </div>
            </div>
          ))}
        </div>
      ) : null}

      {!loading && recs.length === 0 ? (
        <section className="panel inbox-empty">
          <p className="eyebrow">The agent does the recommending</p>
          <h2>Nothing here yet.</h2>
          <p className="muted">
            Open your agent in a terminal and ask it for three things to watch. It connects to the
            same local database through the ReelMind MCP server; the picks appear here without a
            restart.
          </p>
          <pre className="inbox-code">
            <code>node packages/mcp-server/dist/index.js --print-config</code>
          </pre>
          <p className="muted">
            Paste the fragment into Claude Code, OpenCode or Gemini CLI, then ask: “Recommend three
            things from my ReelMind profile.”
          </p>
          <div className="empty-actions">
            <Link to="/library" className="button">
              See your shelf
            </Link>
            <Link to="/" className="button button-primary">
              Search a title
            </Link>
          </div>
        </section>
      ) : null}

      {!loading && recs.length > 0 && visible.length === 0 ? (
        <div className="empty">
          <h1>Nothing {filter === "new" ? "new" : `in ${filter}`}</h1>
          <p className="muted">Switch the filter, or ask the agent for another run.</p>
          <button type="button" className="button" onClick={() => setFilter("all")}>
            Show everything
          </button>
        </div>
      ) : null}

      {visible.length > 0 ? (
        <div className="rec-list">
          {visible.map((rec, index) => {
            const isExpanded = expanded.has(rec.id);
            const isActive = index === active;
            const rationale = rec.rationale ?? rec.reason;

            return (
              <article
                key={rec.id}
                ref={(element) => {
                  cardRefs.current[index] = element;
                }}
                className={`rec-card ${isActive ? "is-active" : ""}`}
                onMouseEnter={() => setActive(index)}
              >
                <div className="rec-poster">
                  <Poster url={rec.title.posterUrl} title={rec.title.title} />
                </div>

                <div className="rec-body">
                  <div className="rec-top">
                    <div>
                      <h2 className="rec-title">
                        <Link to={`/title/${encodeURIComponent(rec.title.id)}`}>{rec.title.title}</Link>
                      </h2>
                      <p className="rec-meta">
                        {rec.title.year ?? "—"} · {KIND_LABEL[rec.title.kind]} ·{" "}
                        {sourceLabel(rec.source)}
                      </p>
                    </div>
                    <div className="rec-badges">
                      {rec.confidence ? (
                        <span className={`confidence confidence-${rec.confidence}`}>
                          {rec.confidence} confidence
                        </span>
                      ) : null}
                      <span className="rec-score" title="Engine score, 0 to 1">
                        {scoreLabel(rec.score)}
                      </span>
                    </div>
                  </div>

                  <p className="rec-reason">
                    {rationale ?? "The engine did not record a reason for this pick."}
                  </p>

                  <div className="signal-row">
                    {rec.signals.slice(0, 3).map((signal) => (
                      <span
                        key={signal.key}
                        className={`signal-chip ${(signal.weight ?? 0) < 0 ? "is-negative" : ""}`}
                        title={signal.detail ?? signal.key}
                      >
                        {signalLabel(signal)}
                      </span>
                    ))}
                    <button
                      type="button"
                      className="chip chip-ghost"
                      onClick={() => toggleWhy(rec.id)}
                      aria-expanded={isExpanded}
                    >
                      {isExpanded ? "Hide evidence" : "Why this?"}
                    </button>
                  </div>

                  {isExpanded ? (
                    <div className="why-panel">
                      {rec.signals.map((signal) => (
                        <div key={signal.key} className="why-signal">
                          <div className="why-signal-head">
                            <strong>{signalLabel(signal)}</strong>
                            <span
                              className={`why-weight ${(signal.weight ?? 0) < 0 ? "is-negative" : ""}`}
                            >
                              {signal.weight != null
                                ? `${signal.weight > 0 ? "+" : ""}${signal.weight.toFixed(2)}`
                                : ""}
                            </span>
                          </div>
                          {signal.detail ? <p>{signal.detail}</p> : null}
                          {signal.evidence?.length ? (
                            <ul className="evidence">
                              {signal.evidence.map((line) => (
                                <li key={line}>{line}</li>
                              ))}
                            </ul>
                          ) : null}
                        </div>
                      ))}
                      {rec.feedbackCount > 0 ? (
                        <p className="hint">
                          Feedback recorded {rec.feedbackCount}{" "}
                          {rec.feedbackCount === 1 ? "time" : "times"} for this pick.
                        </p>
                      ) : null}
                    </div>
                  ) : null}

                  {reasonFor === rec.id ? (
                    <div className="reason-menu">
                      <p className="field-label">What was wrong?</p>
                      <div className="chip-row">
                        {REASONS.map((reason) => (
                          <button
                            key={reason.value}
                            type="button"
                            className="chip"
                            disabled={busy === rec.id}
                            onClick={() => void act(rec, "reject", reason.value, reasonNote)}
                          >
                            {reason.label}
                          </button>
                        ))}
                      </div>
                      <input
                        className="input"
                        value={reasonNote}
                        onChange={(event) => setReasonNote(event.target.value)}
                        placeholder="Optional note for the engine (one sentence)"
                        maxLength={500}
                      />
                      <button
                        type="button"
                        className="button button-quiet button-tiny"
                        onClick={() => setReasonFor(null)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : null}

                  <div className="rec-actions">
                    <button
                      type="button"
                      className="button button-primary button-tiny"
                      onClick={() => void act(rec, "save")}
                      disabled={busy === rec.id}
                    >
                      Add to watchlist
                    </button>
                    <button
                      type="button"
                      className="button button-tiny"
                      onClick={() => void act(rec, "watched")}
                      disabled={busy === rec.id}
                    >
                      Watched
                    </button>
                    <button
                      type="button"
                      className="button button-tiny"
                      onClick={() => setReasonFor(reasonFor === rec.id ? null : rec.id)}
                      disabled={busy === rec.id}
                    >
                      Not for me
                    </button>
                    <button
                      type="button"
                      className="button button-quiet button-tiny"
                      onClick={() => void act(rec, "dismiss")}
                      disabled={busy === rec.id}
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
