import { afterEach, describe, expect, it } from "vitest";

import type { Db } from "./db.js";
import { generateRecommendations, recomputeWeights, resetWeights, weightTable } from "./engine.js";
import { rateTitle, upsertEntry } from "./library.js";
import { recordFeedback } from "./recommendations.js";
import { createTempDb, removeTempDb } from "./test-helpers.js";

let db: Db | null = null;

function seed(
  conn: Db,
  id: string,
  title: string,
  features: { genres: string[]; keywords?: string[]; studios?: string[]; year?: number; popularity?: number },
): void {
  conn.raw
    .prepare(
      `INSERT INTO titles (id, kind, title, year, genres, studios, keywords, people, popularity, source, updated_at)
       VALUES (?, 'movie', ?, ?, ?, ?, ?, '[]', ?, 'test', 0)`,
    )
    .run(
      id,
      title,
      features.year ?? 2020,
      JSON.stringify(features.genres),
      JSON.stringify(features.studios ?? []),
      JSON.stringify(features.keywords ?? []),
      features.popularity ?? 50,
    );
}

function rating(conn: Db, id: string, value: number, liked = ["story"], disliked: string[] = []): void {
  rateTitle(conn, id, value, liked, disliked);
}

function likedSeed(conn: Db, index: number): string {
  const id = `tmdb:movie:${1000 + index}`;
  seed(conn, id, `Quiet Drama ${index}`, {
    genres: ["Drama"],
    keywords: ["quiet", "patient"],
    studios: ["A24"],
    year: 2021,
  });
  return id;
}

function actionSeed(conn: Db, index: number): string {
  const id = `tmdb:movie:${2000 + index}`;
  seed(conn, id, `Explosive Action ${index}`, {
    genres: ["Action"],
    keywords: ["explosion", "chase"],
    studios: ["Marvel"],
    year: 2008,
    popularity: 90,
  });
  return id;
}

function buildProfile(conn: Db): void {
  // 15 liked quiet dramas, 10 disliked action films, 5 neutral comedies.
  for (let index = 0; index < 15; index += 1) {
    const id = likedSeed(conn, index);
    rating(conn, id, 9, ["tone", "story"]);
  }
  for (let index = 0; index < 10; index += 1) {
    const id = actionSeed(conn, index);
    rating(conn, id, 5, ["animation"], ["pacing"]);
    if (index < 5) upsertEntry(conn, id, { status: "dropped" });
  }
  for (let index = 0; index < 5; index += 1) {
    const id = `tmdb:movie:${3000 + index}`;
    seed(conn, id, `Neutral Comedy ${index}`, {
      genres: ["Comedy"],
      keywords: ["funny"],
      year: 2015,
    });
    rating(conn, id, 7, ["tone"]);
  }
}

function buildCandidates(conn: Db): { heldOut: string[] } {
  const heldOut: string[] = [];
  for (let index = 0; index < 20; index += 1) {
    const id = `tmdb:movie:${4000 + index}`;
    seed(conn, id, `Held Out Drama ${index}`, {
      genres: ["Drama"],
      keywords: ["quiet", "patient"],
      studios: ["A24"],
      year: 2022 + (index % 2),
      popularity: 20 + index,
    });
    heldOut.push(id);
  }
  for (let index = 0; index < 20; index += 1) {
    const id = `tmdb:movie:${5000 + index}`;
    seed(conn, id, `Distractor Action ${index}`, {
      genres: ["Action"],
      keywords: ["explosion", "chase"],
      studios: ["Marvel"],
      year: 2007,
      popularity: 70 + index,
    });
  }
  for (let index = 0; index < 20; index += 1) {
    const id = `tmdb:movie:${6000 + index}`;
    seed(conn, id, `Distractor Random ${index}`, {
      genres: ["Comedy"],
      keywords: ["funny"],
      year: 2012,
      popularity: 40 + index,
    });
  }
  return { heldOut };
}

afterEach(() => {
  if (db) removeTempDb(db);
  db = null;
});

