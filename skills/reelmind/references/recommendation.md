# Recommendation protocol

## Preconditions

Recommend only when the profile can support it:

- at least **8 rated titles** with reasons, or
- **5 rated** plus the global questions answered.

If it is thinner, say: "I need a few more opinions before this is honest" and offer one interview
chunk. Do not fill the gap with popularity.

## 1. Generate the run

Call `generate_recommendations` with `limit: 20` and `includeProviders: true`. The engine does the
hard work locally and deterministically:

- it builds candidates from the unseen library pool plus TMDB recommendations/similar and AniList
  recommendations;
- it **hard-excludes every title already on the shelf**, in any status;
- it scores each candidate from learned aspect/feature weights, the global preferences, a mild
  novelty bonus and the avoid veto;
- it returns `score`, `confidence`, `source`, `recommendationId` and **at least three concrete
  signals** per candidate.

The same profile and pool give the same ranking. Do not re-rank by popularity in your head. Use
`build_candidate_pool` only when the person wants a custom exploration outside the engine's run.

**Trust but verify the signals.** Read the signals, then enrich the finalists with `get_title` so
the synopsis, runtime and genres are fresh. Check the synopsis against the person's `avoid` list. If
the synopsis is missing or the refresh failed, say **the veto is unverified**; never claim a title
avoids gore, bleak endings or another stated veto without evidence.

## 2. Rank by fit, not by fame

Use the stored evidence in this order:

1. **Aspect overlap (weight ~0.5).** If they liked `tone` and `world-building` and disliked `pacing`,
   a slow, atmospheric world beats a fast plot machine, even if the latter is more popular.
2. **Genre and vibe overlap (~0.3).** Use their top genres and the namespaced vibe tags
   (`mood:`, `theme:`, `pacing:`). Do not treat a single genre as a hard rule; three liked science
   fiction titles do not mean they only watch science fiction.
3. **Global preferences (~0.2).** `dubSub`, `pacing`, `sequels`, `filler`, `eras`, `studios`,
   `formats`, `avoid`. `avoid` is a veto, not a weight.
4. **Notes.** A line like "I am tired of bleak endings" outranks a genre match. Search the notes you
   already stored for the person's own words.

Confidence:

- **high** — two or more liked aspects and at least one genre/vibe match, no `avoid` conflict.
- **medium** — one strong aspect match, or a genre match with no direct evidence.
- **low** — only a broad genre or popularity match. Say so, or leave it out.

## 3. The output format

Return **3–5 picks**. Fewer is fine. For each:

```markdown
### 1. Perfect Days (2023, film) — high confidence
**Why you'll love it:** You keep rewarding quiet, patient films where tone carries the story
(music and tone on Dune, "cozy and patient" on Frieren), and you disliked the rushed middle of
Dune: Part Two. This one is almost entirely tone and small observation, with no plot machinery
to outrun.

**Evidence**
- You rated Dune 9.0 and named `music` and `tone` as what worked.
- Your note on Frieren: "Cozy and patient."
- You set `pacing: slow-ok`.
- You asked to avoid bleak endings; this one is gentle.

**Main risk:** it is almost plotless. If you need a strong story hook in the first twenty minutes,
this will feel too quiet.
```

Requirements:

- Cite **2–4** pieces of evidence, each traceable to a stored rating, aspect, tag, note or
  preference. Quote notes exactly, in quotation marks.
- State the risk as a real reason this person might not like it, not a disclaimer.
- Do not repeat the same evidence in every pick.
- Do not include a title that fails `avoid`.

## 4. Attach the human explanation

The engine already persisted every candidate in the run. Do not create duplicate recommendations.
For each of your 3–5 finalists, update the engine's record with your prose:

```json
{
  "id": "rec_…",
  "titleId": "tmdb:movie:1050035",
  "batchId": "run_…",
  "confidence": "high",
  "source": "tmdb_recommendations",
  "rationale": "You reward tone and slow pacing, and this is the quietest film in the run; the risk is that it has no plot hook."
}
```

Omit `score`, `signals` and `reason`; the engine's values are the audit trail and a partial update
must not erase them. One `batchId` per run, which is the `runId` the engine returned.

Scores are 0–1; do not present them as percentages unless asked.

**Provider warnings are not optional.** `search_metadata` returns a `warnings` array. If it says
TMDB is not configured, the key was rejected, or a provider was skipped, tell the person before
presenting the picks. A degraded, genre-only result is still useful, but it is not the full
protocol and must be labelled as such.

After the person reacts, call `record_recommendation_feedback`:

- `up` — they liked the suggestion;
- `down` — they did not;
- `dismiss` — not interested now;
- `watched` — they actually watched it.

The tool updates the recommendation's status and recomputes the local weights, so the next run
moves. To inspect the model, call `get_taste_weights`; to rebuild it from the library, call
`recompute_taste_weights`; to drop the feedback adjustments and start clean, call
`reset_taste_weights` (the library and notes are untouched).

## 5. Refusals

- **No candidates fit.** Say so. Offer to widen one filter (era, kind, genre) and ask before doing
  it.
- **They ask for something already watched.** Say it is on the shelf, and offer a rewatch framing or
  a different pick.
- **They ask for "just give me something popular".** Give one popular pick only if it also matches
  the profile; otherwise say the profile points elsewhere.
- **They ask for ten picks.** Explain that you would rather give five you can defend, and that you
  can do a second round after feedback.
- **The profile is too thin.** Do not recommend. Ask for one more chunk.

## 6. Cold start

With fewer than five rated titles, the honest output is:

> I can name things that are broadly liked, but I cannot tell you why **you** would like them. Give
> me five titles you have opinions about and I will do this properly.

Then run the interview.
