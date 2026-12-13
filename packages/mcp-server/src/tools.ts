import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import type { Db } from "./db.js";
import { generateRecommendations, recomputeWeights, resetWeights, weightTable } from "./engine.js";
import { run } from "./envelope.js";
import { ToolError } from "./errors.js";
import {
  ASPECTS,
  STATUSES,
  addNote,
  listLibrary,
  rateTitle,
  readEntry,
  recordHistory,
  setRecommend,
  setStatus,
  setTasteAspects,
  upsertEntry,
} from "./library.js";
import { PREFERENCE_KEYS, setPreference } from "./preferences.js";
import { getTitleDetail, searchMetadata } from "./providers.js";
import {
  getRecommendation,
  listRecommendations,
  recordFeedback,
  saveRecommendation,
} from "./recommendations.js";
import { buildCandidatePool, getHistoryStats, getTasteProfile } from "./taste.js";

const kindSchema = z.enum(["movie", "tv", "anime"]);
const statusSchema = z.enum(["wishlist", "watching", "watched", "dropped"]);
const aspectSchema = z.enum(ASPECTS);
const recommendationStatusSchema = z.enum(["new", "saved", "dismissed", "watched"]);
const verdictSchema = z.enum(["up", "down", "dismiss", "watched"]);
const feedbackReasonSchema = z.enum([
  "too-slow",
  "too-fast",
  "wrong-mood",
  "too-violent",
  "not-my-genre",
  "already-seen",
  "other",
]);

const titleIdSchema = z
  .string()
  .min(3)
  .describe("ReelMind title id, for example tmdb:movie:438631 or anilist:anime:154587");

const signalSchema = z.object({
  key: z.string().min(1).describe("Stable signal key, for example 'genre:science-fiction'"),
  label: z.string().optional().describe("Human-readable label for the inbox"),
  weight: z.number().optional().describe("Contribution to the score; higher is stronger"),
});

const vocabulary = {
  aspects: [...ASPECTS],
  statuses: [...STATUSES],
  rating: { min: 1, max: 10, step: 0.5 },
  note: "A rating must carry at least one liked or disliked aspect.",
};

