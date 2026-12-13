# Tool map

All tools return the same envelope:

```json
{ "ok": true, "data": {} }
```

Failures set `isError` and return:

```json
{ "ok": false, "error": { "code": "VALIDATION", "message": "…", "hint": "…", "retryable": false } }
```

Codes: `VALIDATION`, `NOT_FOUND`, `CONFLICT`, `DB_BUSY`, `DB_SCHEMA`, `PROVIDER`, `INTERNAL`.

## Reads

### `search_metadata`

```json
{ "query": "frieren", "kind": "anime", "limit": 10 }
```

Returns `{ hits: Title[], warnings: string[], cached: boolean }`. The hits are already stored, so
their ids are safe to use. **Read `warnings`**: a missing or rejected TMDB key, or a skipped
provider, changes what the result means. Report it before recommending.

### `get_title`

```json
{ "titleId": "tmdb:movie:438631" }
```

Returns `{ title, library, refreshed }`. `library` is null when the title is not on the shelf.

### `list_library`

```json
{ "kind": "movie", "status": "watched", "minRating": 8, "genre": "Drama", "sort": "rating", "limit": 50 }
```

All fields optional. Returns `{ rows, total, counts }`.

### `get_taste_profile`

No input. Returns counts, average rating, rating spread, liked/disliked aspects, vibe tags, top
genres, recommend rate, rewatches, closed vocabulary, and global `preferences`.

### `get_history_stats`

No input. Returns watched/watching/wishlist/dropped, completion rate, ratings, rewatches, kind mix
and watched per year.

### `build_candidate_pool`

```json
{ "kinds": ["movie"], "genres": ["Science Fiction"], "yearFrom": 1990, "includeLibrary": false, "limit": 50 }
```

Returns `{ candidates, count }`. Each candidate has `title`, `inLibrary`, `libraryStatus` and
`libraryRating`. Watched and dropped are excluded by default.

### `list_recommendations`

```json
{ "status": "new", "batchId": "rec-2026-12-14-a", "limit": 50 }
```

Returns `{ recommendations, count }`, best score first.

### `get_recommendation`

```json
{ "recommendationId": "rec_…" }
```

Returns the recommendation, its title, reason, signals and feedback count.

## Writes

### `add_to_library`

```json
{ "titleId": "tmdb:movie:438631", "status": "wishlist" }
```

Upsert. Adding again keeps the existing status unless you pass one.

### `set_status`

```json
{ "titleId": "tmdb:movie:438631", "status": "watched" }
```

Refuses `wishlist` while a rating exists.

### `rate_title`

```json
{ "titleId": "tmdb:movie:438631", "rating": 8.5, "likedAspects": ["music", "tone"] }
```

`rating` is 1–10 in half steps, or `null` to clear. At least one liked or disliked aspect must
exist on the entry. A wishlist title moves to `watched`.

### `set_taste_aspects`

```json
{ "titleId": "tmdb:movie:438631", "likedAspects": ["tone"], "vibeTags": ["mood:cozy"] }
```

Omitted fields stay unchanged. If the entry has a rating, do not clear every aspect.

### `set_recommend`

```json
{ "titleId": "tmdb:movie:438631", "recommend": true }
```

Records the would-recommend-to-a-friend flag independently of a rating.

### `add_note`

```json
{ "titleId": "tmdb:movie:438631", "note": "Sound design is the whole film." }
```

An empty string clears it. Max 4000 characters.

### `record_history`

```json
{ "titleId": "tmdb:movie:438631", "watchedAt": "2026-12-14", "rewatch": true }
```

Marks watched, sets the date (default today), optionally increments the rewatch count.

### `set_taste_preference`

```json
{ "key": "dubSub", "value": "sub" }
{ "key": "eras", "value": ["1990s", "2000s"] }
```

Keys and values are in `taste-taxonomy.md`.

### `generate_recommendations`

```json
{ "limit": 20, "includeProviders": true }
```

Returns `{ runId, profileHash, candidates, warnings, weights }`. Each candidate has
`recommendationId`, `title`, `score`, `confidence`, `source` and at least three signals. The run and
its candidates are persisted. Hard-excludes every owned title.

### `get_taste_weights`

No input. Returns the stored `feature:*` and `aspect:*` weights for inspection.

### `recompute_taste_weights`

No input. Rebuilds the weights from the library and all feedback, deterministically.

### `reset_taste_weights`

No input. Drops the feedback adjustments and rebuilds the base weights. Library, notes and history
are untouched.

### `save_recommendation`

```json
{
  "titleId": "tmdb:movie:1050035",
  "score": 0.84,
  "reason": "Quiet, tone-led film matching your slow-pacing preference.",
  "signals": [{ "key": "aspect:tone", "label": "Liked tone on Dune", "weight": 0.5 }],
  "batchId": "rec-2026-12-14-a"
}
```

Idempotent on `batchId + titleId`, or pass an explicit `id`.

### `record_recommendation_feedback`

```json
{ "recommendationId": "rec_…", "verdict": "down", "reason": "too-slow", "note": "Dragged." }
```

`reason` is one of `too-slow`, `too-fast`, `wrong-mood`, `too-violent`, `not-my-genre`,
`already-seen`, `other`. A `down` or `dismiss` moves the status to dismissed; `watched` moves it to
watched. The weights recompute so the next run moves.
