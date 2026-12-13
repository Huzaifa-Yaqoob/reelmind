import { afterEach, describe, expect, it } from "vitest";

import { ToolError } from "./errors.js";
import {
  addNote,
  listLibrary,
  rateTitle,
  readEntry,
  recordHistory,
  setStatus,
  setTasteAspects,
  upsertEntry,
} from "./library.js";
import type { Db } from "./db.js";
import { createTempDb, removeTempDb, seedTitle } from "./test-helpers.js";

let db: Db | null = null;

function fresh(): Db {
  db = createTempDb();
  seedTitle(db, {
    id: "tmdb:movie:438631",
    title: "Dune",
    kind: "movie",
    year: 2021,
    genres: ["Science Fiction", "Adventure"],
    popularity: 100,
    tmdb: "438631",
    imdb: "tt1160419",
  });
  seedTitle(db, {
    id: "tmdb:tv:1396",
    title: "Breaking Bad",
    kind: "tv",
    year: 2008,
    genres: ["Drama", "Crime"],
    popularity: 90,
    tmdb: "1396",
  });
  return db;
}

afterEach(() => {
  if (db) removeTempDb(db);
  db = null;
});

describe("library writes", () => {
  it("adds a title as a wishlist entry and is idempotent", () => {
    const conn = fresh();
    const first = upsertEntry(conn, "tmdb:movie:438631", { status: "wishlist" });
    const second = upsertEntry(conn, "tmdb:movie:438631", { status: "wishlist" });

    expect(first.status).toBe("wishlist");
    expect(second.createdAt).toBe(first.createdAt);
    expect(listLibrary(conn).total).toBe(1);
  });

  it("refuses a rating with no structured reason", () => {
    const conn = fresh();
    upsertEntry(conn, "tmdb:movie:438631", { status: "watched" });

    expect(() => rateTitle(conn, "tmdb:movie:438631", 8.5)).toThrowError(ToolError);

    try {
      rateTitle(conn, "tmdb:movie:438631", 8.5);
    } catch (error) {
      const toolError = error as ToolError;
      expect(toolError.code).toBe("VALIDATION");
      expect(toolError.message).toContain("structured reason");
      expect(toolError.hint).toContain("story");
    }
  });

  it("keeps the rating and reason, and promotes a wishlist title to watched", () => {
    const conn = fresh();
    upsertEntry(conn, "tmdb:movie:438631", { status: "wishlist" });

    const saved = rateTitle(conn, "tmdb:movie:438631", 8.5, ["music", "world-building"]);
    expect(saved.status).toBe("watched");
    expect(saved.rating).toBe(8.5);
    expect(saved.likedAspects).toEqual(["music", "world-building"]);
  });

  it("rejects a rating that is not a half step", () => {
    const conn = fresh();
    expect(() => rateTitle(conn, "tmdb:movie:438631", 8.3, ["story"])).toThrow(/half steps/);
  });

  it("refuses to move a rated title back to the wishlist", () => {
    const conn = fresh();
    rateTitle(conn, "tmdb:movie:438631", 8, ["story"]);

    try {
      setStatus(conn, "tmdb:movie:438631", "wishlist");
      throw new Error("should have failed");
    } catch (error) {
      expect((error as ToolError).code).toBe("CONFLICT");
    }
  });

  it("can clear a rating and then move to the wishlist", () => {
    const conn = fresh();
    rateTitle(conn, "tmdb:movie:438631", 8, ["story"]);
    rateTitle(conn, "tmdb:movie:438631", null);

    const entry = setStatus(conn, "tmdb:movie:438631", "wishlist");
    expect(entry.status).toBe("wishlist");
    expect(entry.rating).toBeNull();
  });

  it("records a rewatch and today's date", () => {
    const conn = fresh();
    upsertEntry(conn, "tmdb:movie:438631", { status: "watched" });

    const entry = recordHistory(conn, "tmdb:movie:438631", undefined, true);
    expect(entry.status).toBe("watched");
    expect(entry.rewatchCount).toBe(1);
    expect(entry.lastWatchedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("keeps notes and vibe tags in one write", () => {
    const conn = fresh();
    rateTitle(conn, "tmdb:movie:438631", 7.5, ["tone"]);
    addNote(conn, "tmdb:movie:438631", "  Quiet and huge.  ");
    const entry = setTasteAspects(conn, "tmdb:movie:438631", {
      vibeTags: ["Cozy", "cozy", "Slow Burn"],
    });

    expect(entry.note).toBe("Quiet and huge.");
    expect(entry.vibeTags).toEqual(["cozy", "slow burn"]);
    expect(readEntry(conn, "tmdb:movie:438631")?.rating).toBe(7.5);
  });
});

describe("library reads", () => {
  it("filters by kind, status, rating, genre and year", () => {
    const conn = fresh();
    rateTitle(conn, "tmdb:movie:438631", 9, ["story"]);
    upsertEntry(conn, "tmdb:tv:1396", { status: "watching" });

    expect(listLibrary(conn).total).toBe(2);
    expect(listLibrary(conn, { kind: "movie" }).rows.map((row) => row.title)).toEqual(["Dune"]);
    expect(listLibrary(conn, { status: "watching" }).rows).toHaveLength(1);
    expect(listLibrary(conn, { minRating: 8.5 }).rows).toHaveLength(1);
    expect(listLibrary(conn, { rated: false }).rows).toHaveLength(1);
    expect(listLibrary(conn, { genre: "crime" }).rows).toHaveLength(1);
    expect(listLibrary(conn, { yearFrom: 2020 }).rows).toHaveLength(1);
    expect(listLibrary(conn, { query: "breaking" }).rows).toHaveLength(1);
  });

  it("returns status counts for the whole shelf", () => {
    const conn = fresh();
    rateTitle(conn, "tmdb:movie:438631", 9, ["story"]);
    upsertEntry(conn, "tmdb:tv:1396", { status: "watching" });

    const page = listLibrary(conn, { status: "watching" });
    expect(page.counts.total).toBe(2);
    expect(page.counts.watched).toBe(1);
    expect(page.counts.watching).toBe(1);
    expect(page.counts.rated).toBe(1);
  });
});
