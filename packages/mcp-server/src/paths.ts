import os from "node:os";
import path from "node:path";

const IDENTIFIER = "com.reelmind.app";

/**
 * The same path Tauri gives the app on each platform. `REELMIND_DB_PATH` is the
 * escape hatch for tests and for running a copy of the database.
 */
export function defaultDbPath(): string {
  const override = process.env.REELMIND_DB_PATH?.trim();
  if (override) return path.resolve(override);

  if (process.platform === "win32") {
    const appData = process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
    return path.join(appData, IDENTIFIER, "reelmind.db");
  }

  if (process.platform === "darwin") {
    return path.join(os.homedir(), "Library", "Application Support", IDENTIFIER, "reelmind.db");
  }

  const dataHome = process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share");
  return path.join(dataHome, IDENTIFIER, "reelmind.db");
}

export function migrationsDir(): string {
  // packages/mcp-server/src -> repository root -> src-tauri/migrations
  return path.resolve(import.meta.dirname, "..", "..", "..", "src-tauri", "migrations");
}
