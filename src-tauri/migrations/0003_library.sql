-- A library entry is the person's own record of a title: what they did with it,
-- what they thought of it, and why. Metadata lives in `titles`; opinion lives here.
CREATE TABLE library_entries (
    title_id         TEXT PRIMARY KEY REFERENCES titles (id) ON DELETE CASCADE,
    status           TEXT NOT NULL CHECK (status IN ('wishlist', 'watching', 'watched', 'dropped')),
    -- Ratings are stored in half steps (2 = 1.0, 3 = 1.5, ... 20 = 10.0) so the
    -- half-step scale is exact instead of a float that has to be compared loosely.
    rating_x2        INTEGER CHECK (rating_x2 IS NULL OR rating_x2 BETWEEN 2 AND 20),
    recommend        INTEGER NOT NULL DEFAULT 0 CHECK (recommend IN (0, 1)),
    rewatch_count    INTEGER NOT NULL DEFAULT 0 CHECK (rewatch_count >= 0),
    last_watched_at  TEXT,
    note             TEXT,
    liked_aspects    TEXT NOT NULL DEFAULT '[]',
    disliked_aspects TEXT NOT NULL DEFAULT '[]',
    vibe_tags        TEXT NOT NULL DEFAULT '[]',
    created_at       INTEGER NOT NULL,
    updated_at       INTEGER NOT NULL,
    -- The done bar: every rating carries at least one structured reason.
    CHECK (
        rating_x2 IS NULL
        OR json_array_length(liked_aspects) > 0
        OR json_array_length(disliked_aspects) > 0
    )
);

CREATE INDEX library_entries_status ON library_entries (status);
CREATE INDEX library_entries_rating ON library_entries (rating_x2 DESC);

-- Past history arrives in batches. Rows are persisted so closing the window does
-- not lose a half-reviewed import, and so unmatched rows can be confirmed later.
CREATE TABLE import_batches (
    id           TEXT PRIMARY KEY,
    source       TEXT NOT NULL,
    created_at   INTEGER NOT NULL,
    committed_at INTEGER
);

CREATE TABLE import_rows (
    batch_id         TEXT NOT NULL REFERENCES import_batches (id),
    row_key          TEXT NOT NULL,
    raw              TEXT NOT NULL,
    title            TEXT NOT NULL,
    kind_hint        TEXT,
    year             INTEGER,
    status           TEXT NOT NULL CHECK (status IN ('wishlist', 'watching', 'watched', 'dropped')),
    rating_x2        INTEGER,
    recommend        INTEGER NOT NULL DEFAULT 0,
    note             TEXT,
    liked_aspects    TEXT NOT NULL DEFAULT '[]',
    disliked_aspects TEXT NOT NULL DEFAULT '[]',
    vibe_tags        TEXT NOT NULL DEFAULT '[]',
    tmdb             TEXT,
    imdb             TEXT,
    anilist          TEXT,
    mal              TEXT,
    matched_title_id TEXT REFERENCES titles (id),
    match_method     TEXT NOT NULL CHECK (match_method IN ('external_id', 'local_title', 'manual', 'unmatched')),
    issue            TEXT,
    decision         TEXT NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'accepted', 'skipped')),
    PRIMARY KEY (batch_id, row_key)
);

CREATE INDEX import_rows_batch ON import_rows (batch_id, decision);
