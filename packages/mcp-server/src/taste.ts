import type { Db } from "./db.js";
import { ToolError } from "./errors.js";
import { counts, readEntry } from "./library.js";
import { getPreferences, type PreferenceKey, type PreferenceValue } from "./preferences.js";
import {
  idsFor,
  loadTitle,
  parseJsonArray,
  rowToTitle,
  type LibraryStatus,
  type Title,
  type TitleKind,
} from "./model.js";

export interface Counted {
  value: string;
  count: number;
}

export interface TasteProfile {
  counts: ReturnType<typeof counts>;
  rated: number;
  averageRating: number | null;
  ratingSpread: Counted[];
  likedAspects: Counted[];
  dislikedAspects: Counted[];
  vibeTags: Counted[];
  topGenres: Counted[];
  recommendRate: number | null;
  rewatchTotal: number;
  preferences: Partial<Record<PreferenceKey, PreferenceValue>>;
}

function tally(map: Map<string, number>, value: string): void {
  const key = value.trim();
  if (!key) return;
  map.set(key, (map.get(key) ?? 0) + 1);
}

function counted(map: Map<string, number>, limit = 12): Counted[] {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([value, count]) => ({ value, count }));
}

export function getTasteProfile(db: Db): TasteProfile {
  const entries = db.raw
    .prepare(
      `SELECT e.rating_x2, e.recommend, e.rewatch_count, e.liked_aspects, e.disliked_aspects,
              e.vibe_tags, t.genres
       FROM library_entries e JOIN titles t ON t.id = e.title_id`,
    )
    .all() as Array<Record<string, unknown>>;

  const liked = new Map<string, number>();
  const disliked = new Map<string, number>();
  const vibes = new Map<string, number>();
  const genres = new Map<string, number>();
  const spread = new Map<string, number>();

  let ratingSum = 0;
  let rated = 0;
  let recommends = 0;
  let rewatchTotal = 0;

  for (const row of entries) {
    if (row.rating_x2 != null) {
      const rating = Number(row.rating_x2) / 2;
      rated += 1;
      ratingSum += rating;
      tally(spread, rating.toFixed(1));
    }
    if (Number(row.recommend) !== 0) recommends += 1;
    rewatchTotal += Number(row.rewatch_count ?? 0);

    for (const word of parseJsonArray(row.liked_aspects)) tally(liked, word);
    for (const word of parseJsonArray(row.disliked_aspects)) tally(disliked, word);
    for (const tag of parseJsonArray(row.vibe_tags)) tally(vibes, tag);
    for (const genre of parseJsonArray(row.genres)) tally(genres, genre);
  }

  return {
    counts: counts(db),
    rated,
    averageRating: rated ? Math.round((ratingSum / rated) * 100) / 100 : null,
    ratingSpread: counted(spread, 20).sort((a, b) => Number(a.value) - Number(b.value)),
    likedAspects: counted(liked),
    dislikedAspects: counted(disliked),
    vibeTags: counted(vibes, 15),
    topGenres: counted(genres, 15),
    recommendRate: entries.length ? Math.round((recommends / entries.length) * 100) / 100 : null,
    rewatchTotal,
    preferences: getPreferences(db),
  };
}

export interface HistoryStats {
  totalEntries: number;
  watched: number;
  watching: number;
  wishlist: number;
  dropped: number;
  completionRate: number | null;
  rated: number;
  averageRating: number | null;
  rewatches: number;
  byKind: Counted[];
  watchedByYear: Counted[];
}

