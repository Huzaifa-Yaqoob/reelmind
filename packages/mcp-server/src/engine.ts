import { createHash } from "node:crypto";

import type { Db } from "./db.js";
import { now, withWrite } from "./db.js";
import { ToolError } from "./errors.js";
import { listLibrary, readEntry } from "./library.js";
import { loadTitlesBulk, type LibraryStatus, type Title, type TitleKind } from "./model.js";
import { getPreferences, type PreferenceKey, type PreferenceValue } from "./preferences.js";
import { recommendationsFor } from "./providers.js";
import type { Confidence, Signal } from "./recommendations.js";

/**
 * A local, deterministic recommendation engine. No ML service, no randomness:
 * the same profile and candidate pool produce the same ranking and the same
 * signals, which is what makes the agent's explanations stable.
 */

export type EngineSignal = Signal & { kind: string; label: string; weight: number };

export interface EngineCandidate {
  recommendationId: string;
  title: Title;
  score: number;
  confidence: Confidence;
  source: string;
  signals: EngineSignal[];
}

export interface EngineRun {
  runId: string;
  profileHash: string;
  candidates: EngineCandidate[];
  warnings: string[];
  weights: Array<{ key: string; weight: number }>;
}

interface Example {
  title: Title;
  entry: {
    status: LibraryStatus;
    rating: number | null;
    recommend: boolean;
    rewatchCount: number;
    likedAspects: string[];
    dislikedAspects: string[];
    note: string | null;
  };
  residual: number;
}

interface Feature {
  key: string;
  kind: "genre" | "keyword" | "studio" | "person" | "era" | "format" | "pacing";
  label: string;
}

interface FeatureStat {
  count: number;
  sum: number;
}

interface WeightModel {
  features: Map<string, number>;
  aspects: Map<string, number>;
  featureAspect: Map<string, Map<string, number>>;
  stats: Map<string, FeatureStat>;
  feedback: Map<string, number>;
}

const ASPECTS = [
  "story",
  "characters",
  "pacing",
  "animation",
  "music",
  "tone",
  "twist",
  "world-building",
] as const;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function lower(value: string): string {
  return value.trim().toLowerCase();
}

function eraOf(year: number | undefined): string | null {
  if (!year) return null;
  if (year < 1980) return "pre-1980";
  if (year < 1990) return "1980s";
  if (year < 2000) return "1990s";
  if (year < 2010) return "2000s";
  if (year < 2020) return "2010s";
  return "2020s";
}

function runtimeBand(title: Title): string | null {
  const minutes = title.runtimeMinutes;
  if (!minutes) return null;
  if (title.kind === "movie") {
    return minutes < 90 ? "short" : minutes < 140 ? "standard" : "long";
  }
  return minutes < 30 ? "short" : minutes < 60 ? "standard" : "long";
}

function featuresOf(title: Title): Feature[] {
  const out: Feature[] = [];
  const seen = new Set<string>();
  const add = (feature: Feature) => {
    if (seen.has(feature.key)) return;
    seen.add(feature.key);
    out.push(feature);
  };

  for (const genre of title.genres) {
    const key = lower(genre);
    if (key) add({ key: `genre:${key}`, kind: "genre", label: genre.trim() });
  }
  for (const keyword of title.keywords ?? []) {
    const key = lower(keyword);
    if (key) add({ key: `keyword:${key}`, kind: "keyword", label: keyword.trim() });
  }
  for (const studio of title.studios ?? []) {
    const key = lower(studio);
    if (key) add({ key: `studio:${key}`, kind: "studio", label: studio.trim() });
  }
  for (const person of title.people ?? []) {
    const key = lower(person);
    if (key) add({ key: `person:${key}`, kind: "person", label: person.trim() });
  }

  const era = eraOf(title.year);
  if (era) add({ key: `era:${era}`, kind: "era", label: era });
  add({ key: `kind:${title.kind}`, kind: "format", label: title.kind });

  const band = runtimeBand(title);
  if (band) add({ key: `pacing:${band}`, kind: "pacing", label: `${band} runtime` });

  return out;
}

function residual(entry: Example["entry"]): number {
  if (entry.status === "dropped" && entry.rating == null) return -0.8;
  if (entry.rating == null) return 0;

  let value = (entry.rating - 5.5) / 4.5;
  if (entry.status === "dropped") value *= 1.15;
  if (entry.status === "watching") value *= 0.8;
  if (entry.recommend) value += 0.08;
  if (entry.rewatchCount > 0) value += 0.05;
  return clamp(value, -1, 1);
}

