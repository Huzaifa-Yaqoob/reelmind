import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const IDENTIFIER = "com.reelmind.client";
const LEGACY_IDENTIFIER = "com.reelmind.app";

export interface PathEnvironment {
  platform: NodeJS.Platform;
  home: string;
  env: Record<string, string | undefined>;
}

/**
 * The same path Tauri gives the app on each platform. Kept pure so the three
 * platforms can be tested without pretending to run on them.
 */
export function resolveDbPath(
  { platform, home, env }: PathEnvironment,
  identifier = IDENTIFIER,
): string {
  const override = env.REELMIND_DB_PATH?.trim();
  if (override) return path.resolve(override);

  if (platform === "win32") {
    const win = path.win32;
    const appData = env.APPDATA ?? win.join(home, "AppData", "Roaming");
    return win.join(appData, identifier, "reelmind.db");
  }

  if (platform === "darwin") {
    return path.join(home, "Library", "Application Support", identifier, "reelmind.db");
  }

  const dataHome = env.XDG_DATA_HOME ?? path.join(home, ".local", "share");
  return path.join(dataHome, identifier, "reelmind.db");
}

export function defaultDbPath(): string {
  const environment = {
    platform: process.platform,
    home: os.homedir(),
    env: process.env,
  };

  const primary = resolveDbPath(environment);
  if (fs.existsSync(primary)) return primary;

  // The pre-1.0 app used com.reelmind.app. Keep reading that file until the app
  // has opened once and copied it to the new identifier.
  const legacy = resolveDbPath(environment, LEGACY_IDENTIFIER);
  return fs.existsSync(legacy) ? legacy : primary;
}

export function migrationsDir(): string {
  // packages/mcp-server/src -> repository root -> src-tauri/migrations
  return path.resolve(import.meta.dirname, "..", "..", "..", "src-tauri", "migrations");
}
