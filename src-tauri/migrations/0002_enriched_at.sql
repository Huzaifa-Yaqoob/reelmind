-- A search result is a summary; a detail fetch is the enriched record.
-- `updated_at` cannot express that difference, so track the enrichment separately.
ALTER TABLE titles ADD COLUMN enriched_at INTEGER;
