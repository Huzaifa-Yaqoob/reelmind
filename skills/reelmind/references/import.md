# Bulk import protocol

Import is the fastest way to leave a blank profile, and the easiest way to corrupt it. Resolve
first, confirm second, write third.

## 1. Read the list

Accept any of:

- a pasted table, one title per line;
- CSV with headers;
- JSON array (or an object with an `items` array);
- a screenshot or prose list the person typed.

Useful columns, in order of value: `title`, `year`, `kind`, `status`, `rating`, `liked`,
`disliked`, `vibes`, `note`, `recommend`, `tmdb_id`, `imdb_id`, `anilist_id`, `mal_id`.

If a row has provider ids, the app can match it exactly. If not, match on normalized title + year +
kind.

## 2. Normalize the loose values

| Input | Write as |
| --- | --- |
| `film`, `movie` | kind `movie` |
| `show`, `series`, `tv` | kind `tv` |
| `anime` | kind `anime` |
| `completed`, `finished`, `seen` | status `watched` |
| `watching`, `in progress`, `on hold` | status `watching` |
| `planned`, `wishlist`, `want to watch` | status `wishlist` |
| `dropped`, `abandoned` | status `dropped` |
| `4.5/5` | 9.0 / 10, confirmed |
| `8,5` | 8.5 |
| `8.3` | round to 8.5 **only with permission**; otherwise hold |
| `good`, `great` | no rating; ask |

Never invent a rating from a word. Never convert a star score silently.

## 3. Resolve every row

For each row:

1. If it already has a title id you know, use it.
2. Otherwise call `search_metadata` with the title and kind if known.
3. Accept a result only when the normalized title and year agree, and the kind matches. A year
   within one is not enough; ask.
4. If exactly one result fits, mark it **matched**.
5. If several fit, mark it **ambiguous** and show the candidates.
6. If none fit, mark it **unmatched**. Ask for the original title, year or a provider id.

Do not pick the most popular near-match. A wrong id is worse than an unresolved row.

## 4. Show the confirmation table

Before writing more than ten titles, show:

| # | Your list | Matched title | Year | Kind | Status | Rating | Reason |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Dune | Dune | 2021 | film | watched | 9.0 | story, music |

Ask: "Write these N rows? Unmatched rows stay in the list." Only write after a yes.

For ten or fewer, a short list is enough, but still show what will be written.

## 5. Write in a safe order

For each confirmed row:

1. `add_to_library` with the status (default `wishlist` only if the list says nothing).
2. If the row has a rating **and** at least one liked/disliked aspect: `rate_title`.
3. If the row has a rating but no aspect: import the title and **hold the rating**. Tell the person
   which rows are waiting for a reason; do not invent one.
4. `add_note` for their note, verbatim.
5. `set_taste_aspects` for vibe tags.
6. `record_history` for `watchedAt` and `rewatch` when supplied.

Idempotency is safe: adding the same title again updates the same entry, it does not duplicate it.

## 6. Report

Finish with three numbers and one list:

- N written,
- M already on the shelf (updated, not duplicated),
- K held ratings (why),
- the unmatched rows with the question you need answered for each.

Offer the next step: interview the held/failed rows, or run a recommendation on the new profile.

## 7. Failure handling

- **Provider unavailable** → keep the batch in the conversation, write nothing for those rows, and
  say which provider failed.
- **Database busy** → retry once; if it persists, stop and report `DB_BUSY`.
- **Schema behind** → tell the person to open ReelMind once, then retry.
- **Two rows resolve to the same title** → one entry; merge the notes and keep the stronger rating.
  If the ratings conflict, ask.

## Example

```
title,year,kind,status,rating,liked,disliked,note
Dune,2021,movie,watched,9,story;music,pacing,"Sound design is the whole film."
Frieren,2023,anime,watching,8.5,animation;world-building,,"Cozy and patient."
```

Resolve, confirm, then write. The second row is incomplete (no disliked aspect) but valid; a rating
with one liked aspect is enough.
