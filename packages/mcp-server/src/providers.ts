import type { Db } from "./db.js";
import { now, withWrite } from "./db.js";
import { ToolError } from "./errors.js";
import { keychainKey } from "./keychain.js";
import type { ExternalIds, Title, TitleKind } from "./model.js";

const TMDB_API = "https://api.themoviedb.org/3";
const POSTER_BASE = "https://image.tmdb.org/t/p/w500";
const BACKDROP_BASE = "https://image.tmdb.org/t/p/w1280";
const ANILIST_ENDPOINT = "https://graphql.anilist.co";

const SEARCH_TTL_SECONDS = 6 * 60 * 60;
const DETAIL_TTL_SECONDS = 24 * 60 * 60;
const HTTP_TIMEOUT_MS = 8000;

const GENRES = new Map<number, string>([
  [28, "Action"],
  [12, "Adventure"],
  [16, "Animation"],
  [35, "Comedy"],
  [80, "Crime"],
  [99, "Documentary"],
  [18, "Drama"],
  [10751, "Family"],
  [14, "Fantasy"],
  [36, "History"],
  [27, "Horror"],
  [10402, "Music"],
  [9648, "Mystery"],
  [10749, "Romance"],
  [878, "Science Fiction"],
  [10770, "TV Movie"],
  [53, "Thriller"],
  [10752, "War"],
  [37, "Western"],
  [10759, "Action & Adventure"],
  [10762, "Kids"],
  [10763, "News"],
  [10764, "Reality"],
  [10765, "Sci-Fi & Fantasy"],
  [10766, "Soap"],
  [10767, "Talk"],
  [10768, "War & Politics"],
]);

const ANILIST_FIELDS = `
  id
  idMal
  title { romaji english native }
  seasonYear
  startDate { year }
  description(asHtml: false)
  genres
  episodes
  duration
  coverImage { extraLarge large }
  bannerImage
  popularity
  studios { edges { isMain node { name } } }
  tags { name rank isMediaSpoiler }
`;

export interface SearchResult {
  hits: Title[];
  warnings: string[];
  cached: boolean;
}

interface TmdbMultiItem {
  id: number;
  media_type?: string;
  title?: string | null;
  name?: string | null;
  original_title?: string | null;
  original_name?: string | null;
  release_date?: string | null;
  first_air_date?: string | null;
  overview?: string | null;
  poster_path?: string | null;
  backdrop_path?: string | null;
  popularity?: number | null;
  genre_ids?: number[] | null;
}

interface TmdbGenre {
  id: number;
}

interface TmdbNamed {
  name: string;
}

interface TmdbMovieKeywords {
  keywords?: TmdbNamed[];
}

interface TmdbTvKeywords {
  results?: TmdbNamed[];
}

interface TmdbCredits {
  crew?: Array<{ name: string; job?: string }>;
}

interface TmdbExternalIds {
  imdb_id?: string | null;
}

interface TmdbMovieDetail {
  id: number;
  title?: string | null;
  original_title?: string | null;
  release_date?: string | null;
  overview?: string | null;
  poster_path?: string | null;
  backdrop_path?: string | null;
  popularity?: number | null;
  runtime?: number | null;
  genres?: TmdbGenre[] | null;
  production_companies?: TmdbNamed[] | null;
  keywords?: TmdbMovieKeywords | null;
  credits?: TmdbCredits | null;
  imdb_id?: string | null;
  external_ids?: TmdbExternalIds | null;
}

interface TmdbTvDetail {
  id: number;
  name?: string | null;
  original_name?: string | null;
  first_air_date?: string | null;
  overview?: string | null;
  poster_path?: string | null;
  backdrop_path?: string | null;
  popularity?: number | null;
  number_of_episodes?: number | null;
  number_of_seasons?: number | null;
  episode_run_time?: number[] | null;
  genres?: TmdbGenre[] | null;
  production_companies?: TmdbNamed[] | null;
  keywords?: TmdbTvKeywords | null;
  created_by?: TmdbNamed[] | null;
  external_ids?: TmdbExternalIds | null;
}

