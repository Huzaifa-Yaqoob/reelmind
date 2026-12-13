import { useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";

import { searchTitles } from "../api";
import { SkeletonCard } from "../components/SkeletonCard";
import { TitleCard } from "../components/TitleCard";
import type { KindFilter, Title } from "../types";

const FILTERS: { value: KindFilter; label: string }[] = [
  { value: "all", label: "Everything" },
  { value: "movie", label: "Films" },
  { value: "tv", label: "Series" },
  { value: "anime", label: "Anime" },
];

const EXAMPLES = ["Dune", "Breaking Bad", "Frieren"];

type Status = "idle" | "loading" | "done" | "error";

export function SearchScreen() {
  const [params, setParams] = useSearchParams();
  const query = params.get("q") ?? "";
  const kind = (params.get("kind") as KindFilter | null) ?? "all";

  const [input, setInput] = useState(query);
  const [results, setResults] = useState<Title[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setInput(query);
  }, [query]);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setWarnings([]);
      setError(null);
      setStatus("idle");
      return;
    }

    let cancelled = false;
    setStatus("loading");
    setError(null);

    searchTitles(trimmed, kind)
      .then((response) => {
        if (cancelled) return;
        setResults(response.hits);
        setWarnings(response.warnings);
        setStatus("done");
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(String(reason));
        setStatus("error");
      });

    return () => {
      cancelled = true;
    };
  }, [query, kind]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = input.trim();
    if (trimmed.length < 2) return;

    const next = new URLSearchParams();
    next.set("q", trimmed);
    if (kind !== "all") next.set("kind", kind);
    setParams(next);
  }

  function chooseKind(next: KindFilter) {
    const updated = new URLSearchParams(params);
    if (next === "all") {
      updated.delete("kind");
    } else {
      updated.set("kind", next);
    }
    setParams(updated);
  }

  function runExample(example: string) {
    setInput(example);
    const next = new URLSearchParams();
    next.set("q", example);
    setParams(next);
  }

  const hasQuery = query.trim().length >= 2;

  return (
    <div className="search-screen">
      <section className="hero">
        <p className="eyebrow">Local-first · no account · no telemetry</p>
        <h1 className="hero-title">
          Your films, series and anime
          <br />
          in <em>one</em> place.
        </h1>
        <p className="hero-sub">
          Search TMDB and AniList at the same time. Everything ReelMind finds is normalized into a
          single title record and stored on this machine.
        </p>

        <form className="search-form" onSubmit={submit} role="search">
          <span className="search-icon" aria-hidden="true" />
          <input
            className="search-input"
            type="search"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="Search a film, a series or an anime…"
            aria-label="Search titles"
            autoFocus
          />
          <button className="button button-primary" type="submit" disabled={input.trim().length < 2}>
            Search
          </button>
        </form>

        <div className="filters" role="group" aria-label="Filter by kind">
          {FILTERS.map((filter) => (
            <button
              key={filter.value}
              type="button"
              className={`chip ${kind === filter.value ? "chip-active" : ""}`}
              onClick={() => chooseKind(filter.value)}
              aria-pressed={kind === filter.value}
            >
              {filter.label}
            </button>
          ))}
        </div>
      </section>

      {warnings.length > 0 ? (
        <div className="banner banner-warn" role="status">
          <strong>Partial results.</strong>
          <ul>
            {warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {error ? (
        <div className="banner banner-error" role="alert">
          <strong>That search did not finish.</strong>
          <p>{error}</p>
        </div>
      ) : null}

      {status === "loading" ? (
        <section className="results" aria-busy="true">
          <div className="results-head">
            <h2>Searching…</h2>
          </div>
          <div className="grid">
            {Array.from({ length: 8 }).map((_, index) => (
              <SkeletonCard key={index} />
            ))}
          </div>
        </section>
      ) : null}

      {status === "done" && results.length > 0 ? (
        <section className="results">
          <div className="results-head">
            <h2>
              {results.length} {results.length === 1 ? "result" : "results"}
            </h2>
            <p className="muted">
              for <strong>{query}</strong>
            </p>
          </div>
          <div className="grid">
            {results.map((title) => (
              <TitleCard key={title.id} title={title} />
            ))}
          </div>
        </section>
      ) : null}

      {status === "done" && results.length === 0 && !error ? (
        <div className="empty">
          <h1>Nothing matched “{query}”</h1>
          <p className="muted">
            Try the original title, a shorter phrase, or widen the filter to Everything.
          </p>
        </div>
      ) : null}

      {!hasQuery ? (
        <section className="empty">
          <h1>Start with something you already love</h1>
          <p className="muted">These three prove the spine end to end: a film, a series, an anime.</p>
          <div className="examples">
            {EXAMPLES.map((example) => (
              <button
                key={example}
                type="button"
                className="chip chip-ghost"
                onClick={() => runExample(example)}
              >
                {example}
              </button>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}
