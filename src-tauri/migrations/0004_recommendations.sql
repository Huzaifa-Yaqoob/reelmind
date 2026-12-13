-- Recommendations are authored by the agent, not by the app. They are stored next to
-- the library so the inbox (phase 6) reads one local database.
CREATE TABLE recommendations (
    id          TEXT PRIMARY KEY,
    batch_id    TEXT,
    title_id    TEXT NOT NULL REFERENCES titles (id),
    score       REAL,
    reason      TEXT,
    -- Explainable signals: [{"key":"genre","label":"Science Fiction","weight":0.4}]
    signals     TEXT NOT NULL DEFAULT '[]',
    status      TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'saved', 'dismissed', 'watched')),
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);

CREATE INDEX recommendations_status ON recommendations (status, updated_at DESC);
CREATE INDEX recommendations_batch ON recommendations (batch_id);

CREATE TABLE recommendation_feedback (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    recommendation_id TEXT NOT NULL REFERENCES recommendations (id),
    verdict           TEXT NOT NULL CHECK (verdict IN ('up', 'down', 'dismiss', 'watched')),
    note              TEXT,
    created_at        INTEGER NOT NULL
);

CREATE INDEX recommendation_feedback_rec ON recommendation_feedback (recommendation_id);
