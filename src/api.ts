import { invoke } from "@tauri-apps/api/core";

import type {
  DbInfo,
  KindFilter,
  ProviderStatus,
  SearchResponse,
  SettingsView,
  Title,
} from "./types";

/**
 * Every ReelMind feature lives in the Rust backend, so the browser-only preview
 * (`pnpm dev:web`) has nothing to talk to. Fail with a sentence a person can act on
 * instead of "cannot read properties of undefined".
 */
function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
    return Promise.reject(
      new Error(
        "ReelMind's backend is not running. Start the desktop app with `pnpm dev` — the browser preview only renders the interface.",
      ),
    );
  }
  return invoke<T>(command, args);
}

export function searchTitles(query: string, kind: KindFilter): Promise<SearchResponse> {
  return call<SearchResponse>("search_titles", {
    query,
    kind: kind === "all" ? null : kind,
  });
}

export function getTitle(id: string): Promise<Title> {
  return call<Title>("get_title", { id });
}

export function getSettings(): Promise<SettingsView> {
  return call<SettingsView>("get_settings");
}

export function setTmdbKey(key: string): Promise<SettingsView> {
  return call<SettingsView>("set_tmdb_key", { key });
}

export function clearTmdbKey(): Promise<SettingsView> {
  return call<SettingsView>("clear_tmdb_key");
}

export function testTmdb(): Promise<ProviderStatus> {
  return call<ProviderStatus>("test_tmdb");
}

export function getDbInfo(): Promise<DbInfo> {
  return call<DbInfo>("get_db_info");
}

export function openExternal(url: string): Promise<void> {
  return call<void>("open_external", { url });
}
