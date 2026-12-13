import type { Db } from "./db.js";
import { ToolError } from "./errors.js";

export type TitleKind = "movie" | "tv" | "anime";
export type LibraryStatus = "wishlist" | "watching" | "watched" | "dropped";

export interface ExternalIds {
  tmdb?: string;
  imdb?: string;
  anilist?: string;
  mal?: string;
}

/** Mirrors the Rust `Title` struct exactly. */
export interface Title {
  id: string;
  kind: TitleKind;
  title: string;
  originalTitle?: string;
  year?: number;
  synopsis?: string;
  genres: string[];
  studios?: string[];
  keywords?: string[];
  people?: string[];
  runtimeMinutes?: number;
  episodeCount?: number;
  seasonCount?: number;
  posterUrl?: string;
  backdropUrl?: string;
  popularity: number;
  source: string;
  externalIds: ExternalIds;
}

export interface LibraryEntry {
  titleId: string;
  status: LibraryStatus;
  rating: number | null;
  recommend: boolean;
  rewatchCount: number;
  lastWatchedAt: string | null;
  note: string | null;
  likedAspects: string[];
  dislikedAspects: string[];
  vibeTags: string[];
  createdAt: number;
  updatedAt: number;
}

export interface LibraryRow extends LibraryEntry {
  title: string;
  kind: TitleKind;
  year: number | null;
  posterUrl: string | null;
  genres: string[];
}

export const KIND_LABEL: Record<TitleKind, string> = {
  movie: "Film",
  tv: "Series",
  anime: "Anime",
};

export function parseKind(value: string): TitleKind {
  switch (value) {
    case "movie":
    case "tv":
    case "anime":
      return value;
    default:
      throw new ToolError("VALIDATION", `'${value}' is not a ReelMind title kind.`);
  }
}

export function splitTitleId(id: string): { provider: string; kind: TitleKind; externalId: string } {
  const first = id.indexOf(":");
  const second = id.indexOf(":", first + 1);
  if (first <= 0 || second <= first + 1 || second === id.length - 1) {
    throw new ToolError(
      "VALIDATION",
      `'${id}' is not a ReelMind title id.`,
      "Use a title id returned by search_metadata or list_library.",
    );
  }
  return {
    provider: id.slice(0, first),
    kind: parseKind(id.slice(first + 1, second)),
    externalId: id.slice(second + 1),
  };
}

export function parseJsonArray(value: unknown): string[] {
  if (typeof value !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function idsFor(db: Db, titleId: string): ExternalIds {
  const rows = db.raw
    .prepare("SELECT provider, external_id FROM title_ids WHERE title_id = ?")
    .all(titleId) as Array<Record<string, unknown>>;

  const ids: ExternalIds = {};
  for (const row of rows) {
    const provider = String(row.provider);
    const value = String(row.external_id);
    if (provider === "tmdb") ids.tmdb = value;
    if (provider === "imdb") ids.imdb = value;
    if (provider === "anilist") ids.anilist = value;
    if (provider === "mal") ids.mal = value;
  }
  return ids;
}

export function rowToTitle(row: Record<string, unknown>, externalIds: ExternalIds): Title {
  const title: Title = {
    id: String(row.id),
    kind: parseKind(String(row.kind)),
    title: String(row.title),
    genres: parseJsonArray(row.genres),
    popularity: Number(row.popularity ?? 0),
    source: String(row.source),
    externalIds,
  };

  if (row.studios != null) title.studios = parseJsonArray(row.studios);
  if (row.keywords != null) title.keywords = parseJsonArray(row.keywords);
  if (row.people != null) title.people = parseJsonArray(row.people);
  if (row.original_title != null) title.originalTitle = String(row.original_title);
  if (row.year != null) title.year = Number(row.year);
  if (row.synopsis != null) title.synopsis = String(row.synopsis);
  if (row.runtime_minutes != null) title.runtimeMinutes = Number(row.runtime_minutes);
  if (row.episode_count != null) title.episodeCount = Number(row.episode_count);
  if (row.season_count != null) title.seasonCount = Number(row.season_count);
  if (row.poster_url != null) title.posterUrl = String(row.poster_url);
  if (row.backdrop_url != null) title.backdropUrl = String(row.backdrop_url);

  return title;
}

function chunks<T>(values: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    out.push(values.slice(index, index + size));
  }
  return out;
}

/** Bulk loader for the engine: two queries per 500 ids instead of two per title. */
export function loadTitlesBulk(db: Db, titleIds: string[]): Map<string, Title> {
  const out = new Map<string, Title>();
  if (titleIds.length === 0) return out;

  for (const group of chunks(titleIds, 500)) {
    const placeholders = group.map(() => "?").join(", ");

    const rows = db.raw
      .prepare(
        `SELECT id, kind, title, original_title, year, synopsis, genres, studios, keywords, people,
                runtime_minutes, episode_count, season_count, poster_url, backdrop_url, popularity, source
         FROM titles WHERE id IN (${placeholders})`,
      )
      .all(...group) as Array<Record<string, unknown>>;

    const idsByTitle = new Map<string, ExternalIds>();
    const idRows = db.raw
      .prepare(
        `SELECT title_id, provider, external_id FROM title_ids WHERE title_id IN (${placeholders})`,
      )
      .all(...group) as Array<Record<string, unknown>>;

    for (const idRow of idRows) {
      const titleId = String(idRow.title_id);
      const ids = idsByTitle.get(titleId) ?? {};
      const provider = String(idRow.provider);
      const value = String(idRow.external_id);
      if (provider === "tmdb") ids.tmdb = value;
      if (provider === "imdb") ids.imdb = value;
      if (provider === "anilist") ids.anilist = value;
      if (provider === "mal") ids.mal = value;
      idsByTitle.set(titleId, ids);
    }

    for (const row of rows) {
      const titleId = String(row.id);
      out.set(titleId, rowToTitle(row, idsByTitle.get(titleId) ?? {}));
    }
  }

  return out;
}

export function loadTitle(db: Db, titleId: string): Title | null {
  const row = db.raw
    .prepare(
      `SELECT id, kind, title, original_title, year, synopsis, genres, studios, keywords, people,
              runtime_minutes, episode_count, season_count, poster_url, backdrop_url, popularity, source
       FROM titles WHERE id = ?`,
    )
    .get(titleId) as Record<string, unknown> | undefined;

  if (!row) return null;
  return rowToTitle(row, idsFor(db, titleId));
}

export function requireTitle(db: Db, titleId: string): Title {
  const title = loadTitle(db, titleId);
  if (!title) {
    throw new ToolError(
      "NOT_FOUND",
      `No stored title has the id '${titleId}'.`,
      "Call search_metadata first, then use the id it returns.",
    );
  }
  return title;
}

export function titleIdExists(db: Db, titleId: string): boolean {
  const row = db.raw.prepare("SELECT 1 AS ok FROM titles WHERE id = ?").get(titleId) as
    | Record<string, unknown>
    | undefined;
  return Boolean(row);
}