describe("recommendation engine", () => {
  it("returns 20 ranked candidates, each with at least three signals, and never an owned title", async () => {
    const conn = createTempDb();
    db = conn;
    buildProfile(conn);
    buildCandidates(conn);

    const run = await generateRecommendations(conn, { limit: 20, includeProviders: false });
    expect(run.candidates).toHaveLength(20);

    const owned = new Set(
      (conn.raw.prepare("SELECT title_id FROM library_entries").all() as Array<Record<string, unknown>>).map(
        (row) => String(row.title_id),
      ),
    );

    for (const candidate of run.candidates) {
      expect(owned.has(candidate.title.id)).toBe(false);
      expect(candidate.signals.length).toBeGreaterThanOrEqual(3);
      expect(candidate.score).toBeGreaterThanOrEqual(0);
      expect(candidate.score).toBeLessThanOrEqual(1);
    }
  });

  it("is deterministic for the same profile and pool", async () => {
    const conn = createTempDb();
    db = conn;
    buildProfile(conn);
    buildCandidates(conn);

    const first = await generateRecommendations(conn, { limit: 20, includeProviders: false });
    const second = await generateRecommendations(conn, { limit: 20, includeProviders: false });

    expect(second.runId).toBe(first.runId);
    expect(second.candidates.map((item) => item.title.id)).toEqual(
      first.candidates.map((item) => item.title.id),
    );
    expect(second.candidates.map((item) => item.score)).toEqual(
      first.candidates.map((item) => item.score),
    );
  });

  it("ranks held-out liked titles in the top 30% of the candidate pool", async () => {
    const conn = createTempDb();
    db = conn;
    buildProfile(conn);
    const { heldOut } = buildCandidates(conn);

    const run = await generateRecommendations(conn, { limit: 50, includeProviders: false });
    const top30 = run.candidates.slice(0, Math.ceil(run.candidates.length * 0.3));
    const recovered = top30.filter((candidate) => heldOut.includes(candidate.title.id)).length;

    expect(recovered).toBeGreaterThanOrEqual(6);
  });

  it("rejecting the top pick measurably lowers its next score", async () => {
    const conn = createTempDb();
    db = conn;
    buildProfile(conn);
    buildCandidates(conn);

    const before = await generateRecommendations(conn, { limit: 20, includeProviders: false });
    const target = before.candidates[0]!;
    const beforeScore = target.score;

    recordFeedback(conn, target.recommendationId, "down", "Not this one.");
    recomputeWeights(conn);

    const after = await generateRecommendations(conn, { limit: 20, includeProviders: false });
    const again = after.candidates.find((candidate) => candidate.title.id === target.title.id);

    if (again) {
      expect(again.score).toBeLessThan(beforeScore);
    } else {
      expect(again).toBeUndefined();
    }
  });

  it("reset removes the feedback adjustment", async () => {
    const conn = createTempDb();
    db = conn;
    buildProfile(conn);
    buildCandidates(conn);

    const base = await generateRecommendations(conn, { limit: 20, includeProviders: false });
    const target = base.candidates[0]!;
    recordFeedback(conn, target.recommendationId, "down");
    recomputeWeights(conn);
    resetWeights(conn);

    const afterReset = await generateRecommendations(conn, { limit: 20, includeProviders: false });
    const again = afterReset.candidates.find((candidate) => candidate.title.id === target.title.id);
    expect(again?.score).toBeCloseTo(target.score, 5);
  });

  it("stores the weights for inspection", async () => {
    const conn = createTempDb();
    db = conn;
    buildProfile(conn);
    buildCandidates(conn);
    await generateRecommendations(conn, { limit: 5, includeProviders: false });

    const weights = weightTable(conn);
    expect(weights.length).toBeGreaterThan(0);
    expect(weights.some((row) => row.key.startsWith("genre:"))).toBe(true);
    expect(weights.some((row) => row.key.startsWith("aspect:"))).toBe(true);
  });
});
