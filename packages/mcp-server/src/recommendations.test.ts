import { afterEach, describe, expect, it } from "vitest";

import type { Db } from "./db.js";
import {
  getRecommendation,
  listRecommendations,
  recordFeedback,
  saveRecommendation,
} from "./recommendations.js";
import { createTempDb, removeTempDb, seedTitle } from "./test-helpers.js";

let db: Db | null = null;

function fresh(): Db {
  db = createTempDb();
  seedTitle(db, {
    id: "tmdb:movie:438631",
    title: "Dune",
    kind: "movie",
    year: 2021,
    genres: ["Science Fiction"],
    popularity: 100,
  });
  seedTitle(db, {
    id: "anilist:anime:154587",
    title: "Frieren",
    kind: "anime",
    year: 2023,
    genres: ["Fantasy"],
    popularity: 80,
  });
  return db;
}

afterEach(() => {
  if (db) removeTempDb(db);
  db = null;
});

describe("recommendations", () => {
  it("is idempotent on the batch and title", () => {
    const conn = fresh();
    const first = saveRecommendation(conn, {
      batchId: "batch-1",
      titleId: "tmdb:movie:438631",
      score: 0.9,
      reason: "You rate slow science fiction highly.",
      signals: [{ key: "genre:science-fiction", label: "Science Fiction", weight: 0.6 }],
    });

    const second = saveRecommendation(conn, {
      batchId: "batch-1",
      titleId: "tmdb:movie:438631",
      score: 0.95,
      reason: "Updated reason.",
    });

    expect(second.id).toBe(first.id);
    expect(second.score).toBe(0.95);
    expect(second.reason).toBe("Updated reason.");
    expect(second.createdAt).toBe(first.createdAt);
    expect(listRecommendations(conn)).toHaveLength(1);
  });

  it("lists best score first and filters by status", () => {
    const conn = fresh();
    saveRecommendation(conn, { batchId: "b", titleId: "tmdb:movie:438631", score: 0.4 });
    saveRecommendation(conn, { batchId: "b", titleId: "anilist:anime:154587", score: 0.9 });

    const all = listRecommendations(conn);
    expect(all.map((item) => item.title?.title)).toEqual(["Frieren", "Dune"]);
    expect(listRecommendations(conn, { status: "new" })).toHaveLength(2);
  });

  it("records feedback and moves dismissed recommendations out of new", () => {
    const conn = fresh();
    const rec = saveRecommendation(conn, {
      batchId: "b",
      titleId: "tmdb:movie:438631",
      score: 0.8,
      reason: "Because you liked Dune.",
    });

    const feedback = recordFeedback(conn, rec.id, "dismiss", "Not tonight.");
    expect(feedback.verdict).toBe("dismiss");

    const updated = getRecommendation(conn, rec.id);
    expect(updated.status).toBe("dismissed");
    expect(updated.feedbackCount).toBe(1);
    expect(listRecommendations(conn, { status: "new" })).toHaveLength(0);
  });

  it("keeps a thumbs-up as status new but counts the feedback", () => {
    const conn = fresh();
    const rec = saveRecommendation(conn, {
      batchId: "b",
      titleId: "tmdb:movie:438631",
      score: 0.8,
    });

    recordFeedback(conn, rec.id, "up");
    const updated = getRecommendation(conn, rec.id);
    expect(updated.status).toBe("new");
    expect(updated.feedbackCount).toBe(1);
  });

  it("partial updates preserve engine provenance and signals", () => {
    const conn = fresh();
    const created = saveRecommendation(conn, {
      batchId: "run_1",
      titleId: "tmdb:movie:438631",
      score: 0.81,
      reason: "Engine reason.",
      signals: [{ key: "aspect:tone", kind: "aspect", label: "Tone", weight: 0.7 }],
      source: "affinity",
      confidence: "high",
    });

    const updated = saveRecommendation(conn, {
      id: created.id,
      titleId: "tmdb:movie:438631",
      batchId: "run_1",
      rationale: "The agent's explanation.",
    });

    expect(updated.rationale).toBe("The agent's explanation.");
    expect(updated.score).toBe(0.81);
    expect(updated.reason).toBe("Engine reason.");
    expect(updated.signals).toEqual(created.signals);
    expect(updated.source).toBe("affinity");
    expect(updated.confidence).toBe("high");
  });

  it("rejects an empty signal key", () => {
    const conn = fresh();
    expect(() =>
      saveRecommendation(conn, {
        batchId: "b",
        titleId: "tmdb:movie:438631",
        signals: [{ key: "  " }],
      }),
    ).toThrow(/non-empty key/);
  });

  it("returns NOT_FOUND for an unknown recommendation", () => {
    const conn = fresh();
    expect(() => getRecommendation(conn, "rec_missing")).toThrow(/No recommendation/);
  });
});
