import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { actOnRecommendation, getQueue } from "../api";
import { Poster } from "../components/Poster";
import { KIND_LABEL } from "../labels";
import { useLiveData } from "../live";
import type { Queue, QueueItem, RecommendationAction } from "../types";

const SOURCE_LABEL: Record<string, string> = {
  affinity: "Shelf pattern",
  tmdb_recommendations: "TMDB",
  tmdb_similar: "TMDB similar",
  anilist_recommendations: "AniList",
  library: "Watchlist",
};

function sourceLabel(source?: string): string {
  return source ? (SOURCE_LABEL[source] ?? source) : "Shelf";
}

function QueueRow({ item, index }: { item: QueueItem; index: number }) {
  return (
    <Link to={`/title/${encodeURIComponent(item.title.id)}`} className="queue-row">
      <span className="queue-rank">{String(index + 1).padStart(2, "0")}</span>
      <span className="queue-poster">
        <Poster url={item.title.posterUrl} title={item.title.title} />
      </span>
      <span className="queue-main">
        <strong>{item.title.title}</strong>
        <small>
          {item.title.year ?? "—"} · {KIND_LABEL[item.title.kind]} · {sourceLabel(item.source)}
        </small>
      </span>
      <span className="queue-side">
        {item.confidence ? (
          <span className={`confidence confidence-${item.confidence}`}>{item.confidence}</span>
        ) : null}
        <span className="queue-score">{item.score == null ? "—" : item.score.toFixed(2)}</span>
      </span>
    </Link>
  );
}

export function QueueScreen() {
  const { version } = useLiveData();
  const [queue, setQueue] = useState<Queue | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    getQueue(50)
      .then((value) => {
        setQueue(value);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        setError(String(reason));
        setLoading(false);
      });
  }, []);

  useEffect(load, [load, version]);

  async function act(item: QueueItem, action: RecommendationAction) {
    if (!item.recommendationId) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await actOnRecommendation(item.recommendationId, action);
      setMessage(
        action === "save"
          ? `${item.title.title} is on your watchlist.`
          : `${item.title.title} marked watched.`,
      );
      load();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }

  const next = queue?.nextUp;

  return (
    <div className="queue-screen">
      <header className="library-head">
        <div>
          <p className="eyebrow">Watchlist · ordered by fit</p>
          <h1 className="library-title">Your queue, highest fit first.</h1>
          <p className="library-sub">
            Recommendations the agent wrote plus everything already on your watchlist. The engine
            score orders the agent picks; the rest is yours.
          </p>
        </div>
        <div className="library-head-actions">
          <Link to="/inbox" className="button">
            Open inbox
          </Link>
          <button type="button" className="button" onClick={load} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </header>

      {error ? (
        <div className="banner banner-error" role="alert">
          <strong>The queue could not be read.</strong>
          <p>{error}</p>
        </div>
      ) : null}

      {message ? (
        <div className="banner banner-ok" role="status">
          {message}
        </div>
      ) : null}

      {loading && !queue ? (
        <div className="panel" aria-busy="true">
          <div className="skeleton skeleton-line wide" />
          <div className="skeleton skeleton-line" />
        </div>
      ) : null}

      {!loading && queue && queue.items.length === 0 ? (
        <section className="panel inbox-empty">
          <p className="eyebrow">The queue is empty</p>
          <h2>Ask the agent for a run.</h2>
          <p className="muted">
            A recommendation run writes picks into the shared database and they appear here. You can
            also add titles to your watchlist from search or the library.
          </p>
          <div className="empty-actions">
            <Link to="/inbox" className="button button-primary">
              Open the inbox
            </Link>
            <Link to="/" className="button">
              Search a title
            </Link>
          </div>
        </section>
      ) : null}

      {next && queue ? (
        <section className="next-up">
          <div className="next-up-poster">
            <Poster url={next.title.posterUrl} title={next.title.title} />
          </div>
          <div className="next-up-body">
            <p className="eyebrow">Next up</p>
            <h2>
              <Link to={`/title/${encodeURIComponent(next.title.id)}`}>{next.title.title}</Link>
            </h2>
            <p className="muted">
              {next.title.year ?? "—"} · {KIND_LABEL[next.title.kind]} · {sourceLabel(next.source)}
              {next.score != null ? ` · fit ${next.score.toFixed(2)}` : ""}
            </p>
            <p className="next-up-reason">
              {next.reason ?? "On your watchlist, waiting for the right evening."}
            </p>
            <div className="actions">
              {next.recommendationId ? (
                <>
                  <button
                    type="button"
                    className="button button-primary"
                    onClick={() => void act(next, "save")}
                    disabled={busy || next.status === "saved"}
                  >
                    {next.status === "saved" ? "On the watchlist" : "Keep on watchlist"}
                  </button>
                  <button
                    type="button"
                    className="button"
                    onClick={() => void act(next, "watched")}
                    disabled={busy}
                  >
                    Watched
                  </button>
                </>
              ) : null}
              <Link to={`/title/${encodeURIComponent(next.title.id)}`} className="button">
                Open title
              </Link>
            </div>
          </div>
        </section>
      ) : null}

      {queue && queue.items.length > 1 ? (
        <section className="queue-list">
          <div className="results-head">
            <h2>{queue.items.length} in the queue</h2>
            <p className="muted">Recommendations first, then your own watchlist.</p>
          </div>
          {queue.items.map((item, index) => (
            <QueueRow key={item.recommendationId ?? item.title.id} item={item} index={index} />
          ))}
        </section>
      ) : null}
    </div>
  );
}
