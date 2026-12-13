import type { Db } from "./db.js";
import { now, withWrite } from "./db.js";
import { ToolError } from "./errors.js";
import {
  parseJsonArray,
  requireTitle,
  type LibraryEntry,
  type LibraryRow,
  type LibraryStatus,
  type TitleKind,
} from "./model.js";

/** The closed vocabulary. It is the same list the app stores and the skill will speak. */
export const ASPECTS = [
  "story",
  "characters",
  "pacing",
  "animation",
  "music",
  "tone",
  "twist",
  "world-building",
] as const;

export type Aspect = (typeof ASPECTS)[number];

export const STATUSES: LibraryStatus[] = ["wishlist", "watching", "watched", "dropped"];

export const MAX_NOTE_LENGTH = 4000;
export const MAX_VIBE_TAGS = 8;

export interface EntryPatch {
  status?: LibraryStatus;
  rating?: number | null;
  recommend?: boolean;
  rewatchCount?: number;
  lastWatchedAt?: string | null;
  note?: string | null;
  likedAspects?: string[];
  dislikedAspects?: string[];
  vibeTags?: string[];
}

export interface LibraryFilter {
  kind?: TitleKind;
  status?: LibraryStatus;
  minRating?: number;
  maxRating?: number;
  rated?: boolean;
  genre?: string;
  yearFrom?: number;
  yearTo?: number;
  query?: string;
  sort?: "recent" | "title" | "rating" | "year" | "lastWatched";
  limit?: number;
}

export interface LibraryPage {
  rows: LibraryRow[];
  total: number;
  counts: Record<LibraryStatus, number> & { total: number; rated: number };
}

function defaultEntry(titleId: string): LibraryEntry {
  return {
    titleId,
    status: "wishlist",
    rating: null,
    recommend: false,
    rewatchCount: 0,
    lastWatchedAt: null,
    note: null,
    likedAspects: [],
    dislikedAspects: [],
    vibeTags: [],
    createdAt: now(),
    updatedAt: now(),
  };
}

export function readEntry(db: Db, titleId: string): LibraryEntry | null {
  const row = db.raw
    .prepare(
      `SELECT title_id, status, rating_x2, recommend, rewatch_count, last_watched_at, note,
              liked_aspects, disliked_aspects, vibe_tags, created_at, updated_at
       FROM library_entries WHERE title_id = ?`,
    )
    .get(titleId) as Record<string, unknown> | undefined;

  if (!row) return null;

  return {
    titleId: String(row.title_id),
    status: String(row.status) as LibraryStatus,
    rating: row.rating_x2 == null ? null : Number(row.rating_x2) / 2,
    recommend: Number(row.recommend) !== 0,
    rewatchCount: Number(row.rewatch_count),
    lastWatchedAt: row.last_watched_at == null ? null : String(row.last_watched_at),
    note: row.note == null ? null : String(row.note),
    likedAspects: parseJsonArray(row.liked_aspects),
    dislikedAspects: parseJsonArray(row.disliked_aspects),
    vibeTags: parseJsonArray(row.vibe_tags),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export function cleanRating(value: number): number {
  if (!Number.isFinite(value) || value < 1 || value > 10) {
    throw new ToolError("VALIDATION", "A rating has to be between 1 and 10.");
  }
  const doubled = value * 2;
  if (Math.abs(doubled - Math.round(doubled)) > 0.001) {
    throw new ToolError(
      "VALIDATION",
      "Ratings move in half steps: 7.5 is allowed, 7.3 is not.",
      "Send a rating like 7, 7.5 or 8.",
    );
  }
  return Math.round(doubled) / 2;
}

export function cleanAspects(values: string[], side: "liked" | "disliked"): Aspect[] {
  const out: Aspect[] = [];
  for (const raw of values) {
    const word = raw.trim().toLowerCase();
    if (!word) continue;
    if (!(ASPECTS as readonly string[]).includes(word)) {
      throw new ToolError(
        "VALIDATION",
        `'${word}' is not one of ReelMind's taste aspects.`,
        `The closed list is: ${ASPECTS.join(", ")}.`,
      );
    }
    if (!out.includes(word as Aspect)) out.push(word as Aspect);
  }
  return out;
}

export function cleanTags(values: string[]): string[] {
  const out: string[] = [];
  for (const raw of values) {
    const tag = raw.trim().toLowerCase();
    if (!tag) continue;
    if (tag.length > 32) {
      throw new ToolError("VALIDATION", "A vibe tag can be at most 32 characters.");
    }
    if (!out.includes(tag)) out.push(tag);
  }
  if (out.length > MAX_VIBE_TAGS) {
    throw new ToolError("VALIDATION", `Keep at most ${MAX_VIBE_TAGS} vibe tags per title.`);
  }
  return out;
}

export function cleanDate(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed) || Number.isNaN(Date.parse(`${trimmed}T00:00:00Z`))) {
    throw new ToolError(
      "VALIDATION",
      `'${trimmed}' is not a date ReelMind can read.`,
      "Use YYYY-MM-DD, for example 2026-12-13.",
    );
  }
  return trimmed;
}

