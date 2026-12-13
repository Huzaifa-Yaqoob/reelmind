-- A thumbs-down is weak signal. Store the structured reason the inbox offers so the
-- engine can penalise the pattern, not just the title.
ALTER TABLE recommendation_feedback ADD COLUMN reason TEXT;
