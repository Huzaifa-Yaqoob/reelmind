-- The recommendation engine needs candidate features the metadata spine did not keep:
-- studios, keywords/tags and key crew. They are additive and optional everywhere.
ALTER TABLE titles ADD COLUMN studios TEXT NOT NULL DEFAULT '[]';
ALTER TABLE titles ADD COLUMN keywords TEXT NOT NULL DEFAULT '[]';
ALTER TABLE titles ADD COLUMN people TEXT NOT NULL DEFAULT '[]';

-- Provenance for engine-authored recommendations.
ALTER TABLE recommendations ADD COLUMN source TEXT;
ALTER TABLE recommendations ADD COLUMN confidence TEXT CHECK (
    confidence IS NULL OR confidence IN ('high', 'medium', 'low')
);
ALTER TABLE recommendations ADD COLUMN rationale TEXT;

-- Learned, inspectable weights. `key` is namespaced, for example
-- `feature:genre:science fiction`, `aspect:tone`, `era:2020s`.
CREATE TABLE taste_weights (
    key        TEXT PRIMARY KEY,
    weight     REAL NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE engine_runs (
    id              TEXT PRIMARY KEY,
    profile_hash    TEXT NOT NULL,
    candidate_count INTEGER NOT NULL,
    created_at      INTEGER NOT NULL
);
