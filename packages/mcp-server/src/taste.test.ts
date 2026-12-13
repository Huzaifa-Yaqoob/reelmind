import { afterEach, describe, expect, it } from "vitest";

import type { Db } from "./db.js";
import { rateTitle, upsertEntry } from "./library.js";
import { buildCandidatePool, getHistoryStats, getTasteProfile } from "./taste.js";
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
  });
  seedTitle(db, {
    id: "tmdb:tv:1396",
    title: "Breaking Bad",
    kind: "tv",
    year: 2008,
    genres: ["Drama", "Crime"],
    popularity: 90,
  });
  seedTitle(db, {
    id: "anilist:anime:154587",
    title: "Frieren",
    kind: "anime",
    year: 2023,
    genres: ["Adventure", "Fantasy"],
    popularity: 80,
  });
  seedTitle(db, {
    id: "tmdb:movie:693134",
    title: "Dune: Part Two",
    kind: "movie",
    year: 2024,
    genres: ["Science Fiction", "Adventure"],
    popularity: 95,
  });
  return db;
}

afterEach(() => {
  if (db) removeTempDb(db);
  db = null;
});

describe("taste profile", () => {
  it("aggregates ratings, aspects, genres and recommend rate", () => {
    const conn = fresh();
    rateTitle(conn, "tmdb:movie:438631", 9, ["story", "music"]);
    upsertEntry(conn, "tmdb:movie:438631", { recommend: true });
    rateTitle(conn, "tmdb:tv:1396", 8, ["characters"]);
    upsertEntry(conn, "tmdb:tv:1396", { recommend: true });
    upsertEntry(conn, "tmdb:movie:693134", { status: "wishlist" });

    const profile = getTasteProfile(conn);
    expect(profile.rated).toBe(2);
    expect(profile.averageRating).toBe(8.5);
    expect(profile.likedAspects[0]).toEqual({ value: "characters", count: 1 });
    expect(profile.likedAspects.map((item) => item.value)).toEqual(
      expect.arrayContaining(["story", "music", "characters"]),
    );
    expect(profile.topGenres[0]).toEqual({ value: "Adventure", count: 2 });
    expect(profile.recommendRate).toBe(0.67);
  });

  it("reports an empty profile without inventing values", () => {
    const conn = fresh();
    const profile = getTasteProfile(conn);
    expect(profile.rated).toBe(0);
    expect(profile.averageRating).toBeNull();
    expect(profile.recommendRate).toBeNull();
    expect(profile.counts.total).toBe(0);
  });
});

describe("history stats", () => {
  it("counts the shelf, completion and rewatches", () => {
    const conn = fresh();
    rateTitle(conn, "tmdb:movie:438631", 9, ["story"]);
    upsertEntry(conn, "tmdb:tv:1396", { status: "dropped" });
    upsertEntry(conn, "anilist:anime:154587", { status: "watching" });
    upsertEntry(conn, "tmdb:movie:693134", { status: "wishlist" });

    const stats = getHistoryStats(conn);
    expect(stats.totalEntries).toBe(4);
    expect(stats.watched).toBe(1);
    expect(stats.dropped).toBe(1);
    expect(stats.watching).toBe(1);
    expect(stats.wishlist).toBe(1);
    expect(stats.completionRate).toBe(0.5);
    expect(stats.averageRating).toBe(9);
  });
});

describe("candidate pool", () => {
  it("keeps unseen and wishlist titles but drops watched and dropped", () => {
    const conn = fresh();
    rateTitle(conn, "tmdb:movie:438631", 9, ["story"]);
    upsertEntry(conn, "tmdb:tv:1396", { status: "dropped" });
    upsertEntry(conn, "anilist:anime:154587", { status: "wishlist" });

    const pool = buildCandidatePool(conn);
    expect(pool.map((item) => item.title.title).sort()).toEqual(["Dune: Part Two", "Frieren"]);
    expect(pool.find((item) => item.title.title === "Frieren")?.libraryStatus).toBe("wishlist");
    expect(pool.find((item) => item.title.title === "Dune: Part Two")?.inLibrary).toBe(false);
  });

  it("applies kind, genre and year filters before the limit", () => {
    const conn = fresh();
    expect(buildCandidatePool(conn, { kinds: ["movie"] })).toHaveLength(2);
    expect(buildCandidatePool(conn, { genres: ["fantasy"] })).toHaveLength(1);
    expect(buildCandidatePool(conn, { yearFrom: 2020 })).toHaveLength(3);
    expect(buildCandidatePool(conn, { limit: 1 })).toHaveLength(1);
  });

  it("can include the whole library when asked", () => {
    const conn = fresh();
    rateTitle(conn, "tmdb:movie:438631", 9, ["story"]);
    expect(buildCandidatePool(conn, { includeLibrary: true })).toHaveLength(4);
  });
});
