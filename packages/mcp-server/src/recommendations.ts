import { createHash } from "node:crypto";

import type { Db } from "./db.js";
import { now, withWrite } from "./db.js";
import { ToolError } from "./errors.js";
import { loadTitle, requireTitle, type Title } from "./model.js";

export type RecommendationStatus = "new" | "saved" | "dismissed" | "watched";
export type FeedbackVerdict = "up" | "down" | "dismiss" | "watched";
export type FeedbackReason =
  | "too-slow"
  | "too-fast"
  | "wrong-mood"
  | "too-violent"
  | "not-my-genre"
  | "already-seen"
  | "other";

export type Confidence = "high" | "medium" | "low";

export interface Signal {
  key: string;
  label?: string;
  weight?: number;
  /** aspect | genre | keyword | studio | person | era | format | preference | novelty | penalty */
  kind?: string;
  detail?: string;
  evidence?: string[];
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
  source: string | null;
  confidence: Confidence | null;
  rationale: string | null;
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
  source?: string;
  confidence?: Confidence;
  rationale?: string;
}

export interface RecommendationFeedback {
  id: number;
  recommendationId: string;
  verdict: FeedbackVerdict;
  reason: FeedbackReason | null;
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
      ...(signal.kind?.trim() ? { kind: signal.kind.trim() } : {}),
      ...(signal.detail?.trim() ? { detail: signal.detail.trim().slice(0, 300) } : {}),
      ...(signal.evidence?.length
        ? {
            evidence: signal.evidence
              .map((line) => line.trim())
              .filter(Boolean)
              .slice(0, 4),
          }
        : {}),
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
    source: row.source == null ? null : String(row.source),
    confidence: row.confidence == null ? null : (String(row.confidence) as Confidence),
    rationale: row.rationale == null ? null : String(row.rationale),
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
  const source = input.source?.trim() || null;
  const rationale = input.rationale?.trim() || null;
  const confidence = input.confidence ?? null;

  return withWrite(db, () => {
    const stamp = now();

    db.raw
      .prepare(
        `INSERT INTO recommendations (id, batch_id, title_id, score, reason, signals, status,
           source, confidence, rationale, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           batch_id = coalesce(excluded.batch_id, recommendations.batch_id),
           title_id = excluded.title_id,
           score = coalesce(excluded.score, recommendations.score),
           reason = coalesce(excluded.reason, recommendations.reason),
           signals = CASE WHEN ? IS NULL THEN recommendations.signals ELSE excluded.signals END,
           status = CASE WHEN ? IS NULL THEN recommendations.status ELSE excluded.status END,
           source = coalesce(excluded.source, recommendations.source),
           confidence = coalesce(excluded.confidence, recommendations.confidence),
           rationale = coalesce(excluded.rationale, recommendations.rationale),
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
        source,
        confidence,
        rationale,
        stamp,
        stamp,
        input.signals ? 1 : null,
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
  reason?: FeedbackReason,
): RecommendationFeedback {
  getRecommendation(db, recommendationId);

  return withWrite(db, () => {
    const stamp = now();
    const trimmed = note?.trim() || null;

    const result = db.raw
      .prepare(
        "INSERT INTO recommendation_feedback (recommendation_id, verdict, reason, note, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .run(recommendationId, verdict, reason ?? null, trimmed, stamp);

    const status: RecommendationStatus | null =
      verdict === "dismiss" || verdict === "down"
        ? "dismissed"
        : verdict === "watched"
          ? "watched"
          : null;

    if (status) {
      db.raw
        .prepare("UPDATE recommendations SET status = ?, updated_at = ? WHERE id = ?")
        .run(status, stamp, recommendationId);
    }

    return {
      id: Number(result.lastInsertRowid),
      recommendationId,
      verdict,
      reason: reason ?? null,
      note: trimmed,
      createdAt: stamp,
    };
  });
}