export function cleanNote(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > MAX_NOTE_LENGTH) {
    throw new ToolError("VALIDATION", `A note can be at most ${MAX_NOTE_LENGTH} characters.`);
  }
  return trimmed;
}

function validate(entry: LibraryEntry): LibraryEntry {
  const liked = cleanAspects(entry.likedAspects, "liked");
  const disliked = cleanAspects(entry.dislikedAspects, "disliked");

  for (const word of liked) {
    if (disliked.includes(word)) {
      throw new ToolError(
        "VALIDATION",
        `'${word}' cannot be both a liked and a disliked aspect.`,
        "Pick one side for each word.",
      );
    }
  }

  if (entry.rating != null && liked.length === 0 && disliked.length === 0) {
    throw new ToolError(
      "VALIDATION",
      "A rating needs at least one structured reason.",
      `Pick at least one liked or disliked aspect from: ${ASPECTS.join(", ")}.`,
    );
  }

  if (entry.rating != null && entry.status === "wishlist") {
    throw new ToolError(
      "CONFLICT",
      "A wishlist title cannot keep a rating.",
      "Set the status to watching, watched or dropped first.",
    );
  }

  if (!Number.isInteger(entry.rewatchCount) || entry.rewatchCount < 0 || entry.rewatchCount > 1000) {
    throw new ToolError("VALIDATION", "Rewatch count has to be an integer between 0 and 1000.");
  }

  return {
    ...entry,
    rating: entry.rating == null ? null : cleanRating(entry.rating),
    likedAspects: liked,
    dislikedAspects: disliked,
    vibeTags: cleanTags(entry.vibeTags),
    lastWatchedAt: cleanDate(entry.lastWatchedAt),
    note: cleanNote(entry.note),
  };
}

function writeEntry(db: Db, entry: LibraryEntry): LibraryEntry {
  const stamp = now();
  db.raw
    .prepare(
      `INSERT INTO library_entries (
         title_id, status, rating_x2, recommend, rewatch_count, last_watched_at, note,
         liked_aspects, disliked_aspects, vibe_tags, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (title_id) DO UPDATE SET
         status = excluded.status,
         rating_x2 = excluded.rating_x2,
         recommend = excluded.recommend,
         rewatch_count = excluded.rewatch_count,
         last_watched_at = excluded.last_watched_at,
         note = excluded.note,
         liked_aspects = excluded.liked_aspects,
         disliked_aspects = excluded.disliked_aspects,
         vibe_tags = excluded.vibe_tags,
         updated_at = excluded.updated_at`,
    )
    .run(
      entry.titleId,
      entry.status,
      entry.rating == null ? null : Math.round(entry.rating * 2),
      entry.recommend ? 1 : 0,
      entry.rewatchCount,
      entry.lastWatchedAt,
      entry.note,
      JSON.stringify(entry.likedAspects),
      JSON.stringify(entry.dislikedAspects),
      JSON.stringify(entry.vibeTags),
      entry.createdAt,
      stamp,
    );

  const saved = readEntry(db, entry.titleId);
  if (!saved) {
    throw new ToolError("INTERNAL", "The library entry could not be read back after saving.");
  }
  return saved;
}