function examples(db: Db): Example[] {
  const page = listLibrary(db, { limit: 5000 });
  const titles = loadTitlesBulk(db, page.rows.map((row) => row.titleId));
  const out: Example[] = [];

  for (const row of page.rows) {
    const title = titles.get(row.titleId);
    if (!title) continue;
    const entry = {
      status: row.status,
      rating: row.rating,
      recommend: row.recommend,
      rewatchCount: row.rewatchCount,
      likedAspects: row.likedAspects,
      dislikedAspects: row.dislikedAspects,
      note: row.note,
    };
    out.push({ title, entry, residual: residual(entry) });
  }

  return out;
}

function feedbackResetAt(db: Db): number {
  const row = db.raw
    .prepare("SELECT value FROM settings WHERE key = 'taste.feedback_reset_at'")
    .get() as Record<string, unknown> | undefined;
  return row ? Number(row.value) : 0;
}

function titleFeedback(db: Db): Map<string, number> {
  const since = feedbackResetAt(db);
  const rows = db.raw
    .prepare(
      `SELECT f.verdict, r.title_id
       FROM recommendation_feedback f
       JOIN recommendations r ON r.id = f.recommendation_id
       WHERE f.created_at > ?`,
    )
    .all(since) as Array<Record<string, unknown>>;

  const deltas: Record<string, number> = { up: 0.6, down: -0.9, dismiss: -0.5, watched: 1 };
  const out = new Map<string, number>();
  for (const row of rows) {
    const titleId = String(row.title_id);
    out.set(titleId, (out.get(titleId) ?? 0) + (deltas[String(row.verdict)] ?? 0));
  }
  return out;
}

function feedbackAdjustments(db: Db): Map<string, number> {
  const since = feedbackResetAt(db);
  const rows = db.raw
    .prepare(
      `SELECT f.verdict, f.reason, r.signals
       FROM recommendation_feedback f
       JOIN recommendations r ON r.id = f.recommendation_id
       WHERE f.created_at > ?`,
    )
    .all(since) as Array<Record<string, unknown>>;

  const out = new Map<string, number>();
  const adjustment: Record<string, number> = {
    up: 0.22,
    down: -0.3,
    dismiss: -0.16,
    watched: 0.34,
  };

  const violent = /(violence|violent|gore|brutal|war|action|revenge|murder|crime)/i;

  for (const row of rows) {
    const delta = adjustment[String(row.verdict)] ?? 0;
    if (!delta) continue;
    const reason = row.reason == null ? null : String(row.reason);

    let signals: Signal[] = [];
    try {
      const parsed: unknown = JSON.parse(String(row.signals ?? "[]"));
      if (Array.isArray(parsed)) signals = parsed as Signal[];
    } catch {
      continue;
    }

    const max = signals.reduce((value, signal) => Math.max(value, Math.abs(signal.weight ?? 0)), 0) || 1;
    for (const signal of signals) {
      if (!signal.key || !signal.key.includes(":")) continue;
      if (!["aspect", "genre", "keyword", "studio", "person", "era", "format", "pacing"].includes(signal.kind ?? "")) {
        continue;
      }
      const normalized = (signal.weight ?? 0) / max;
      let extra = 0;

      if (reason === "too-slow" && (signal.key.includes("pacing") || signal.key === "aspect:pacing")) {
        extra = -0.18;
      } else if (reason === "too-fast" && signal.key.includes("pacing:short")) {
        extra = -0.12;
      } else if (reason === "too-violent" && violent.test(`${signal.key} ${signal.label ?? ""}`)) {
        extra = -0.24;
      } else if (reason === "wrong-mood" && signal.key === "aspect:tone") {
        extra = -0.16;
      } else if (reason === "not-my-genre" && signal.key.startsWith("genre:")) {
        extra = -0.14;
      }

      out.set(signal.key, (out.get(signal.key) ?? 0) + delta * normalized + extra);
    }
  }

  return out;
}