interface AniListMedia {
  id: number;
  idMal?: number | null;
  title?: { romaji?: string | null; english?: string | null; native?: string | null } | null;
  seasonYear?: number | null;
  startDate?: { year?: number | null } | null;
  description?: string | null;
  genres?: string[] | null;
  episodes?: number | null;
  duration?: number | null;
  coverImage?: { extraLarge?: string | null; large?: string | null } | null;
  bannerImage?: string | null;
  popularity?: number | null;
  studios?: { edges?: Array<{ isMain?: boolean; node?: { name?: string } }> } | null;
  tags?: Array<{ name?: string; rank?: number | null; isMediaSpoiler?: boolean | null }> | null;
}

export function tmdbKey(
  db: Db,
  readKeychain: () => string | null = keychainKey,
): string | null {
  const fromKeychain = readKeychain();
  if (fromKeychain?.trim()) return fromKeychain.trim();

  const stored = db.raw
    .prepare("SELECT value FROM settings WHERE key = 'tmdb_api_key'")
    .get() as Record<string, unknown> | undefined;
  const fromDb = stored ? String(stored.value).trim() : "";
  if (fromDb) return fromDb;

  const fromEnv = process.env.REELMIND_TMDB_KEY?.trim() || process.env.TMDB_API_KEY?.trim();
  return fromEnv || null;
}

