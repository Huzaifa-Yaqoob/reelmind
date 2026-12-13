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
  tmdbSource?: "keychain" | "settings" | "environment";
  tmdbHint?: string;
  tmdbKeychainAvailable: boolean;
  dbPath: string;
}

export interface TransferSummary {
  titles: number;
  library: number;
  recommendations: number;
  feedback: number;
  preferences: number;
  backup: string;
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

export type LibraryStatus = "wishlist" | "watching" | "watched" | "dropped";

export type LibrarySort = "recent" | "title" | "rating" | "year" | "lastWatched";

export interface LibraryEntry {
  status: LibraryStatus;
  rating: number | null;
  recommend: boolean;
  rewatchCount: number;
  lastWatchedAt: string | null;
  note: string | null;
  likedAspects: string[];
  dislikedAspects: string[];
  vibeTags: string[];
  createdAt: number;
  updatedAt: number;
}

export interface LibraryItem {
  title: Title;
  entry: LibraryEntry;
}

export interface LibraryEntryInput {
  titleId: string;
  status: LibraryStatus;
  rating?: number | null;
  recommend: boolean;
  rewatchCount: number;
  lastWatchedAt?: string | null;
  note?: string | null;
  likedAspects: string[];
  dislikedAspects: string[];
  vibeTags: string[];
}

export interface LibraryRow {
  titleId: string;
  title: string;
  kind: TitleKind;
  year: number | null;
  posterUrl: string | null;
  genres: string[];
  status: LibraryStatus;
  rating: number | null;
  recommend: boolean;
  rewatchCount: number;
  lastWatchedAt: string | null;
  likedAspects: string[];
  dislikedAspects: string[];
  vibeTags: string[];
  note: string | null;
  updatedAt: number;
}

export interface LibraryCounts {
  total: number;
  wishlist: number;
  watching: number;
  watched: number;
  dropped: number;
  rated: number;
}

export interface LibraryFacets {
  genres: string[];
  yearMin: number | null;
  yearMax: number | null;
}

export interface LibraryPage {
  rows: LibraryRow[];
  counts: LibraryCounts;
  facets: LibraryFacets;
}

export interface LibraryFilter {
  kind?: TitleKind | null;
  status?: LibraryStatus | null;
  minRating?: number | null;
  maxRating?: number | null;
  rated?: boolean | null;
  genre?: string | null;
  yearFrom?: number | null;
  yearTo?: number | null;
  query?: string | null;
  sort?: LibrarySort;
}

export interface TasteSnapshot {
  total: number;
  rated: number;
  aspects: string[];
  statuses: LibraryStatus[];
  ratingMin: number;
  ratingMax: number;
  ratingStep: number;
  maxVibeTags: number;
}

export type ImportMatchMethod = "externalId" | "localTitle" | "manual" | "unmatched";
export type ImportDecision = "pending" | "accepted" | "skipped";
export type ImportSource = "json" | "csv";
export type ImportFormat = "auto" | "json" | "csv";

export interface ImportMatch {
  titleId: string;
  title: string;
  kind: TitleKind;
  year: number | null;
  posterUrl: string | null;
}

export interface ImportRow {
  key: string;
  title: string;
  kindHint: TitleKind | null;
  year: number | null;
  status: LibraryStatus;
  rating: number | null;
  recommend: boolean;
  note: string | null;
  likedAspects: string[];
  dislikedAspects: string[];
  vibeTags: string[];
  externalIds: ExternalIds;
  matched: ImportMatch | null;
  matchMethod: ImportMatchMethod;
  issue: string | null;
  decision: ImportDecision;
  raw: string;
}

export interface ImportCounts {
  total: number;
  matched: number;
  unmatched: number;
  needsAttention: number;
  skipped: number;
  accepted: number;
}

export interface ImportPreview {
  batchId: string;
  source: ImportSource;
  rows: ImportRow[];
  counts: ImportCounts;
  warnings: string[];
  committedAt: number | null;
}

export interface CommitResult {
  saved: number;
  heldRatings: number;
  remaining: number;
  messages: string[];
  preview: ImportPreview;
}

export interface ResolveResult {
  resolved: number;
  stillUnmatched: number;
  preview: ImportPreview;
}

export type RecommendationConfidence = "high" | "medium" | "low";
export type RecommendationStatus = "new" | "saved" | "dismissed" | "watched";
export type RecommendationAction = "save" | "watched" | "reject" | "dismiss";
export type FeedbackReason =
  | "too-slow"
  | "too-fast"
  | "wrong-mood"
  | "too-violent"
  | "not-my-genre"
  | "already-seen"
  | "other";

export interface RecommendationSignal {
  key: string;
  label?: string;
  weight?: number;
  kind?: string;
  detail?: string;
  evidence?: string[];
}

export interface Recommendation {
  id: string;
  batchId?: string;
  title: Title;
  score?: number;
  reason?: string;
  rationale?: string;
  signals: RecommendationSignal[];
  status: RecommendationStatus;
  source?: string;
  confidence?: RecommendationConfidence;
  feedbackCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface QueueItem {
  title: Title;
  score?: number;
  confidence?: RecommendationConfidence;
  source?: string;
  recommendationId?: string;
  status: string;
  reason?: string;
}

export interface Queue {
  items: QueueItem[];
  nextUp?: QueueItem;
}

export interface LiveChange {
  recommendationsChangedAt: number;
  libraryChangedAt: number;
  feedbackCount: number;
  recommendationCount: number;
  newRecommendations: number;
  at: number;
}
