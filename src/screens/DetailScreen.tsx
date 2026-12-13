import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";

import { getRelatedTitles, getTitle, openExternal } from "../api";
import { LibraryEditor } from "../components/LibraryEditor";
import { Poster } from "../components/Poster";
import { TitleCard } from "../components/TitleCard";
import { KIND_LABEL } from "../labels";
import { useLiveData } from "../live";
import type { Title } from "../types";

const SOURCE_LABEL: Record<string, string> = {
  tmdb: "TMDB",
  anilist: "AniList",
};

function externalLinks(title: Title): { label: string; url: string }[] {
  const links: { label: string; url: string }[] = [];
  const ids = title.externalIds;

  if (ids.tmdb) {
    const section = title.kind === "movie" ? "movie" : "tv";
    links.push({ label: "TMDB", url: `https://www.themoviedb.org/${section}/${ids.tmdb}` });
  }
  if (ids.imdb) {
    links.push({ label: "IMDb", url: `https://www.imdb.com/title/${ids.imdb}/` });
  }
  if (ids.anilist) {
    links.push({ label: "AniList", url: `https://anilist.co/anime/${ids.anilist}` });
  }
  if (ids.mal) {
    links.push({ label: "MyAnimeList", url: `https://myanimelist.net/anime/${ids.mal}` });
  }

  return links;
}

function metaSegments(title: Title): string[] {
  const segments: string[] = [];
  if (title.year) segments.push(String(title.year));
  segments.push(KIND_LABEL[title.kind]);

  if (title.kind === "movie") {
    if (title.runtimeMinutes) segments.push(`${title.runtimeMinutes} min`);
  } else {
    if (title.seasonCount) {
      segments.push(`${title.seasonCount} ${title.seasonCount === 1 ? "season" : "seasons"}`);
    }
    if (title.episodeCount) {
      segments.push(`${title.episodeCount} ${title.episodeCount === 1 ? "episode" : "episodes"}`);
    }
    if (title.runtimeMinutes) segments.push(`${title.runtimeMinutes} min per episode`);
  }

  return segments;
}

export function DetailScreen() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [title, setTitle] = useState<Title | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [related, setRelated] = useState<Title[]>([]);
  const { version } = useLiveData();

  const load = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => {
    if (!id) return;

    let cancelled = false;
    setLoading(true);
    setError(null);

    getTitle(id)
      .then((result) => {
        if (cancelled) return;
        setTitle(result);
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
  }, [id, attempt]);

  useEffect(() => {
    if (!title) {
      setRelated([]);
      return;
    }
    let cancelled = false;
    getRelatedTitles(title.id, 6)
      .then((rows) => {
        if (!cancelled) setRelated(rows);
      })
      .catch(() => {
        if (!cancelled) setRelated([]);
      });
    return () => {
      cancelled = true;
    };
  }, [title, version]);

  if (loading) {
    return (
      <div className="detail" aria-busy="true">
        <div className="detail-hero detail-hero-empty" />
        <div className="detail-body">
          <div className="skeleton skeleton-line wide" />
          <div className="skeleton skeleton-line" />
          <div className="skeleton skeleton-line short" />
        </div>
      </div>
    );
  }

  if (error || !title) {
    return (
      <div className="empty">
        <h1>This title could not be opened</h1>
        <p className="muted">{error ?? "ReelMind has no record with that id."}</p>
        <div className="empty-actions">
          <button type="button" className="button button-primary" onClick={load}>
            Try again
          </button>
          <button type="button" className="button" onClick={() => navigate("/")}>
            Back to search
          </button>
        </div>
      </div>
    );
  }

  const links = externalLinks(title);
  const segments = metaSegments(title);

  return (
    <article className="detail">
      <div className={`detail-hero ${title.backdropUrl ? "" : "detail-hero-empty"}`}>
        {title.backdropUrl ? (
          <img className="detail-backdrop" src={title.backdropUrl} alt="" />
        ) : null}
        <div className="detail-hero-fade" />
        <button type="button" className="back" onClick={() => navigate(-1)}>
          <span aria-hidden="true">←</span> Back
        </button>
      </div>

      <div className="detail-body">
        <div className="detail-poster">
          <Poster url={title.posterUrl} title={title.title} />
        </div>

        <div className="detail-info">
          <p className="eyebrow">
            {KIND_LABEL[title.kind]} · {SOURCE_LABEL[title.source] ?? title.source} metadata
          </p>
          <h1 className="detail-title">{title.title}</h1>
          {title.originalTitle && title.originalTitle !== title.title ? (
            <p className="detail-original">{title.originalTitle}</p>
          ) : null}

          <ul className="meta">
            {segments.map((segment) => (
              <li key={segment}>{segment}</li>
            ))}
          </ul>

          {title.genres.length > 0 ? (
            <ul className="genres" aria-label="Genres">
              {title.genres.map((genre) => (
                <li key={genre} className="chip chip-static">
                  {genre}
                </li>
              ))}
            </ul>
          ) : null}

          <p className={`synopsis ${title.synopsis ? "" : "synopsis-empty"}`}>
            {title.synopsis ?? "No synopsis was published for this title."}
          </p>

          {links.length > 0 ? (
            <div className="links">
              <span className="links-label">Open on</span>
              {links.map((link) => (
                <button
                  key={link.label}
                  type="button"
                  className="chip chip-link"
                  onClick={() => void openExternal(link.url)}
                >
                  {link.label}
                </button>
              ))}
            </div>
          ) : null}

          <p className="detail-footnote">
            Stored locally as <code>{title.id}</code>
          </p>
        </div>
      </div>

      {related.length > 0 ? (
        <section className="related">
          <div className="results-head">
            <h2>More like this</h2>
            <p className="muted">Shared genres, keywords, studios or people.</p>
          </div>
          <div className="grid">
            {related.map((item) => (
              <TitleCard key={item.id} title={item} />
            ))}
          </div>
        </section>
      ) : null}

      <div className="detail-library">
        <LibraryEditor titleId={title.id} titleName={title.title} />
      </div>
    </article>
  );
}
