import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { ToolError, isSqliteBusy } from "./errors.js";

/** Bumped with the app's migration runner. The server never migrates; the app owns the schema. */
export const REQUIRED_SCHEMA = 5;

export interface Db {
  raw: DatabaseSync;
  path: string;
}

export function openDb(dbPath: string): Db {
  if (!fs.existsSync(dbPath)) {
    throw new ToolError(
      "NOT_FOUND",
      `No ReelMind database exists at ${dbPath}.`,
      "Open ReelMind once so it creates the database, or pass --db <path>.",
    );
  }

  const raw = new DatabaseSync(dbPath);
  raw.exec("PRAGMA journal_mode = WAL");
  raw.exec("PRAGMA synchronous = NORMAL");
  raw.exec("PRAGMA busy_timeout = 3000");
  raw.exec("PRAGMA foreign_keys = ON");

  let schema = 0;
  try {
    const row = raw.prepare("SELECT COUNT(*) AS n FROM schema_version").get() as
      | Record<string, unknown>
      | undefined;
    schema = Number(row?.n ?? 0);
  } catch {
    throw new ToolError(
      "DB_SCHEMA",
      "This file is not a ReelMind database: it has no schema_version table.",
      "Pass the database that ReelMind shows in Settings.",
    );
  }

  if (schema < REQUIRED_SCHEMA) {
    throw new ToolError(
      "DB_SCHEMA",
      `The database is at schema ${schema}, but this server needs ${REQUIRED_SCHEMA}.`,
      "Open ReelMind once to apply the pending migration, then start the server again.",
    );
  }

  return { raw, path: dbPath };
}

export function closeDb(db: Db): void {
  try {
    db.raw.close();
  } catch {
    // Closing twice during shutdown is harmless.
  }
}

const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms: number): void {
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

/**
 * Writes run in an immediate transaction and are retried when the app holds the
 * write lock. The busy timeout covers most contention; the retry covers the rest.
 */
export function withWrite<T>(db: Db, fn: () => T): T {
  let lastError: unknown;

  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      db.raw.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        db.raw.exec("COMMIT");
        return result;
      } catch (error) {
        try {
          db.raw.exec("ROLLBACK");
        } catch {
          // The transaction may already be gone.
        }
        throw error;
      }
    } catch (error) {
      lastError = error;
      if (!isSqliteBusy(error) || attempt === 3) throw error;
      sleepSync(80 * (attempt + 1));
    }
  }

  throw lastError;
}

export function now(): number {
  return Math.floor(Date.now() / 1000);
}