/** Create or update one entry. A missing entry starts as a wishlist record. */
export function upsertEntry(db: Db, titleId: string, patch: EntryPatch): LibraryEntry {
  requireTitle(db, titleId);

  return withWrite(db, () => {
    const existing = readEntry(db, titleId);
    const base = existing ?? defaultEntry(titleId);

    const next: LibraryEntry = {
      ...base,
      ...patch,
      titleId,
      likedAspects: patch.likedAspects ?? base.likedAspects,
      dislikedAspects: patch.dislikedAspects ?? base.dislikedAspects,
      vibeTags: patch.vibeTags ?? base.vibeTags,
      updatedAt: now(),
    };

    return writeEntry(db, validate(next));
  });
}

export function setStatus(db: Db, titleId: string, status: LibraryStatus): LibraryEntry {
  const existing = readEntry(db, titleId);
  if (status === "wishlist" && existing?.rating != null) {
    throw new ToolError(
      "CONFLICT",
      "This title has a rating, and a wishlist title cannot keep one.",
      "Clear the rating with rate_title before moving it back to the wishlist.",
    );
  }
  return upsertEntry(db, titleId, { status });
}

export function rateTitle(
  db: Db,
  titleId: string,
  rating: number | null,
  likedAspects?: string[],
  dislikedAspects?: string[],
): LibraryEntry {
  const existing = readEntry(db, titleId);
  // Rating something implies you have seen it. The app enforces the same rule by
  // requiring the person to move it out of the wishlist first.
  const status = existing?.status === "wishlist" || !existing ? "watched" : existing.status;

  return upsertEntry(db, titleId, {
    status,
    rating: rating == null ? null : cleanRating(rating),
    ...(likedAspects ? { likedAspects } : {}),
    ...(dislikedAspects ? { dislikedAspects } : {}),
  });
}

export function setTasteAspects(
  db: Db,
  titleId: string,
  patch: { likedAspects?: string[]; dislikedAspects?: string[]; vibeTags?: string[] },
): LibraryEntry {
  return upsertEntry(db, titleId, patch);
}

export function setRecommend(db: Db, titleId: string, recommend: boolean): LibraryEntry {
  return upsertEntry(db, titleId, { recommend });
}

export function addNote(db: Db, titleId: string, note: string | null): LibraryEntry {
  return upsertEntry(db, titleId, { note });
}

export function recordHistory(
  db: Db,
  titleId: string,
  watchedAt?: string,
  rewatch = false,
): LibraryEntry {
  const existing = readEntry(db, titleId);
  const date = watchedAt ? cleanDate(watchedAt) : new Date().toISOString().slice(0, 10);
  const nextRewatch = rewatch ? (existing?.rewatchCount ?? 0) + 1 : (existing?.rewatchCount ?? 0);

  return upsertEntry(db, titleId, {
    status: "watched",
    lastWatchedAt: date,
    rewatchCount: nextRewatch,
  });
}

const SORT_SQL: Record<NonNullable<LibraryFilter["sort"]>, string> = {
  recent: "e.updated_at DESC, t.title COLLATE NOCASE",
  title: "t.title COLLATE NOCASE",
  rating: "e.rating_x2 IS NULL, e.rating_x2 DESC, t.title COLLATE NOCASE",
  year: "t.year IS NULL, t.year DESC, t.title COLLATE NOCASE",
  lastWatched: "e.last_watched_at IS NULL, e.last_watched_at DESC, t.title COLLATE NOCASE",
};

interface SqlValue {
  value: string | number;
}

function pushWhere(clauses: string[], params: SqlValue[], clause: string, value: string | number): void {
  clauses.push(clause);
  params.push({ value });
}

