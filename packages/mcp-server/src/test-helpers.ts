import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { openDb, type Db } from "./db.js";
import type { TitleKind } from "./model.js";
import { migrationsDir } from "./paths.js";

export interface SeedTitle {
  id: string;
  title: string;
  kind: TitleKind;
  year?: number;
  genres?: string[];
  popularity?: number;
  tmdb?: string;
  imdb?: string;
  anilist?: string;
  mal?: string;
}

/** Build a database from the exact SQL files the Tauri app applies. */
export function createTempDb(upToSchema = 4): Db {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reelmind-mcp-test-"));
  const file = path.join(dir, "reelmind.db");
  const raw = new DatabaseSync(file);

  raw.exec(
    "CREATE TABLE schema_version (version TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)",
  );

  const files = fs
    .readdirSync(migrationsDir())
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .slice(0, upToSchema);

  for (const name of files) {
    raw.exec(fs.readFileSync(path.join(migrationsDir(), name), "utf8"));
    raw
      .prepare("INSERT INTO schema_version (version, applied_at) VALUES (?, ?)")
      .run(name.replace(/\.sql$/, ""), Math.floor(Date.now() / 1000));
  }

  raw.close();
  return openDb(file);
}

export function removeTempDb(db: Db): void {
  const dir = path.dirname(db.path);
  try {
    db.raw.close();
  } catch {
    // already closed
  }
  fs.rmSync(dir, { recursive: true, force: true });
}

export function seedTitle(db: Db, input: SeedTitle): void {
  db.raw
    .prepare(
      `INSERT INTO titles (id, kind, title, year, genres, popularity, source, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.id,
      input.kind,
      input.title,
      input.year ?? null,
      JSON.stringify(input.genres ?? []),
      input.popularity ?? 0,
      input.id.split(":")[0] ?? "test",
      Math.floor(Date.now() / 1000),
    );

  const pairs: Array<[string, string | undefined]> = [
    ["tmdb", input.tmdb],
    ["imdb", input.imdb],
    ["anilist", input.anilist],
    ["mal", input.mal],
  ];

  for (const [provider, externalId] of pairs) {
    if (!externalId) continue;
    db.raw
      .prepare("INSERT INTO title_ids (provider, external_id, title_id) VALUES (?, ?, ?)")
      .run(provider, externalId, input.id);
  }
}
