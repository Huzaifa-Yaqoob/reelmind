CREATE TABLE titles (
    id              TEXT PRIMARY KEY,
    kind            TEXT NOT NULL CHECK (kind IN ('movie', 'tv', 'anime')),
    title           TEXT NOT NULL,
    original_title  TEXT,
    year            INTEGER,
    synopsis        TEXT,
    genres          TEXT NOT NULL DEFAULT '[]',
    runtime_minutes INTEGER,
    episode_count   INTEGER,
    season_count    INTEGER,
    poster_url      TEXT,
    backdrop_url    TEXT,
    popularity      REAL NOT NULL DEFAULT 0,
    source          TEXT NOT NULL,
    updated_at      INTEGER NOT NULL
);

CREATE INDEX titles_kind ON titles (kind);
CREATE INDEX titles_popularity ON titles (popularity DESC);

CREATE TABLE title_ids (
    provider    TEXT NOT NULL,
    external_id TEXT NOT NULL,
    title_id    TEXT NOT NULL REFERENCES titles (id),
    PRIMARY KEY (provider, external_id)
);

CREATE INDEX title_ids_title ON title_ids (title_id);

CREATE TABLE provider_cache (
    provider   TEXT NOT NULL,
    cache_key  TEXT NOT NULL,
    body       TEXT NOT NULL,
    fetched_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (provider, cache_key)
);

CREATE INDEX provider_cache_expiry ON provider_cache (expires_at);

CREATE TABLE settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