export function getHistoryStats(db: Db): HistoryStats {
  const library = counts(db);

  const rows = db.raw
    .prepare(
      `SELECT t.kind, e.last_watched_at, e.rating_x2, e.rewatch_count
       FROM library_entries e JOIN titles t ON t.id = e.title_id`,
    )
    .all() as Array<Record<string, unknown>>;

  const kinds = new Map<string, number>();
  const years = new Map<string, number>();
  let ratingSum = 0;
  let rated = 0;
  let rewatches = 0;

  for (const row of rows) {
    tally(kinds, String(row.kind));
    const watchedAt = row.last_watched_at == null ? "" : String(row.last_watched_at);
    if (watchedAt.length >= 4) tally(years, watchedAt.slice(0, 4));
    if (row.rating_x2 != null) {
      rated += 1;
      ratingSum += Number(row.rating_x2) / 2;
    }
    rewatches += Number(row.rewatch_count ?? 0);
  }

  const finished = library.watched + library.dropped;

  return {
    totalEntries: library.total,
    watched: library.watched,
    watching: library.watching,
    wishlist: library.wishlist,
    dropped: library.dropped,
    completionRate: finished ? Math.round((library.watched / finished) * 100) / 100 : null,
    rated,
    averageRating: rated ? Math.round((ratingSum / rated) * 100) / 100 : null,
    rewatches,
    byKind: counted(kinds),
    watchedByYear: counted(years, 30).sort((a, b) => Number(a.value) - Number(b.value)),
  };
}

export interface CandidateOptions {
  kinds?: TitleKind[];
  genres?: string[];
  yearFrom?: number;
  yearTo?: number;
  includeLibrary?: boolean;
  excludeTitleIds?: string[];
  limit?: number;
}

export interface Candidate {
  title: Title;
  inLibrary: boolean;
  libraryStatus: LibraryStatus | null;
  libraryRating: number | null;
}

/**
 * A raw pool, not a recommendation. Phase 5 scores these; this tool only applies
 * the hard filters (kind, genre, year) and removes what the person has already seen.
 */
export function buildCandidatePool(db: Db, options: CandidateOptions = {}): Candidate[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (options.kinds?.length) {
    clauses.push(`t.kind IN (${options.kinds.map(() => "?").join(", ")})`);
    params.push(...options.kinds);
  }
  if (options.yearFrom != null) {
    clauses.push("t.year >= ?");
    params.push(options.yearFrom);
  }
  if (options.yearTo != null) {
    clauses.push("t.year <= ?");
    params.push(options.yearTo);
  }
  if (options.genres?.length) {
    clauses.push(
      `EXISTS (SELECT 1 FROM json_each(t.genres) g WHERE lower(g.value) IN (${options.genres
        .map(() => "?")
        .join(", ")}))`,
    );
    params.push(...options.genres.map((genre) => genre.toLowerCase()));
  }
  if (!options.includeLibrary) {
    clauses.push("(e.title_id IS NULL OR e.status = 'wishlist')");
  }
  if (options.excludeTitleIds?.length) {
    clauses.push(`t.id NOT IN (${options.excludeTitleIds.map(() => "?").join(", ")})`);
    params.push(...options.excludeTitleIds);
  }

  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);

  const rows = db.raw
    .prepare(
      `SELECT t.id, t.kind, t.title, t.original_title, t.year, t.synopsis, t.genres,
              t.studios, t.keywords, t.people, t.runtime_minutes, t.episode_count, t.season_count,
              t.poster_url, t.backdrop_url, t.popularity, t.source, e.status AS entry_status, e.rating_x2
       FROM titles t
       LEFT JOIN library_entries e ON e.title_id = t.id
       ${where}
       ORDER BY t.popularity DESC, t.year DESC, t.title COLLATE NOCASE
       LIMIT ?`,
    )
    .all(...params, limit) as Array<Record<string, unknown>>;

  return rows.map((row) => {
    const titleId = String(row.id);
    return {
      title: rowToTitle(row, idsFor(db, titleId)),
      inLibrary: row.entry_status != null,
      libraryStatus: row.entry_status == null ? null : (String(row.entry_status) as LibraryStatus),
      libraryRating: row.rating_x2 == null ? null : Number(row.rating_x2) / 2,
    };
  });
}

export function getTitleWithLibrary(db: Db, titleId: string): {
  title: Title;
  library: ReturnType<typeof readEntry>;
} {
  const title = loadTitle(db, titleId);
  if (!title) {
    throw new ToolError(
      "NOT_FOUND",
      `No stored title has the id '${titleId}'.`,
      "Use a title id returned by search_metadata or list_library.",
    );
  }
  return { title, library: readEntry(db, titleId) };
}