export function registerTools(server: McpServer, db: Db): void {
  // ---------------------------------------------------------------- reads
  server.registerTool(
    "search_metadata",
    {
      title: "Search films, series and anime",
      description:
        "Search TMDB and AniList through ReelMind, normalize the results into one Title shape, and store them locally. Reads the app's merged cache first. Returns title ids that the other tools accept.",
      inputSchema: {
        query: z.string().min(2).describe("Title to search for"),
        kind: kindSchema.optional().describe("Restrict to films, series or anime"),
        limit: z.number().int().min(1).max(50).default(10),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    (args) =>
      run(async () => searchMetadata(db, args.query, args.kind, args.limit ?? 10)),
  );

  server.registerTool(
    "get_title",
    {
      title: "Get one title",
      description:
        "Return one stored title, whether it is on the shelf, and its library record. Refreshes stale provider details when the network is available.",
      inputSchema: { titleId: titleIdSchema },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    (args) =>
      run(async () => {
        const detail = await getTitleDetail(db, args.titleId);
        return {
          title: detail.title,
          library: readEntry(db, args.titleId),
          refreshed: detail.refreshed,
        };
      }),
  );

  server.registerTool(
    "list_library",
    {
      title: "List the library",
      description:
        "Read the person's shelf with kind, status, rating, genre, year and text filters. Returns compact rows, the matching total and global status counts.",
      inputSchema: {
        kind: kindSchema.optional(),
        status: statusSchema.optional(),
        minRating: z.number().min(1).max(10).optional(),
        maxRating: z.number().min(1).max(10).optional(),
        rated: z.boolean().optional().describe("true = only rated, false = only unrated"),
        genre: z.string().optional(),
        yearFrom: z.number().int().optional(),
        yearTo: z.number().int().optional(),
        query: z.string().optional(),
        sort: z.enum(["recent", "title", "rating", "year", "lastWatched"]).optional(),
        limit: z.number().int().min(1).max(5000).default(200),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => run(() => listLibrary(db, args)),
  );

  server.registerTool(
    "get_taste_profile",
    {
      title: "Get the taste profile",
      description:
        "Aggregate the shelf into explainable taste data: status counts, average rating, rating spread, liked and disliked aspects, vibe tags, top genres, recommend rate and rewatches. Includes the closed vocabulary.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    (args) => {
      void args;
      return run(() => ({ ...getTasteProfile(db), vocabulary }));
    },
  );

  server.registerTool(
    "get_history_stats",
    {
      title: "Get watch-history stats",
      description:
        "Counts and rates across the whole shelf: watched, watching, wishlist, dropped, completion rate, ratings, rewatches, kind mix and titles watched per year.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () => run(() => getHistoryStats(db)),
  );

  server.registerTool(
    "build_candidate_pool",
    {
      title: "Build a raw candidate pool",
      description:
        "Return titles that could be recommended, filtered by kind, genre and year. By default this excludes anything already watched or dropped and keeps wishlist/unseen titles. This is a pool, not a ranked recommendation.",
      inputSchema: {
        kinds: z.array(kindSchema).optional(),
        genres: z.array(z.string()).optional(),
        yearFrom: z.number().int().optional(),
        yearTo: z.number().int().optional(),
        includeLibrary: z.boolean().default(false),
        excludeTitleIds: z.array(z.string()).optional(),
        limit: z.number().int().min(1).max(200).default(50),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => {
      const candidates = buildCandidatePool(db, args);
      return run(() => ({ candidates, count: candidates.length }));
    },
  );

  server.registerTool(
    "list_recommendations",
    {
      title: "List recommendations",
      description:
        "List stored recommendations, optionally filtered by status or batch, best score first.",
      inputSchema: {
        status: recommendationStatusSchema.optional(),
        batchId: z.string().optional(),
        limit: z.number().int().min(1).max(500).default(50),
      },
      annotations: { readOnlyHint: true },
    },
    (args) => {
      const recommendations = listRecommendations(db, args);
      return run(() => ({ recommendations, count: recommendations.length }));
    },
  );

  server.registerTool(
    "get_recommendation",
    {
      title: "Get one recommendation",
      description: "Return one recommendation with its title, reason, signals and feedback count.",
      inputSchema: { recommendationId: z.string().min(3) },
      annotations: { readOnlyHint: true },
    },
    (args) => run(() => getRecommendation(db, args.recommendationId)),
  );

  // ---------------------------------------------------------------- writes
  server.registerTool(
    "add_to_library",
    {
      title: "Add a title to the library",
      description:
        "Put a stored title on the shelf. Idempotent: adding the same title again keeps its status unless a new status is given. Defaults to wishlist.",
      inputSchema: {
        titleId: titleIdSchema,
        status: statusSchema.default("wishlist"),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    (args) => run(() => upsertEntry(db, args.titleId, { status: args.status })),
  );

  server.registerTool(
    "set_status",
    {
      title: "Set a library status",
      description:
        "Move a title between wishlist, watching, watched and dropped. A rated title cannot move back to the wishlist until the rating is cleared.",
      inputSchema: { titleId: titleIdSchema, status: statusSchema },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    (args) => run(() => setStatus(db, args.titleId, args.status)),
  );

  server.registerTool(
    "rate_title",
    {
      title: "Rate a title",
      description:
        "Set a 1-10 rating in half steps, or null to clear it. A rating must carry at least one liked or disliked aspect, from the closed vocabulary. Rating a wishlist title moves it to watched.",
      inputSchema: {
        titleId: titleIdSchema,
        rating: z.number().min(1).max(10).nullable(),
        likedAspects: z.array(aspectSchema).optional(),
        dislikedAspects: z.array(aspectSchema).optional(),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    (args) =>
      run(() => rateTitle(db, args.titleId, args.rating, args.likedAspects, args.dislikedAspects)),
  );

  server.registerTool(
    "set_taste_aspects",
    {
      title: "Set structured taste",
      description:
        "Set the liked aspects, disliked aspects and vibe tags for a title. Omitting a field leaves it unchanged. The aspect vocabulary is closed; vibe tags are free-form (max 8).",
      inputSchema: {
        titleId: titleIdSchema,
        likedAspects: z.array(aspectSchema).optional(),
        dislikedAspects: z.array(aspectSchema).optional(),
        vibeTags: z.array(z.string()).optional(),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    (args) =>
      run(() => {
        if (
          args.likedAspects === undefined &&
          args.dislikedAspects === undefined &&
          args.vibeTags === undefined
        ) {
          throw new ToolError(
            "VALIDATION",
            "Nothing to change.",
            "Pass likedAspects, dislikedAspects or vibeTags.",
          );
        }
        return setTasteAspects(db, args.titleId, args);
      }),
  );

  server.registerTool(
    "set_recommend",
    {
      title: "Set the recommend-to-a-friend flag",
      description:
        "Record whether the person would recommend this title to a friend. Separate from a rating, because an unrated title can still be a recommendation.",
      inputSchema: { titleId: titleIdSchema, recommend: z.boolean() },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    (args) => run(() => setRecommend(db, args.titleId, args.recommend)),
  );

  server.registerTool(
    "add_note",
    {
      title: "Write a note",
      description:
        "Set the one free-text note for a title. An empty string clears it. Maximum 4000 characters.",
      inputSchema: { titleId: titleIdSchema, note: z.string().max(4000) },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    (args) => run(() => addNote(db, args.titleId, args.note)),
  );

  server.registerTool(
    "record_history",
    {
      title: "Record a watch",
      description:
        "Mark a title watched, set the last-watched date (default today) and optionally count a rewatch.",
      inputSchema: {
        titleId: titleIdSchema,
        watchedAt: z.string().optional().describe("YYYY-MM-DD; defaults to today"),
        rewatch: z.boolean().default(false),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    (args) => run(() => recordHistory(db, args.titleId, args.watchedAt, args.rewatch)),
  );

  server.registerTool(
    "generate_recommendations",
    {
      title: "Generate a ranked recommendation run",
      description:
        "Generate a deterministic, explainable run: local affinity candidates plus optional TMDB/AniList expansion, hard-excluding every title already on the shelf. Each candidate carries a score, confidence, source and at least three signals. The run and its candidates are persisted with provenance.",
      inputSchema: {
        limit: z.number().int().min(1).max(50).default(20),
        includeProviders: z.boolean().default(true),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    (args) =>
      run(() =>
        generateRecommendations(db, {
          limit: args.limit ?? 20,
          includeProviders: args.includeProviders ?? true,
        }),
      ),
  );

  server.registerTool(
    "get_taste_weights",
    {
      title: "Inspect the learned weights",
      description:
        "Read the stored local weights: feature weights (genre, keyword, studio, person, era, format, pacing) and aspect weights. Weights are recomputed from the library and feedback by generate_recommendations or recompute_taste_weights.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    () => run(() => ({ weights: weightTable(db) })),
  );

  server.registerTool(
    "recompute_taste_weights",
    {
      title: "Recompute the learned weights",
      description:
        "Rebuild every weight from the current library and all feedback, deterministically. Call it after a batch of library edits when you want the next run to reflect them immediately.",
      inputSchema: {},
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    () =>
      run(() => {
        const { updatedAt } = recomputeWeights(db);
        return { updatedAt, weights: weightTable(db) };
      }),
  );

  server.registerTool(
    "reset_taste_weights",
    {
      title: "Reset the learned feedback weights",
      description:
        "Clear the feedback adjustments and rebuild the base weights from the library alone. The library, notes and history are untouched. A reset marker means later feedback starts fresh.",
      inputSchema: {},
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    () => run(() => ({ ...resetWeights(db), weights: weightTable(db) })),
  );

  server.registerTool(
    "save_recommendation",
    {
      title: "Save a recommendation",
      description:
        "Store one recommendation for a title with a score, a one-sentence reason and explainable signals. Idempotent on a stable id derived from batchId + titleId, or pass your own id.",
      inputSchema: {
        titleId: titleIdSchema,
        score: z.number().min(0).max(1).optional(),
        reason: z.string().max(1200).optional(),
        signals: z.array(signalSchema).max(12).optional(),
        batchId: z.string().optional(),
        status: recommendationStatusSchema.optional(),
        source: z.string().max(100).optional(),
        confidence: z.enum(["high", "medium", "low"]).optional(),
        rationale: z.string().max(4000).optional().describe("The agent's human explanation"),
        id: z.string().min(3).optional(),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    (args) => run(() => saveRecommendation(db, args)),
  );

  server.registerTool(
    "set_taste_preference",
    {
      title: "Set a global taste preference",
      description:
        "Store one global preference used by the interview and the recommendation protocol: dubSub (sub/dub/either), pacing (slow-ok/fast-only), sequels (yes/case-by-case/no), filler (skip/ok), eras, studios, formats, avoid and notes. get_taste_profile returns them.",
      inputSchema: {
        key: z.enum(PREFERENCE_KEYS),
        value: z.union([z.string(), z.array(z.string())]),
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },
    (args) => run(() => setPreference(db, args.key, args.value)),
  );

  server.registerTool(
    "record_recommendation_feedback",
    {
      title: "Record recommendation feedback",
      description:
        "Record whether a recommendation was useful (up/down), dismissed, or watched. Dismiss and watched also move the recommendation's status.",
      inputSchema: {
        recommendationId: z.string().min(3),
        verdict: verdictSchema,
        reason: feedbackReasonSchema.optional().describe("Structured rejection reason"),
        note: z.string().max(1000).optional(),
      },
      annotations: { readOnlyHint: false, idempotentHint: false },
    },
    (args) =>
      run(() => {
        const feedback = recordFeedback(
          db,
          args.recommendationId,
          args.verdict,
          args.note,
          args.reason,
        );
        // The next run must move, not just the status.
        recomputeWeights(db);
        return feedback;
      }),
  );
}