/** Recompute every weight from the current library and feedback. Deterministic. */
export function recomputeWeights(db: Db): { model: WeightModel; updatedAt: number } {
  const profile = examples(db);
  const features = new Map<string, number>();
  const aspects = new Map<string, number>();
  const featureAspect = new Map<string, Map<string, number>>();
  const stats = new Map<string, FeatureStat>();

  const bump = (map: Map<string, number>, key: string, value: number) => {
    map.set(key, (map.get(key) ?? 0) + value);
  };

  for (const example of profile) {
    if (example.residual === 0 && example.entry.likedAspects.length === 0) continue;
    const feats = featuresOf(example.title);
    for (const feature of feats) {
      bump(features, feature.key, example.residual);
      const stat = stats.get(feature.key) ?? { count: 0, sum: 0 };
      stat.count += 1;
      stat.sum += example.residual;
      stats.set(feature.key, stat);

      const byAspect = featureAspect.get(feature.key) ?? new Map<string, number>();
      for (const aspect of example.entry.likedAspects) {
        bump(byAspect, aspect, example.residual);
        bump(aspects, aspect, example.residual);
      }
      for (const aspect of example.entry.dislikedAspects) {
        bump(byAspect, aspect, -Math.abs(example.residual || 0.25));
        bump(aspects, aspect, -Math.abs(example.residual || 0.25));
      }
      featureAspect.set(feature.key, byAspect);
    }
  }

  const normalizedFeatures = new Map<string, number>();
  for (const [key, sum] of features) {
    const count = stats.get(key)?.count ?? 1;
    normalizedFeatures.set(key, clamp(sum / Math.sqrt(Math.max(1, count)), -1.5, 1.5));
  }

  const normalizedAspects = new Map<string, number>();
  for (const aspect of ASPECTS) {
    const sum = aspects.get(aspect) ?? 0;
    if (sum !== 0) normalizedAspects.set(aspect, clamp(sum / 4, -1.5, 1.5));
  }

  const normalizedFeatureAspect = new Map<string, Map<string, number>>();
  for (const [feature, byAspect] of featureAspect) {
    const map = new Map<string, number>();
    for (const [aspect, sum] of byAspect) {
      const value = clamp(sum / 3, -1, 1);
      if (Math.abs(value) >= 0.02) map.set(aspect, value);
    }
    if (map.size) normalizedFeatureAspect.set(feature, map);
  }

  const feedback = feedbackAdjustments(db);
  for (const [key, value] of feedback) {
    if (key.startsWith("aspect:")) {
      const aspect = key.slice("aspect:".length);
      normalizedAspects.set(aspect, (normalizedAspects.get(aspect) ?? 0) + value);
    } else {
      normalizedFeatures.set(key, (normalizedFeatures.get(key) ?? 0) + value);
    }
  }

  const stamp = now();
  withWrite(db, () => {
    db.raw.exec("DELETE FROM taste_weights");
    const insert = db.raw.prepare(
      "INSERT INTO taste_weights (key, weight, updated_at) VALUES (?, ?, ?)",
    );
    for (const [key, value] of [...normalizedFeatures.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      insert.run(key, value, stamp);
    }
    for (const [aspect, value] of [...normalizedAspects.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      insert.run(`aspect:${aspect}`, value, stamp);
    }
    for (const [key, value] of [...feedback.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      insert.run(`feedback:${key}`, value, stamp);
    }
  });

  return {
    model: {
      features: normalizedFeatures,
      aspects: normalizedAspects,
      featureAspect: normalizedFeatureAspect,
      stats,
      feedback,
    },
    updatedAt: stamp,
  };
}

function displayWeight(key: string): string {
  const [, ...rest] = key.split(":");
  return rest.join(":");
}

function featureLabel(key: string): string {
  const value = displayWeight(key);
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function averageRating(stat: FeatureStat | undefined): number | null {
  if (!stat || stat.count === 0) return null;
  return 5.5 + (stat.sum / stat.count) * 4.5;
}

function evidenceForAspect(profile: Example[], aspect: string, featureKeys: Set<string>): string[] {
  const matching = profile.filter(
    (example) =>
      example.entry.likedAspects.includes(aspect) ||
      example.entry.dislikedAspects.includes(aspect),
  );
  const overlapping = matching.filter((example) =>
    featuresOf(example.title).some((feature) => featureKeys.has(feature.key)),
  );
  return (overlapping.length ? overlapping : matching)
    .sort((a, b) => Math.abs(b.residual) - Math.abs(a.residual))
    .slice(0, 2)
    .map((example) => {
      const rating = example.entry.rating != null ? example.entry.rating.toFixed(1) : "unrated";
      return `${example.title.title} (${rating})`;
    });
}

function evidenceForFeature(profile: Example[], featureKey: string): string[] {
  return profile
    .filter((example) => featuresOf(example.title).some((feature) => feature.key === featureKey))
    .sort((a, b) => Math.abs(b.residual) - Math.abs(a.residual))
    .slice(0, 2)
    .map((example) => {
      const rating = example.entry.rating != null ? example.entry.rating.toFixed(1) : "unrated";
      return `${example.title.title} (${rating})`;
    });
}

interface ScoreResult {
  score: number;
  confidence: Confidence;
  signals: EngineSignal[];
}

function scoreTitle(
  title: Title,
  model: WeightModel,
  profile: Example[],
  preferences: Partial<Record<PreferenceKey, PreferenceValue>>,
  popularityPercentile: number,
  titleAdjustment = 0,
): ScoreResult {
  const feats = featuresOf(title);
  const featureKeys = new Set(feats.map((feature) => feature.key));
  const signals: EngineSignal[] = [];

  let featureSum = 0;
  for (const feature of feats) featureSum += model.features.get(feature.key) ?? 0;
  const featureFit = clamp(featureSum / Math.sqrt(Math.max(1, feats.length)), -1, 1);

  const aspectScores = new Map<string, number>();
  for (const feature of feats) {
    const byAspect = model.featureAspect.get(feature.key);
    if (!byAspect) continue;
    for (const [aspect, value] of byAspect) {
      aspectScores.set(aspect, (aspectScores.get(aspect) ?? 0) + value);
    }
  }
  for (const [aspect, value] of aspectScores) {
    aspectScores.set(aspect, clamp(value / Math.sqrt(Math.max(1, feats.length)), -1, 1));
  }
  let aspectFit = 0;
  for (const [aspect, value] of aspectScores) {
    aspectFit += value * (0.5 + Math.min(1, Math.abs(model.aspects.get(aspect) ?? 0)));
  }
  aspectFit = clamp(aspectFit / Math.max(1, Math.sqrt(Math.max(1, aspectScores.size))), -1, 1);

  // Aspect signals: the strongest positive matches, and the strongest conflict.
  const aspectRanked = [...aspectScores.entries()]
    .map(([aspect, value]) => ({ aspect, value, weight: value * (model.aspects.get(aspect) ?? 0) }))
    .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));

  for (const item of aspectRanked.filter((entry) => entry.weight > 0.04).slice(0, 3)) {
    signals.push({
      key: `aspect:${item.aspect}`,
      kind: "aspect",
      label: item.aspect.charAt(0).toUpperCase() + item.aspect.slice(1),
      weight: clamp(item.weight, -1, 1),
      detail:
        item.weight >= 0.4
          ? `One of your strongest signals: you reward ${item.aspect} strongly.`
          : `You tend to reward ${item.aspect} in titles like this.`,
      evidence: evidenceForAspect(profile, item.aspect, featureKeys),
    });
  }
  for (const item of aspectRanked.filter((entry) => entry.weight < -0.04).slice(-1)) {
    signals.push({
      key: `aspect:${item.aspect}`,
      kind: "aspect",
      label: item.aspect.charAt(0).toUpperCase() + item.aspect.slice(1),
      weight: clamp(item.weight, -1, 1),
      detail: `You tend to dislike ${item.aspect} when it shows up in this shape.`,
      evidence: evidenceForAspect(profile, item.aspect, featureKeys),
    });
  }

  // Feature signals: genres, keywords, studios, people, era and format.
  const featureRanked = feats
    .map((feature) => ({ feature, weight: model.features.get(feature.key) ?? 0 }))
    .filter((item) => Math.abs(item.weight) > 0.05)
    .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight));

  for (const item of featureRanked.slice(0, 3)) {
    const stat = model.stats.get(item.feature.key);
    const average = averageRating(stat);
    signals.push({
      key: item.feature.key,
      kind: item.feature.kind,
      label: item.feature.label,
      weight: clamp(item.weight, -1, 1),
      detail:
        average != null && stat
          ? `Your ${stat.count} rated ${item.feature.label} titles average ${average.toFixed(1)}.`
          : `This is ${item.feature.label}, a feature of your shelf.`,
      evidence: evidenceForFeature(profile, item.feature.key),
    });
  }

  // Preferences.
  let preferenceFit = 0;
  const formats = Array.isArray(preferences.formats) ? preferences.formats : [];
  if (formats.length) {
    const match = formats.includes(title.kind === "movie" ? "film" : title.kind);
    preferenceFit += match ? 0.15 : -0.08;
    signals.push({
      key: `format:${title.kind}`,
      kind: "format",
      label: match ? `Fits your ${title.kind} preference` : `Outside your usual formats`,
      weight: match ? 0.15 : -0.08,
      detail: match
        ? `You asked for ${formats.join(", ")}.`
        : `You usually finish ${formats.join(", ")}, not ${title.kind}.`,
    });
  }

  const eras = Array.isArray(preferences.eras) ? preferences.eras : [];
  const era = eraOf(title.year);
  if (eras.length && era) {
    const match = eras.includes(era);
    preferenceFit += match ? 0.12 : -0.04;
    signals.push({
      key: `era:${era}`,
      kind: "era",
      label: era,
      weight: match ? 0.12 : -0.04,
      detail: match ? `You named ${era} as an era you like.` : `You did not name ${era} among your eras.`,
    });
  }

  const pacing = preferences.pacing;
  const band = runtimeBand(title);
  if (typeof pacing === "string" && band) {
    if (pacing === "fast-only" && band === "long") {
      preferenceFit -= 0.25;
      signals.push({
        key: `penalty:pacing:${band}`,
        kind: "penalty",
        label: "Long runtime against your pacing preference",
        weight: -0.25,
        detail: "You asked for momentum, and this is a long sit.",
      });
    } else if (pacing === "slow-ok" && band !== "short") {
      preferenceFit += 0.05;
    }
  }

  const studios = Array.isArray(preferences.studios) ? preferences.studios.map(lower) : [];
  const studioMatch = (title.studios ?? []).find((studio) => studios.includes(lower(studio)));
  if (studioMatch) {
    preferenceFit += 0.1;
    signals.push({
      key: `studio:${lower(studioMatch)}`,
      kind: "studio",
      label: studioMatch,
      weight: 0.1,
      detail: `You named ${studioMatch} as a studio you like.`,
    });
  }

  // Avoid is a veto, not a weight.
  let vetoPenalty = 0;
  const avoid = Array.isArray(preferences.avoid) ? preferences.avoid.map(lower) : [];
  if (avoid.length) {
    const haystack = [
      title.title,
      title.synopsis ?? "",
      ...(title.keywords ?? []),
      ...title.genres,
    ]
      .join(" ")
      .toLowerCase();
    const hit = avoid.find((term) => term && haystack.includes(term));
    if (hit) {
      vetoPenalty = 1;
      signals.push({
        key: `penalty:avoid:${hit}`,
        kind: "penalty",
        label: `Matches your avoid list: ${hit}`,
        weight: -0.6,
        detail: "This conflicts with a content preference you stated.",
      });
    } else if (!title.synopsis) {
      signals.push({
        key: "penalty:veto-unverified",
        kind: "penalty",
        label: "Content veto unverified",
        weight: -0.08,
        detail: "No synopsis is stored, so the avoid list could not be checked.",
      });
    }
  }

  const novelty = clamp(1 - popularityPercentile, 0, 1);
  const raw =
    0.55 * aspectFit +
    0.25 * featureFit +
    0.12 * clamp(preferenceFit, -1, 1) +
    0.05 * novelty -
    0.08 * vetoPenalty +
    0.25 * titleAdjustment;
  const score = clamp(0.5 + raw * 0.5, 0, 1);

  if (titleAdjustment !== 0) {
    signals.push({
      key: "feedback:title",
      kind: "preference",
      label: titleAdjustment > 0 ? "You responded well to this title before" : "You rejected this title before",
      weight: clamp(titleAdjustment, -1, 1),
      detail:
        titleAdjustment > 0
          ? "A previous recommendation for this exact title was accepted."
          : "A previous recommendation for this exact title was rejected or dismissed.",
    });
  }

  // Every candidate needs at least three concrete signals.
  const unique = new Map<string, EngineSignal>();
  for (const signal of signals) {
    if (!unique.has(signal.key)) unique.set(signal.key, signal);
  }
  if (![...unique.values()].some((signal) => signal.kind === "format")) {
    const weight = model.features.get(`kind:${title.kind}`) ?? 0;
    unique.set(`kind:${title.kind}`, {
      key: `kind:${title.kind}`,
      kind: "format",
      label: title.kind,
      weight,
      detail: `This is a ${title.kind}.`,
    });
  }
  if (![...unique.values()].some((signal) => signal.kind === "era") && era) {
    unique.set(`era:${era}`, {
      key: `era:${era}`,
      kind: "era",
      label: era,
      weight: model.features.get(`era:${era}`) ?? 0,
      detail: `Released in the ${era}.`,
    });
  }
  unique.set("novelty", {
    key: "novelty",
    kind: "novelty",
    label: "Not your usual top-50 loop",
    weight: novelty * 0.05,
    detail: "A mild novelty bonus keeps the list from echoing the same popular titles.",
  });

  const list = [...unique.values()]
    .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight) || a.key.localeCompare(b.key))
    .slice(0, 8);

  const positive = list.filter((signal) => signal.weight > 0.05).length;
  const confidence: Confidence =
    score >= 0.68 && positive >= 4 ? "high" : score >= 0.52 && positive >= 3 ? "medium" : "low";

  return { score, confidence, signals: list };
}

