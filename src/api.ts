import { invoke } from "@tauri-apps/api/core";

import type {
  CommitResult,
  DbInfo,
  ImportFormat,
  ImportPreview,
  KindFilter,
  LibraryEntry,
  LibraryEntryInput,
  LibraryFilter,
  LibraryItem,
  LibraryPage,
  ProviderStatus,
  Queue,
  Recommendation,
  RecommendationAction,
  RecommendationStatus,
  FeedbackReason,
  ResolveResult,
  SearchResponse,
  SettingsView,
  TasteSnapshot,
  Title,
  TransferSummary,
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

export function getLibraryEntry(titleId: string): Promise<LibraryItem | null> {
  return call<LibraryItem | null>("get_library_entry", { titleId });
}

export function saveLibraryEntry(entry: LibraryEntryInput): Promise<LibraryEntry> {
  return call<LibraryEntry>("save_library_entry", { entry });
}

export function removeLibraryEntry(titleId: string): Promise<boolean> {
  return call<boolean>("remove_library_entry", { titleId });
}

export function listLibrary(filter: LibraryFilter): Promise<LibraryPage> {
  return call<LibraryPage>("list_library", { filter });
}

export function getTasteVocabulary(): Promise<TasteSnapshot> {
  return call<TasteSnapshot>("get_taste_vocabulary");
}

export function previewImport(text: string, format: ImportFormat): Promise<ImportPreview> {
  return call<ImportPreview>("preview_import", { text, format });
}

export function getImportBatch(batchId: string): Promise<ImportPreview> {
  return call<ImportPreview>("get_import_batch", { batchId });
}

export function getLatestImportBatch(): Promise<ImportPreview | null> {
  return call<ImportPreview | null>("latest_import_batch");
}

export function assignImportRow(
  batchId: string,
  rowKey: string,
  titleId: string,
): Promise<ImportPreview> {
  return call<ImportPreview>("assign_import_row", { batchId, rowKey, titleId });
}

export function skipImportRow(
  batchId: string,
  rowKey: string,
  skipped: boolean,
): Promise<ImportPreview> {
  return call<ImportPreview>("skip_import_row", { batchId, rowKey, skipped });
}

export function resolveImport(batchId: string, limit?: number): Promise<ResolveResult> {
  return call<ResolveResult>("resolve_import", { batchId, limit: limit ?? null });
}

export function commitImport(batchId: string): Promise<CommitResult> {
  return call<CommitResult>("commit_import", { batchId });
}

export function listRecommendations(status?: RecommendationStatus, limit = 100): Promise<Recommendation[]> {
  return call<Recommendation[]>("list_recommendations", { status: status ?? null, limit });
}

export function getRecommendation(id: string): Promise<Recommendation> {
  return call<Recommendation>("get_recommendation", { id });
}

export function actOnRecommendation(
  id: string,
  action: RecommendationAction,
  reason?: FeedbackReason | null,
  note?: string | null,
): Promise<Recommendation> {
  return call<Recommendation>("act_on_recommendation", {
    id,
    action,
    reason: reason ?? null,
    note: note ?? null,
  });
}

export function getQueue(limit = 30): Promise<Queue> {
  return call<Queue>("get_queue", { limit });
}

export function getRelatedTitles(titleId: string, limit = 6): Promise<Title[]> {
  return call<Title[]>("get_related_titles", { titleId, limit });
}

export function exportData(): Promise<string> {
  return call<string>("export_data");
}

export function importData(data: string): Promise<TransferSummary> {
  return call<TransferSummary>("import_data", { data });
}
