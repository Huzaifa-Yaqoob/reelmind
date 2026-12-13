import { createHash } from "node:crypto";

import type { Db } from "./db.js";
import { now, withWrite } from "./db.js";
import { ToolError } from "./errors.js";
import { loadTitle, requireTitle, type Title } from "./model.js";

export type RecommendationStatus = "new" | "saved" | "dismissed" | "watched";
export type FeedbackVerdict = "up" | "down" | "dismiss" | "watched";

export interface Signal {
  key: string;
  label?: string;
  weight?: number;
}

export interface Recommendation {
  id: string;
  batchId: string | null;
  titleId: string;
  title: Title | null;
  score: number | null;
  reason: string | null;
  signals: Signal[];
  status: RecommendationStatus;
  createdAt: number;
  updatedAt: number;
  feedbackCount: number;
}

export interface SaveRecommendationInput {
  id?: string;
  batchId?: string;
  titleId: string;
  score?: number;
  reason?: string;
  signals?: Signal[];
  status?: RecommendationStatus;
}

export interface RecommendationFeedback {
  id: number;
  recommendationId: string;
  verdict: FeedbackVerdict;
  note: string | null;
  createdAt: number;
}

function stableId(batchId: string | undefined, titleId: string): string {
  const digest = createHash("sha1").update(`${batchId ?? "one"}|${titleId}`).digest("hex");
  return `rec_${digest.slice(0, 20)}`;
}

function cleanSignals(values: Signal[] | undefined): Signal[] {
  if (!values) return [];
  if (values.length > 12) {
    throw new ToolError("VALIDATION", "A recommendation can carry at most 12 signals.");
  }

  return values.map((signal) => {
    if (!signal || typeof signal.key !== "string" || !signal.key.trim()) {
      throw new ToolError("VALIDATION", "Every signal needs a non-empty key.");
    }
    if (signal.weight != null && !Number.isFinite(signal.weight)) {
      throw new ToolError("VALIDATION", `Signal '${signal.key}' has a non-finite weight.`);
    }
    return {
      key: signal.key.trim(),
      ...(signal.label?.trim() ? { label: signal.label.trim() } : {}),
      ...(signal.weight != null ? { weight: signal.weight } : {}),
    };
  });
}

function parseSignals(value: unknown): Signal[] {
  if (typeof value !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? (parsed as Signal[]) : [];
  } catch {
    return [];
  }
}

function mapRow(row: Record<string, unknown>, feedbackCount = 0): Recommendation {
  const titleId = String(row.title_id);
  return {
    id: String(row.id),
    batchId: row.batch_id == null ? null : String(row.batch_id),
    titleId,
    title: null,
    score: row.score == null ? null : Number(row.score),
    reason: row.reason == null ? null : String(row.reason),
    signals: parseSignals(row.signals),
    status: String(row.status) as RecommendationStatus,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    feedbackCount,
  };
}

function feedbackCount(db: Db, recommendationId: string): number {
  const row = db.raw
    .prepare("SELECT COUNT(*) AS n FROM recommendation_feedback WHERE recommendation_id = ?")
    .get(recommendationId) as Record<string, unknown> | undefined;
  return Number(row?.n ?? 0);
}

export function saveRecommendation(db: Db, input: SaveRecommendationInput): Recommendation {
  requireTitle(db, input.titleId);

  if (input.score != null && !Number.isFinite(input.score)) {
    throw new ToolError("VALIDATION", "Score has to be a finite number, usually between 0 and 1.");
  }

  const id = input.id?.trim() || stableId(input.batchId, input.titleId);
  const signals = cleanSignals(input.signals);
  const status = input.status ?? "new";
  const reason = input.reason?.trim() || null;
  const batchId = input.batchId?.trim() || null;

  return withWrite(db, () => {
    const existing = db.raw
      .prepare("SELECT status FROM recommendations WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;
    const stamp = now();

    db.raw
      .prepare(
        `INSERT INTO recommendations (id, batch_id, title_id, score, reason, signals, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           batch_id = excluded.batch_id,
           title_id = excluded.title_id,
           score = excluded.score,
           reason = excluded.reason,
           signals = excluded.signals,
           status = CASE WHEN ? IS NULL THEN recommendations.status ELSE excluded.status END,
           updated_at = excluded.updated_at`,
      )
      .run(
        id,
        batchId,
        input.titleId,
        input.score ?? null,
        reason,
        JSON.stringify(signals),
        status,
        stamp,
        stamp,
        input.status ?? null,
      );

    const row = db.raw
      .prepare("SELECT * FROM recommendations WHERE id = ?")
      .get(id) as Record<string, unknown> | undefined;

    if (!row) {
      throw new ToolError("INTERNAL", "The recommendation could not be read back after saving.");
    }

    return {
      ...mapRow(row, feedbackCount(db, id)),
      title: loadTitle(db, String(row.title_id)),
      status: String(row.status) as RecommendationStatus,
      createdAt: existing ? Number(row.created_at) : Number(row.created_at),
    };
  });
}

export function getRecommendation(db: Db, id: string): Recommendation {
  const row = db.raw
    .prepare("SELECT * FROM recommendations WHERE id = ?")
    .get(id) as Record<string, unknown> | undefined;

  if (!row) {
    throw new ToolError(
      "NOT_FOUND",
      `No recommendation has the id '${id}'.`,
      "Use list_recommendations to see the ids that exist.",
    );
  }

  return {
    ...mapRow(row, feedbackCount(db, id)),
    title: loadTitle(db, String(row.title_id)),
  };
}

export function listRecommendations(
  db: Db,
  options: { status?: RecommendationStatus; batchId?: string; limit?: number } = {},
): Recommendation[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (options.status) {
    clauses.push("status = ?");
    params.push(options.status);
  }
  if (options.batchId) {
    clauses.push("batch_id = ?");
    params.push(options.batchId);
  }

  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 500);

  const rows = db.raw
    .prepare(
      `SELECT * FROM recommendations ${where}
       ORDER BY score IS NULL, score DESC, updated_at DESC
       LIMIT ?`,
    )
    .all(...params, limit) as Array<Record<string, unknown>>;

  return rows.map((row) => ({
    ...mapRow(row, feedbackCount(db, String(row.id))),
    title: loadTitle(db, String(row.title_id)),
  }));
}

export function recordFeedback(
  db: Db,
  recommendationId: string,
  verdict: FeedbackVerdict,
  note?: string,
): RecommendationFeedback {
  getRecommendation(db, recommendationId);

  return withWrite(db, () => {
    const stamp = now();
    const trimmed = note?.trim() || null;

    const result = db.raw
      .prepare(
        "INSERT INTO recommendation_feedback (recommendation_id, verdict, note, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(recommendationId, verdict, trimmed, stamp);

    const status: RecommendationStatus | null =
      verdict === "dismiss" ? "dismissed" : verdict === "watched" ? "watched" : null;

    if (status) {
      db.raw
        .prepare("UPDATE recommendations SET status = ?, updated_at = ? WHERE id = ?")
        .run(status, stamp, recommendationId);
    }

    return {
      id: Number(result.lastInsertRowid),
      recommendationId,
      verdict,
      note: trimmed,
      createdAt: stamp,
    };
  });
}