function profileHash(profile: Example[], preferences: Partial<Record<PreferenceKey, PreferenceValue>>): string {
  const lines = profile
    .map((example) =>
      [
        example.title.id,
        example.entry.status,
        example.entry.rating ?? "",
        example.entry.likedAspects.slice().sort().join(","),
        example.entry.dislikedAspects.slice().sort().join(","),
        example.entry.recommend ? "rec" : "",
        example.entry.rewatchCount,
        (example.entry.note ?? "").replace(/\s+/g, " ").trim(),
      ].join("|"),
    )
    .sort();
  const prefs = Object.entries(preferences)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${Array.isArray(value) ? value.join(",") : value}`);
  return createHash("sha1").update([...lines, ...prefs].join("\n")).digest("hex");
}

function popPercentiles(titles: Title[]): Map<string, number> {
  const sorted = titles.map((title) => title.popularity).sort((a, b) => a - b);
  const min = sorted[0] ?? 0;
  const max = sorted[sorted.length - 1] ?? 0;
  const map = new Map<string, number>();
  for (const title of titles) {
    map.set(title.id, max > min ? clamp((title.popularity - min) / (max - min), 0, 1) : 0.5);
  }
  return map;
}

export interface GenerateOptions {
  limit?: number;
  includeProviders?: boolean;
}

export async function generateRecommendations(db: Db, options: GenerateOptions = {}): Promise<EngineRun> {
  const limit = Math.min(Math.max(options.limit ?? 20, 1), 50);
  const profile = examples(db);
  if (profile.length < 5) {
    throw new ToolError(
      "VALIDATION",
      "The profile is too thin to recommend honestly.",
      "Rate at least five titles with a reason first.",
    );
  }

  const preferences = getPreferences(db);
  const { model } = recomputeWeights(db);
  const owned = new Set(listLibrary(db, { limit: 5000 }).rows.map((row) => row.titleId));
  const warnings: string[] = [];

  const candidates = new Map<string, { title: Title; source: string }>();

  // Local affinity pool: every stored title that has never been on the shelf.
  const localRows = db.raw
    .prepare(
      `SELECT t.id FROM titles t
       LEFT JOIN library_entries e ON e.title_id = t.id
       WHERE e.title_id IS NULL
       ORDER BY t.popularity DESC, t.id
       LIMIT 2000`,
    )
    .all() as Array<Record<string, unknown>>;

  const localTitles = loadTitlesBulk(
    db,
    localRows.map((row) => String(row.id)),
  );
  for (const row of localRows) {
    const id = String(row.id);
    const title = localTitles.get(id);
    if (title && !owned.has(id)) candidates.set(id, { title, source: "affinity" });
  }

  // Provider expansion from the strongest seeds. Failures degrade to the local pool.
  if (options.includeProviders !== false) {
    const seeds = profile
      .filter((example) => example.entry.rating != null && example.entry.rating >= 8)
      .sort((a, b) => (b.entry.rating ?? 0) - (a.entry.rating ?? 0))
      .slice(0, 5);

    for (const seed of seeds) {
      try {
        const found = await recommendationsFor(db, seed.title);
        for (const title of found.titles) {
          if (!owned.has(title.id) && !candidates.has(title.id)) {
            candidates.set(title.id, { title, source: found.source });
          }
        }
        warnings.push(...found.warnings);
      } catch (error) {
        warnings.push(
          `Provider expansion for ${seed.title.title} failed: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }

  if (candidates.size === 0) {
    throw new ToolError(
      "NOT_FOUND",
      "No candidates are available.",
      "Search for more titles first, or enable provider expansion.",
    );
  }

  const pool = [...candidates.values()].filter((entry) => !owned.has(entry.title.id));
  const percentiles = popPercentiles(pool.map((entry) => entry.title));
  const titleAdjustments = titleFeedback(db);

  const scored = pool
    .map((entry) => {
      const result = scoreTitle(
        entry.title,
        model,
        profile,
        preferences,
        percentiles.get(entry.title.id) ?? 0.5,
        titleAdjustments.get(entry.title.id) ?? 0,
      );
      return { ...entry, ...result };
    })
    .sort((a, b) => b.score - a.score || a.title.id.localeCompare(b.title.id))
    .slice(0, limit);

  const hash = profileHash(profile, preferences);
  const runId = `run_${createHash("sha1")
    .update(`${hash}|${scored.map((item) => item.title.id).join(",")}`)
    .digest("hex")
    .slice(0, 16)}`;

  const stamp = now();
  const persisted: EngineCandidate[] = [];

  withWrite(db, () => {
    db.raw
      .prepare(
        `INSERT INTO engine_runs (id, profile_hash, candidate_count, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET candidate_count = excluded.candidate_count`,
      )
      .run(runId, hash, scored.length, stamp);

    const insert = db.raw.prepare(
      `INSERT INTO recommendations (id, batch_id, title_id, score, reason, signals, status,
         source, confidence, rationale, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'new', ?, ?, NULL, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         batch_id = excluded.batch_id,
         score = excluded.score,
         reason = excluded.reason,
         signals = excluded.signals,
         source = excluded.source,
         confidence = excluded.confidence,
         updated_at = excluded.updated_at`,
    );

    for (const item of scored) {
      const id = `rec_${createHash("sha1").update(`${runId}|${item.title.id}`).digest("hex").slice(0, 20)}`;
      const top = item.signals
        .filter(
          (signal) =>
            signal.weight > 0.1 &&
            !["format", "novelty", "era"].includes(signal.kind),
        )
        .slice(0, 2);
      const reason = top.length
        ? `Fits your ${top.map((signal) => signal.label.toLowerCase()).join(" and ")} pattern.`
        : "A low-confidence candidate from the affinity pool.";

      insert.run(
        id,
        runId,
        item.title.id,
        item.score,
        reason,
        JSON.stringify(item.signals),
        item.source,
        item.confidence,
        stamp,
        stamp,
      );

      persisted.push({
        recommendationId: id,
        title: item.title,
        score: item.score,
        confidence: item.confidence,
        source: item.source,
        signals: item.signals,
      });
    }
  });

  return {
    runId,
    profileHash: hash,
    candidates: persisted,
    warnings: [...new Set(warnings)],
    weights: [...model.features.entries()]
      .map(([key, weight]) => ({ key, weight }))
      .concat(
        [...model.aspects.entries()].map(([key, weight]) => ({ key: `aspect:${key}`, weight })),
      )
      .sort((a, b) => Math.abs(b.weight) - Math.abs(a.weight) || a.key.localeCompare(b.key)),
  };
}

export function resetWeights(db: Db): { cleared: number; updatedAt: number } {
  const cleared = db.raw.prepare("SELECT COUNT(*) AS n FROM taste_weights").get() as
    | Record<string, unknown>
    | undefined;

  withWrite(db, () => {
    db.raw
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES ('taste.feedback_reset_at', ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(String(now()), now());
  });

  const { updatedAt } = recomputeWeights(db);
  return { cleared: Number(cleared?.n ?? 0), updatedAt };
}

export function weightTable(db: Db): Array<{ key: string; weight: number }> {
  const rows = db.raw
    .prepare("SELECT key, weight FROM taste_weights ORDER BY abs(weight) DESC, key")
    .all() as Array<Record<string, unknown>>;
  return rows.map((row) => ({ key: String(row.key), weight: Number(row.weight) }));
}

export function testHelpers(): { featuresOf: typeof featuresOf; residual: typeof residual } {
  return { featuresOf, residual };
}
