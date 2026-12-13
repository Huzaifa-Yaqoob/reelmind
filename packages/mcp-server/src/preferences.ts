import type { Db } from "./db.js";
import { now, withWrite } from "./db.js";
import { ToolError } from "./errors.js";

/**
 * Global taste preferences live in the app's generic `settings` table under a
 * reserved `taste.` prefix. No new table, no schema change, and the app ignores
 * keys it does not know.
 */
export const PREFERENCE_KEYS = [
  "dubSub",
  "pacing",
  "sequels",
  "filler",
  "eras",
  "studios",
  "formats",
  "avoid",
  "notes",
] as const;

export type PreferenceKey = (typeof PREFERENCE_KEYS)[number];

const STORED: Record<PreferenceKey, string> = {
  dubSub: "taste.dub_sub",
  pacing: "taste.pacing",
  sequels: "taste.sequels",
  filler: "taste.filler",
  eras: "taste.eras",
  studios: "taste.studios",
  formats: "taste.formats",
  avoid: "taste.avoid",
  notes: "taste.notes",
};

const ENUMS: Partial<Record<PreferenceKey, string[]>> = {
  dubSub: ["sub", "dub", "either"],
  pacing: ["slow-ok", "fast-only"],
  sequels: ["yes", "case-by-case", "no"],
  filler: ["skip", "ok"],
  eras: ["pre-1980", "1980s", "1990s", "2000s", "2010s", "2020s"],
  formats: ["film", "series", "anime", "short", "long"],
};

const LISTS: PreferenceKey[] = ["eras", "studios", "formats", "avoid"];

export type PreferenceValue = string | string[];

function cleanList(key: PreferenceKey, values: string[]): string[] {
  const allowed = ENUMS[key];
  const out: string[] = [];

  for (const raw of values) {
    const value = raw.trim().toLowerCase();
    if (!value) continue;
    if (allowed && !allowed.includes(value)) {
      throw new ToolError(
        "VALIDATION",
        `'${value}' is not a valid ${key} value.`,
        `Use one of: ${allowed.join(", ")}.`,
      );
    }
    if (!out.includes(value)) out.push(value);
  }

  if (out.length > 20) {
    throw new ToolError("VALIDATION", `Keep at most 20 values for ${key}.`);
  }

  return out;
}

export function cleanPreference(key: PreferenceKey, value: PreferenceValue): PreferenceValue {
  if (LISTS.includes(key)) {
    if (!Array.isArray(value)) {
      throw new ToolError("VALIDATION", `${key} takes an array of strings.`);
    }
    return cleanList(key, value);
  }

  if (Array.isArray(value)) {
    throw new ToolError("VALIDATION", `${key} takes one string, not an array.`);
  }

  const trimmed = value.trim().toLowerCase();

  if (key === "notes") {
    if (value.length > 2000) {
      throw new ToolError("VALIDATION", "Taste notes can be at most 2000 characters.");
    }
    return value.trim();
  }

  const allowed = ENUMS[key];
  if (!allowed) return trimmed;

  if (!allowed.includes(trimmed)) {
    throw new ToolError(
      "VALIDATION",
      `'${trimmed}' is not a valid ${key} value.`,
      `Use one of: ${allowed.join(", ")}.`,
    );
  }

  return trimmed;
}

export function setPreference(db: Db, key: PreferenceKey, value: PreferenceValue): PreferenceValue {
  const cleaned = cleanPreference(key, value);
  const stored = STORED[key];

  withWrite(db, () => {
    db.raw
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(stored, JSON.stringify(cleaned), now());
  });

  return cleaned;
}

export function getPreferences(db: Db): Partial<Record<PreferenceKey, PreferenceValue>> {
  const rows = db.raw
    .prepare("SELECT key, value FROM settings WHERE key LIKE 'taste.%'")
    .all() as Array<Record<string, unknown>>;

  const reverse = new Map(Object.entries(STORED).map(([key, stored]) => [stored, key as PreferenceKey]));
  const out: Partial<Record<PreferenceKey, PreferenceValue>> = {};

  for (const row of rows) {
    const key = reverse.get(String(row.key));
    if (!key) continue;
    try {
      const parsed: unknown = JSON.parse(String(row.value));
      if (typeof parsed === "string") out[key] = parsed;
      else if (Array.isArray(parsed)) {
        out[key] = parsed.filter((item): item is string => typeof item === "string");
      }
    } catch {
      // A hand-edited setting should not break the profile.
      out[key] = String(row.value);
    }
  }

  return out;
}