export function listLibrary(db: Db, filter: LibraryFilter = {}): LibraryPage {
  const clauses: string[] = [];
  const params: SqlValue[] = [];

  if (filter.kind) pushWhere(clauses, params, "t.kind = ?", filter.kind);
  if (filter.status) pushWhere(clauses, params, "e.status = ?", filter.status);
  if (filter.minRating != null) pushWhere(clauses, params, "e.rating_x2 >= ?", Math.round(filter.minRating * 2));
  if (filter.maxRating != null) pushWhere(clauses, params, "e.rating_x2 <= ?", Math.round(filter.maxRating * 2));
  if (filter.rated === true) clauses.push("e.rating_x2 IS NOT NULL");
  if (filter.rated === false) clauses.push("e.rating_x2 IS NULL");
  if (filter.genre?.trim()) {
    pushWhere(
      clauses,
      params,
      "EXISTS (SELECT 1 FROM json_each(t.genres) WHERE value = ? COLLATE NOCASE)",
      filter.genre.trim(),
    );
  }
  if (filter.yearFrom != null) pushWhere(clauses, params, "t.year >= ?", filter.yearFrom);
  if (filter.yearTo != null) pushWhere(clauses, params, "t.year <= ?", filter.yearTo);
  if (filter.query?.trim()) {
    const pattern = `%${filter.query.trim()}%`;
    clauses.push("(t.title LIKE ? COLLATE NOCASE OR t.original_title LIKE ? COLLATE NOCASE)");
    params.push({ value: pattern }, { value: pattern });
  }

  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const order = SORT_SQL[filter.sort ?? "recent"];
  const limit = Math.min(Math.max(filter.limit ?? 200, 1), 5000);

  const totalRow = db.raw
    .prepare(
      `SELECT COUNT(*) AS n FROM library_entries e JOIN titles t ON t.id = e.title_id ${where}`,
    )
    .get(...params.map((param) => param.value)) as Record<string, unknown> | undefined;

  const rows = db.raw
    .prepare(
      `SELECT t.id, t.title, t.kind, t.year, t.poster_url, t.genres,
              e.status, e.rating_x2, e.recommend, e.rewatch_count, e.last_watched_at,
              e.liked_aspects, e.disliked_aspects, e.vibe_tags, e.note, e.created_at, e.updated_at
       FROM library_entries e JOIN titles t ON t.id = e.title_id
       ${where}
       ORDER BY ${order}
       LIMIT ?`,
    )
    .all(...params.map((param) => param.value), limit) as Array<Record<string, unknown>>;

  return {
    total: Number(totalRow?.n ?? 0),
    rows: rows.map((row) => ({
      titleId: String(row.id),
      title: String(row.title),
      kind: String(row.kind) as TitleKind,
      year: row.year == null ? null : Number(row.year),
      posterUrl: row.poster_url == null ? null : String(row.poster_url),
      genres: parseJsonArray(row.genres),
      status: String(row.status) as LibraryStatus,
      rating: row.rating_x2 == null ? null : Number(row.rating_x2) / 2,
      recommend: Number(row.recommend) !== 0,
      rewatchCount: Number(row.rewatch_count),
      lastWatchedAt: row.last_watched_at == null ? null : String(row.last_watched_at),
      note: row.note == null ? null : String(row.note),
      likedAspects: parseJsonArray(row.liked_aspects),
      dislikedAspects: parseJsonArray(row.disliked_aspects),
      vibeTags: parseJsonArray(row.vibe_tags),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    })),
    counts: counts(db),
  };
}

export function counts(db: Db): LibraryPage["counts"] {
  const out = {
    total: 0,
    wishlist: 0,
    watching: 0,
    watched: 0,
    dropped: 0,
    rated: 0,
  };

  const rows = db.raw
    .prepare("SELECT status, COUNT(*) AS n FROM library_entries GROUP BY status")
    .all() as Array<Record<string, unknown>>;

  for (const row of rows) {
    const status = String(row.status) as LibraryStatus;
    const count = Number(row.n);
    out.total += count;
    if (status in out) out[status] = count;
  }

  const rated = db.raw
    .prepare("SELECT COUNT(*) AS n FROM library_entries WHERE rating_x2 IS NOT NULL")
    .get() as Record<string, unknown> | undefined;
  out.rated = Number(rated?.n ?? 0);

  return out as LibraryPage["counts"];
}