function isBearer(token: string): boolean {
  return token.includes(".");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function summarizeBody(body: string): string {
  try {
    const parsed = JSON.parse(body) as {
      status_message?: string;
      errors?: Array<{ message?: string }>;
      message?: string;
    };
    return (
      parsed.status_message ??
      parsed.errors?.[0]?.message ??
      parsed.message ??
      body.slice(0, 200)
    );
  } catch {
    return body.split(/\s+/).join(" ").slice(0, 200);
  }
}

async function requestJson(
  provider: "TMDB" | "AniList",
  url: string,
  init: RequestInit,
): Promise<unknown> {
  let lastMessage = "the request failed twice";

  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt > 0) await sleep(400);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);

    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      const body = await response.text();

      if (response.ok) {
        try {
          return JSON.parse(body) as unknown;
        } catch {
          throw new ToolError("PROVIDER", `${provider} returned a response ReelMind could not read.`);
        }
      }

      if (response.status === 401 || response.status === 403) {
        throw new ToolError(
          "PROVIDER",
          `${provider} rejected the API key.`,
          provider === "TMDB" ? "Check the key in ReelMind Settings, or set REELMIND_TMDB_KEY." : undefined,
        );
      }

      if (response.status === 429 || response.status >= 500) {
        lastMessage = `${provider} returned ${response.status}: ${summarizeBody(body)}`;
        continue;
      }

      throw new ToolError(
        "PROVIDER",
        `${provider} returned ${response.status}: ${summarizeBody(body)}`,
      );
    } catch (error) {
      if (error instanceof ToolError) throw error;
      lastMessage =
        error instanceof Error && error.name === "AbortError"
          ? `${provider} took too long to respond.`
          : `${provider} could not be reached: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      clearTimeout(timer);
    }
  }

  throw new ToolError("PROVIDER", lastMessage, "Retry later or check the network.", true);
}

async function tmdbGet(db: Db, path: string, params: Record<string, string>): Promise<unknown> {
  const key = tmdbKey(db);
  if (!key) {
    throw new ToolError(
      "PROVIDER",
      "TMDB is not configured.",
      "Add a TMDB key in ReelMind Settings, or set REELMIND_TMDB_KEY.",
    );
  }

  const url = new URL(`${TMDB_API}${path}`);
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);

  const headers: Record<string, string> = { accept: "application/json" };
  if (isBearer(key)) headers.authorization = `Bearer ${key}`;
  else url.searchParams.set("api_key", key);

  return requestJson("TMDB", url.toString(), { headers });
}

async function anilistPost(
  query: string,
  variables: Record<string, unknown>,
): Promise<unknown> {
  const body = await requestJson("AniList", ANILIST_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ query, variables }),
  });

  const envelope = body as {
    data?: unknown;
    errors?: Array<{ message?: string }>;
  };
  if (envelope.errors?.length) {
    throw new ToolError("PROVIDER", `AniList returned an error: ${envelope.errors[0]?.message ?? "unknown"}`);
  }
  if (envelope.data == null) {
    throw new ToolError("PROVIDER", "AniList returned an empty response.");
  }
  return envelope.data;
}

function yearFrom(date: string | null | undefined): number | undefined {
  const value = date?.slice(0, 4);
  if (!value) return undefined;
  const year = Number(value);
  return Number.isFinite(year) && year > 1800 ? year : undefined;
}

function absolute(path: string | null | undefined, base: string): string | undefined {
  return path ? `${base}${path}` : undefined;
}

function nonEmpty(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function tmdbGenres(ids: number[] | null | undefined): string[] {
  return (ids ?? []).map((id) => GENRES.get(id)).filter((name): name is string => Boolean(name));
}

function mapTmdbSearchItem(item: TmdbMultiItem): Title | null {
  const kind: TitleKind | null =
    item.media_type === "movie" ? "movie" : item.media_type === "tv" ? "tv" : null;
  if (!kind) return null;

  const name = nonEmpty(kind === "movie" ? item.title : item.name);
  if (!name) return null;

  const title: Title = {
    id: `tmdb:${kind}:${item.id}`,
    kind,
    title: name,
    genres: tmdbGenres(item.genre_ids),
    popularity: item.popularity ?? 0,
    source: "tmdb",
    externalIds: { tmdb: String(item.id) },
  };

  const original = nonEmpty(kind === "movie" ? item.original_title : item.original_name);
  if (original) title.originalTitle = original;
  const year = yearFrom(kind === "movie" ? item.release_date : item.first_air_date);
  if (year) title.year = year;
  const synopsis = nonEmpty(item.overview);
  if (synopsis) title.synopsis = synopsis;
  const poster = absolute(item.poster_path, POSTER_BASE);
  if (poster) title.posterUrl = poster;
  const backdrop = absolute(item.backdrop_path, BACKDROP_BASE);
  if (backdrop) title.backdropUrl = backdrop;

  return title;
}

function mapTmdbMovie(item: TmdbMovieDetail): Title {
  const name = nonEmpty(item.title);
  if (!name) throw new ToolError("PROVIDER", "TMDB returned a film without a title.");

  const title: Title = {
    id: `tmdb:movie:${item.id}`,
    kind: "movie",
    title: name,
    genres: (item.genres ?? [])
      .map((genre) => GENRES.get(genre.id))
      .filter((value): value is string => Boolean(value)),
    popularity: item.popularity ?? 0,
    source: "tmdb",
    externalIds: { tmdb: String(item.id) },
  };

  title.studios = (item.production_companies ?? [])
    .map((company) => company.name)
    .filter(Boolean)
    .slice(0, 3);
  title.keywords = (item.keywords?.keywords ?? [])
    .map((keyword) => keyword.name.toLowerCase())
    .filter(Boolean)
    .slice(0, 12);
  title.people = (item.credits?.crew ?? [])
    .filter((member) => member.job === "Director")
    .map((member) => member.name)
    .filter(Boolean)
    .slice(0, 3);

  const original = nonEmpty(item.original_title);
  if (original) title.originalTitle = original;
  const year = yearFrom(item.release_date);
  if (year) title.year = year;
  const synopsis = nonEmpty(item.overview);
  if (synopsis) title.synopsis = synopsis;
  const poster = absolute(item.poster_path, POSTER_BASE);
  if (poster) title.posterUrl = poster;
  const backdrop = absolute(item.backdrop_path, BACKDROP_BASE);
  if (backdrop) title.backdropUrl = backdrop;
  if (item.runtime && item.runtime > 0) title.runtimeMinutes = item.runtime;

  const imdb = nonEmpty(item.external_ids?.imdb_id ?? item.imdb_id);
  if (imdb) title.externalIds.imdb = imdb;

  return title;
}

function mapTmdbTv(item: TmdbTvDetail): Title {
  const name = nonEmpty(item.name);
  if (!name) throw new ToolError("PROVIDER", "TMDB returned a series without a name.");

  const title: Title = {
    id: `tmdb:tv:${item.id}`,
    kind: "tv",
    title: name,
    genres: (item.genres ?? [])
      .map((genre) => GENRES.get(genre.id))
      .filter((value): value is string => Boolean(value)),
    popularity: item.popularity ?? 0,
    source: "tmdb",
    externalIds: { tmdb: String(item.id) },
  };

  title.studios = (item.production_companies ?? [])
    .map((company) => company.name)
    .filter(Boolean)
    .slice(0, 3);
  title.keywords = (item.keywords?.results ?? [])
    .map((keyword) => keyword.name.toLowerCase())
    .filter(Boolean)
    .slice(0, 12);
  title.people = (item.created_by ?? [])
    .map((creator) => creator.name)
    .filter(Boolean)
    .slice(0, 3);

  const original = nonEmpty(item.original_name);
  if (original) title.originalTitle = original;
  const year = yearFrom(item.first_air_date);
  if (year) title.year = year;
  const synopsis = nonEmpty(item.overview);
  if (synopsis) title.synopsis = synopsis;
  const poster = absolute(item.poster_path, POSTER_BASE);
  if (poster) title.posterUrl = poster;
  const backdrop = absolute(item.backdrop_path, BACKDROP_BASE);
  if (backdrop) title.backdropUrl = backdrop;
  if (item.number_of_episodes && item.number_of_episodes > 0) {
    title.episodeCount = item.number_of_episodes;
  }
  if (item.number_of_seasons && item.number_of_seasons > 0) {
    title.seasonCount = item.number_of_seasons;
  }
  const runtime = item.episode_run_time?.find((minutes) => minutes > 0);
  if (runtime) title.runtimeMinutes = runtime;

  const imdb = nonEmpty(item.external_ids?.imdb_id);
  if (imdb) title.externalIds.imdb = imdb;

  return title;
}

function decodeEntities(input: string): string {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    hellip: "…",
    mdash: "—",
    ndash: "–",
    rsquo: "’",
    lsquo: "‘",
    ldquo: "“",
    rdquo: "”",
  };

  return input.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    const key = entity.toLowerCase();
    if (named[key]) return named[key];

    if (key.startsWith("#x")) {
      const code = Number.parseInt(key.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (key.startsWith("#")) {
      const code = Number.parseInt(key.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return match;
  });
}

export function cleanAniListDescription(raw: string | null | undefined): string {
  if (!raw) return "";
  const withoutTags = raw.replace(/<[^>]*>/g, " ");
  const withoutSpoilers = withoutTags.replace(/~!/g, "").replace(/!~/g, "");
  return decodeEntities(withoutSpoilers).split(/\s+/).filter(Boolean).join(" ");
}

function mapAniList(item: AniListMedia): Title {
  const romaji = nonEmpty(item.title?.romaji);
  const english = nonEmpty(item.title?.english);
  const native = nonEmpty(item.title?.native);
  const name = english ?? romaji ?? native;
  if (!name) throw new ToolError("PROVIDER", "AniList returned an anime without a title.");

  const title: Title = {
    id: `anilist:anime:${item.id}`,
    kind: "anime",
    title: name,
    genres: item.genres ?? [],
    popularity: item.popularity ?? 0,
    source: "anilist",
    externalIds: { anilist: String(item.id), ...(item.idMal ? { mal: String(item.idMal) } : {}) },
  };

  title.studios = (item.studios?.edges ?? [])
    .filter((edge) => edge.isMain)
    .map((edge) => edge.node?.name)
    .filter((value): value is string => Boolean(value))
    .slice(0, 3);
  title.keywords = (item.tags ?? [])
    .filter((tag) => (tag.rank ?? 0) >= 60 && !tag.isMediaSpoiler)
    .map((tag) => tag.name?.toLowerCase())
    .filter((value): value is string => Boolean(value))
    .slice(0, 12);

  if (native ?? romaji) title.originalTitle = native ?? romaji;
  const year = item.seasonYear ?? item.startDate?.year ?? undefined;
  if (year) title.year = year;
  const synopsis = cleanAniListDescription(item.description);
  if (synopsis) title.synopsis = synopsis;
  const poster = item.coverImage?.extraLarge ?? item.coverImage?.large;
  if (poster) title.posterUrl = poster;
  if (item.bannerImage) title.backdropUrl = item.bannerImage;
  if (item.episodes && item.episodes > 0) title.episodeCount = item.episodes;
  if (item.duration && item.duration > 0) title.runtimeMinutes = item.duration;

  return title;
}

export async function searchTmdb(db: Db, query: string): Promise<Title[]> {
  const body = (await tmdbGet(db, "/search/multi", {
    query,
    include_adult: "false",
    language: "en-US",
    page: "1",
  })) as { results?: TmdbMultiItem[] };

  return (body.results ?? []).map(mapTmdbSearchItem).filter((title): title is Title => title !== null);
}

export async function searchAniList(query: string): Promise<Title[]> {
  const data = (await anilistPost(
    `query ($search: String!, $perPage: Int!) {
       Page(page: 1, perPage: $perPage) {
         media(search: $search, type: ANIME, sort: SEARCH_MATCH, isAdult: false) {
           ${ANILIST_FIELDS}
         }
       }
     }`,
    { search: query, perPage: 24 },
  )) as { Page?: { media?: AniListMedia[] } };

  return (data.Page?.media ?? []).map(mapAniList);
}

export async function detailTmdb(db: Db, kind: TitleKind, externalId: string): Promise<Title> {
  if (kind === "movie") {
    const body = (await tmdbGet(db, `/movie/${encodeURIComponent(externalId)}`, {
      language: "en-US",
      append_to_response: "external_ids,keywords,credits",
    })) as TmdbMovieDetail;
    return mapTmdbMovie(body);
  }

  if (kind === "tv") {
    const body = (await tmdbGet(db, `/tv/${encodeURIComponent(externalId)}`, {
      language: "en-US",
      append_to_response: "external_ids,keywords,credits",
    })) as TmdbTvDetail;
    return mapTmdbTv(body);
  }

  throw new ToolError("VALIDATION", "TMDB only stores films and series, not anime.");
}

export async function detailAniList(externalId: string): Promise<Title> {
  const id = Number(externalId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new ToolError("VALIDATION", `'${externalId}' is not an AniList id.`);
  }

  const data = (await anilistPost(
    `query ($id: Int!) { Media(id: $id, type: ANIME) { ${ANILIST_FIELDS} } }`,
    { id },
  )) as { Media?: AniListMedia };

  if (!data.Media) throw new ToolError("NOT_FOUND", `AniList has no anime with id ${id}.`);
  return mapAniList(data.Media);
}

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function dedupeKey(title: Title): string {
  const family = title.kind === "movie" ? "film" : "series";
  return `${family}|${normalize(title.title)}|${title.year ?? 0}`;
}

interface Ranked {
  score: number;
  title: Title;
}

/** Same rules as the Rust merge: normalize popularity per provider, anime wins a TV tie. */
export function mergeProviderResults(groups: Array<{ titles: Title[] }>): Title[] {
  const ranked: Ranked[] = [];

  for (const group of groups) {
    const max = group.titles.reduce((value, title) => Math.max(value, title.popularity), 0);
    for (const title of group.titles) {
      ranked.push({ score: max > 0 ? title.popularity / max : 0, title });
    }
  }

  const out: Ranked[] = [];
  const byKey = new Map<string, number>();
  const byImdb = new Map<string, number>();

  for (const item of ranked) {
    const key = dedupeKey(item.title);
    const imdb = item.title.externalIds.imdb;
    const existing = byKey.get(key) ?? (imdb ? byImdb.get(imdb) : undefined);

    if (existing != null) {
      const current = out[existing]!;
      const candidateAnime = item.title.kind === "anime";
      const currentAnime = current.title.kind === "anime";
      const replace =
        (candidateAnime && !currentAnime) ||
        (!(currentAnime && !candidateAnime) && item.score > current.score + Number.EPSILON);

      if (replace) {
        out[existing] = item;
        if (imdb) byImdb.set(imdb, existing);
        byKey.set(key, existing);
      }
    } else {
      const index = out.length;
      out.push(item);
      byKey.set(key, index);
      if (imdb) byImdb.set(imdb, index);
    }
  }

  return out
    .sort(
      (a, b) =>
        b.score - a.score ||
        (b.title.year ?? 0) - (a.title.year ?? 0),
    )
    .map((item) => item.title);
}

export function upsertTitles(db: Db, titles: Title[]): void {
  if (titles.length === 0) return;

  withWrite(db, () => {
    const insertTitle = db.raw.prepare(
      `INSERT INTO titles (
         id, kind, title, original_title, year, synopsis, genres, studios, keywords, people,
         runtime_minutes, episode_count, season_count, poster_url, backdrop_url, popularity,
         source, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         kind = excluded.kind,
         title = excluded.title,
         original_title = excluded.original_title,
         year = coalesce(excluded.year, titles.year),
         synopsis = coalesce(excluded.synopsis, titles.synopsis),
         genres = CASE WHEN excluded.genres = '[]' THEN titles.genres ELSE excluded.genres END,
         studios = CASE WHEN excluded.studios = '[]' THEN titles.studios ELSE excluded.studios END,
         keywords = CASE WHEN excluded.keywords = '[]' THEN titles.keywords ELSE excluded.keywords END,
         people = CASE WHEN excluded.people = '[]' THEN titles.people ELSE excluded.people END,
         runtime_minutes = coalesce(excluded.runtime_minutes, titles.runtime_minutes),
         episode_count = coalesce(excluded.episode_count, titles.episode_count),
         season_count = coalesce(excluded.season_count, titles.season_count),
         poster_url = coalesce(excluded.poster_url, titles.poster_url),
         backdrop_url = coalesce(excluded.backdrop_url, titles.backdrop_url),
         popularity = excluded.popularity,
         source = excluded.source,
         updated_at = excluded.updated_at`,
    );

    const insertId = db.raw.prepare(
      `INSERT INTO title_ids (provider, external_id, title_id) VALUES (?, ?, ?)
       ON CONFLICT (provider, external_id) DO UPDATE SET title_id = excluded.title_id`,
    );

    const stamp = now();
    for (const title of titles) {
      insertTitle.run(
        title.id,
        title.kind,
        title.title,
        title.originalTitle ?? null,
        title.year ?? null,
        title.synopsis ?? null,
        JSON.stringify(title.genres),
        JSON.stringify(title.studios ?? []),
        JSON.stringify(title.keywords ?? []),
        JSON.stringify(title.people ?? []),
        title.runtimeMinutes ?? null,
        title.episodeCount ?? null,
        title.seasonCount ?? null,
        title.posterUrl ?? null,
        title.backdropUrl ?? null,
        title.popularity,
        title.source,
        stamp,
      );

      const ids: ExternalIds = title.externalIds;
      if (ids.tmdb) insertId.run("tmdb", ids.tmdb, title.id);
      if (ids.imdb) insertId.run("imdb", ids.imdb, title.id);
      if (ids.anilist) insertId.run("anilist", ids.anilist, title.id);
      if (ids.mal) insertId.run("mal", ids.mal, title.id);
    }
  });
}

function cacheKey(query: string, kind?: TitleKind, flavor = "full"): string {
  return `v2|${query.toLowerCase()}|${kind ?? "all"}|${flavor}`;
}

function readMergedCache(db: Db, key: string): Title[] | null {
  const row = db.raw
    .prepare(
      "SELECT body, expires_at FROM provider_cache WHERE provider = 'merged' AND cache_key = ?",
    )
    .get(key) as Record<string, unknown> | undefined;

  if (!row || Number(row.expires_at) <= now()) return null;

  try {
    const parsed: unknown = JSON.parse(String(row.body));
    return Array.isArray(parsed) ? (parsed as Title[]) : null;
  } catch {
    return null;
  }
}

function writeMergedCache(db: Db, key: string, hits: Title[]): void {
  const stamp = now();
  withWrite(db, () => {
    db.raw
      .prepare(
        `INSERT INTO provider_cache (provider, cache_key, body, fetched_at, expires_at)
         VALUES ('merged', ?, ?, ?, ?)
         ON CONFLICT (provider, cache_key) DO UPDATE SET
           body = excluded.body, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`,
      )
      .run(key, JSON.stringify(hits), stamp, stamp + SEARCH_TTL_SECONDS);
  });
}

function keepKind(hits: Title[], kind?: TitleKind): Title[] {
  return kind ? hits.filter((title) => title.kind === kind) : hits;
}

export async function searchMetadata(
  db: Db,
  query: string,
  kind?: TitleKind,
  limit = 10,
): Promise<SearchResult> {
  const trimmed = query.trim();
  if (trimmed.length < 2) {
    throw new ToolError("VALIDATION", "Type at least two characters to search.");
  }

  const flavor = tmdbKey(db) ? "full" : "anime-only";
  const key = cacheKey(trimmed, kind, flavor);
  const cached = readMergedCache(db, key);
  if (cached) {
    return { hits: cached.slice(0, limit), warnings: [], cached: true };
  }

  const warnings: string[] = [];
  const groups: Array<{ titles: Title[] }> = [];

  const wantTmdb = kind !== "anime" && Boolean(tmdbKey(db));
  const wantAniList = kind !== "movie" && kind !== "tv";

  if (kind !== "anime" && !tmdbKey(db)) {
    warnings.push(
      "TMDB is not configured, so films and series were skipped. Add a key in ReelMind Settings.",
    );
  }

  const tasks: Array<Promise<void>> = [];

  if (wantTmdb) {
    tasks.push(
      searchTmdb(db, trimmed)
        .then((titles) => {
          if (titles.length) groups.push({ titles });
        })
        .catch((error: unknown) => {
          warnings.push(error instanceof Error ? error.message : String(error));
        }),
    );
  }

  if (wantAniList) {
    tasks.push(
      searchAniList(trimmed)
        .then((titles) => {
          if (titles.length) groups.push({ titles });
        })
        .catch((error: unknown) => {
          warnings.push(error instanceof Error ? error.message : String(error));
        }),
    );
  }

  await Promise.all(tasks);

  const merged = keepKind(mergeProviderResults(groups), kind);
  if (merged.length === 0 && warnings.length === 0) {
    warnings.push(`Nothing matched '${trimmed}'.`);
  }

  if (merged.length > 0) {
    upsertTitles(db, merged);
    writeMergedCache(db, key, merged);
  }

  return { hits: merged.slice(0, limit), warnings, cached: false };
}

function enrichedAt(db: Db, titleId: string): number | null {
  const row = db.raw
    .prepare("SELECT enriched_at FROM titles WHERE id = ?")
    .get(titleId) as Record<string, unknown> | undefined;
  return row?.enriched_at == null ? null : Number(row.enriched_at);
}

function markEnriched(db: Db, titleId: string): void {
  withWrite(db, () => {
    db.raw.prepare("UPDATE titles SET enriched_at = ? WHERE id = ?").run(now(), titleId);
  });
}

export interface ProviderRecommendations {
  source: string;
  titles: Title[];
  warnings: string[];
}

async function tmdbRecommendations(
  db: Db,
  kind: TitleKind,
  externalId: string,
): Promise<ProviderRecommendations> {
  if (!tmdbKey(db)) {
    return {
      source: "tmdb_recommendations",
      titles: [],
      warnings: ["TMDB is not configured, so provider expansion was skipped."],
    };
  }

  const pathKind = kind === "movie" ? "movie" : "tv";
  const base = `/${pathKind}/${encodeURIComponent(externalId)}`;
  const warnings: string[] = [];
  const found: Title[] = [];

  for (const [endpoint, source] of [
    [`${base}/recommendations`, "tmdb_recommendations"],
    [`${base}/similar`, "tmdb_similar"],
  ] as const) {
    try {
      const body = (await tmdbGet(db, endpoint, {
        language: "en-US",
        page: "1",
      })) as { results?: TmdbMultiItem[] };

      for (const item of body.results ?? []) {
        const mapped = mapTmdbSearchItem({ ...item, media_type: pathKind });
        if (mapped) {
          mapped.source = source;
          found.push(mapped);
        }
      }
    } catch (error) {
      warnings.push(`${endpoint} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return {
    source: "tmdb_recommendations",
    titles: found,
    warnings,
  };
}

async function anilistRecommendations(
  externalId: string | undefined,
): Promise<ProviderRecommendations> {
  const id = Number(externalId);
  if (!Number.isInteger(id) || id <= 0) {
    return {
      source: "anilist_recommendations",
      titles: [],
      warnings: ["This anime has no AniList id, so provider expansion was skipped."],
    };
  }

  const data = (await anilistPost(
    `query ($id: Int!) {
       Media(id: $id, type: ANIME) {
         recommendations(sort: RATING_DESC, perPage: 12) {
           nodes { mediaRecommendation { ${ANILIST_FIELDS} } }
         }
       }
     }`,
    { id },
  )) as { Media?: { recommendations?: { nodes?: Array<{ mediaRecommendation?: AniListMedia | null }> } } };

  const titles = (data.Media?.recommendations?.nodes ?? [])
    .map((node) => node.mediaRecommendation)
    .filter((media): media is AniListMedia => Boolean(media))
    .map(mapAniList);

  return {
    source: "anilist_recommendations",
    titles,
    warnings: [],
  };
}

/** Provider-side expansion for one seed title. Failures are warnings, never fatal. */
export async function recommendationsFor(db: Db, title: Title): Promise<ProviderRecommendations> {
  let result: ProviderRecommendations;
  try {
    if (title.kind === "anime") {
      result = await anilistRecommendations(title.externalIds.anilist);
    } else {
      const externalId = title.externalIds.tmdb ?? title.id.split(":").slice(2).join(":");
      result = await tmdbRecommendations(db, title.kind, externalId);
    }
  } catch (error) {
    return {
      source: title.kind === "anime" ? "anilist_recommendations" : "tmdb_recommendations",
      titles: [],
      warnings: [error instanceof Error ? error.message : String(error)],
    };
  }

  if (result.titles.length) upsertTitles(db, result.titles);
  return result;
}

export function storedTitle(db: Db, titleId: string): Title | null {
  const row = db.raw
    .prepare(
      `SELECT id, kind, title, original_title, year, synopsis, genres, studios, keywords, people,
              runtime_minutes, episode_count, season_count, poster_url, backdrop_url, popularity, source
       FROM titles WHERE id = ?`,
    )
    .get(titleId) as Record<string, unknown> | undefined;

  if (!row) return null;

  const idRows = db.raw
    .prepare("SELECT provider, external_id FROM title_ids WHERE title_id = ?")
    .all(titleId) as Array<Record<string, unknown>>;

  const externalIds: ExternalIds = {};
  for (const idRow of idRows) {
    const provider = String(idRow.provider);
    const value = String(idRow.external_id);
    if (provider === "tmdb") externalIds.tmdb = value;
    if (provider === "imdb") externalIds.imdb = value;
    if (provider === "anilist") externalIds.anilist = value;
    if (provider === "mal") externalIds.mal = value;
  }

  const parsedGenres: unknown = JSON.parse(String(row.genres ?? "[]"));
  const title: Title = {
    id: String(row.id),
    kind: String(row.kind) as TitleKind,
    title: String(row.title),
    genres: Array.isArray(parsedGenres) ? (parsedGenres as string[]) : [],
    popularity: Number(row.popularity ?? 0),
    source: String(row.source),
    externalIds,
  };

  const studios: unknown = JSON.parse(String(row.studios ?? "[]"));
  const keywords: unknown = JSON.parse(String(row.keywords ?? "[]"));
  const people: unknown = JSON.parse(String(row.people ?? "[]"));
  title.studios = Array.isArray(studios) ? (studios as string[]) : [];
  title.keywords = Array.isArray(keywords) ? (keywords as string[]) : [];
  title.people = Array.isArray(people) ? (people as string[]) : [];
  if (row.original_title != null) title.originalTitle = String(row.original_title);
  if (row.year != null) title.year = Number(row.year);
  if (row.synopsis != null) title.synopsis = String(row.synopsis);
  if (row.runtime_minutes != null) title.runtimeMinutes = Number(row.runtime_minutes);
  if (row.episode_count != null) title.episodeCount = Number(row.episode_count);
  if (row.season_count != null) title.seasonCount = Number(row.season_count);
  if (row.poster_url != null) title.posterUrl = String(row.poster_url);
  if (row.backdrop_url != null) title.backdropUrl = String(row.backdrop_url);

  return title;
}

export async function getTitleDetail(db: Db, titleId: string): Promise<{ title: Title; refreshed: boolean }> {
  const stored = storedTitle(db, titleId);
  const enriched = enrichedAt(db, titleId);
  const fresh = enriched != null && now() - enriched < DETAIL_TTL_SECONDS;

  if (stored && fresh) return { title: stored, refreshed: false };

  const parts = titleId.split(":");
  const provider = parts[0];
  const kind = parts[1] as TitleKind;
  const externalId = parts.slice(2).join(":");

  try {
    let fetched: Title;
    if (provider === "tmdb") fetched = await detailTmdb(db, kind, externalId);
    else if (provider === "anilist") fetched = await detailAniList(externalId);
    else {
      throw new ToolError("VALIDATION", `'${provider}' is not a provider ReelMind knows.`);
    }

    if (stored?.externalIds.imdb && !fetched.externalIds.imdb) {
      fetched.externalIds.imdb = stored.externalIds.imdb;
    }

    upsertTitles(db, [fetched]);
    markEnriched(db, fetched.id);
    return { title: fetched, refreshed: true };
  } catch (error) {
    if (stored) return { title: stored, refreshed: false };
    throw error;
  }
}
