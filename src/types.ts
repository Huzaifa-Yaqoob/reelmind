export type TitleKind = "movie" | "tv" | "anime";

export type KindFilter = TitleKind | "all";

export interface ExternalIds {
  tmdb?: string;
  imdb?: string;
  anilist?: string;
  mal?: string;
}

/** Mirrors the Rust `Title` struct. The only shape the UI is allowed to render. */
export interface Title {
  id: string;
  kind: TitleKind;
  title: string;
  originalTitle?: string;
  year?: number;
  synopsis?: string;
  genres: string[];
  runtimeMinutes?: number;
  episodeCount?: number;
  seasonCount?: number;
  posterUrl?: string;
  backdropUrl?: string;
  popularity: number;
  source: string;
  externalIds: ExternalIds;
}

export interface SearchResponse {
  hits: Title[];
  warnings: string[];
  cached: boolean;
}

export interface SettingsView {
  tmdbConfigured: boolean;
  tmdbSource?: "settings" | "environment";
  tmdbHint?: string;
  dbPath: string;
}

export interface ProviderStatus {
  ok: boolean;
  message: string;
}

export interface DbInfo {
  path: string;
  fileName: string;
  sizeBytes: number;
  titleCount: number;
  cacheRows: number;
  schemaVersion: number;
}
