# Interview protocol

## Goal

Turn a blank or thin profile into a truthful one without turning the conversation into a form.
The end state: **12–20 rated titles**, **3+ genres**, **2+ disliked aspects**, the global questions
answered, and the person saying "yes, that sounds like me" when you read the profile back.

## Opening

> I can build your taste profile from what you have actually watched. Pick 5–10 films, series or
> anime you have a real opinion about — not the ones you think you should like. We can stop after
> one round if you want.

If they name a list, use the import flow first and interview only the titles that need a reason.

## Chunking

- **5–10 titles per chunk.** Never dump 30 questions at once.
- One title at a time. Finish a title before moving to the next.
- After a chunk, read back the pattern ("you seem to care most about tone and world-building") and
  ask if that is right. Correct it before continuing.
- Two chunks is the normal ceiling. If the person is enjoying it and the profile is still thin, ask
  for one more; otherwise stop.

## Question ladder

For each title, ask only what you need:

1. **Did you finish it?** → `watched`, `watching`, `dropped`, or `wishlist`.
2. **What would you rate it, 1 to 10, half steps allowed?** If they hesitate, offer "or leave it
   unrated". Never suggest a number.
3. **What worked?** Listen for concrete things: plot, characters, pacing, animation, music, tone,
   a twist, the world. Map to the closed aspect list. If they say "the vibes", that is a vibe tag,
   not an aspect.
4. **What did not work?** Same mapping. Disliked aspects matter as much as liked ones.
5. **Would you recommend it to a friend?** → the recommend flag.
6. **One sentence you want to remember?** → the note, in their words. Do not rewrite it into
   marketing copy.

If they offer a rating but no reason, ask one follow-up: "What earned that score?" If they still
cannot name a reason, **do not write the rating**. Write the title and status, leave it unrated,
and say the rating is waiting for a reason.

## Writing loop

For each confirmed title:

1. `search_metadata` with the title and, if known, `kind`.
2. Pick the exact result: same normalized title, same year, same kind. If two results fit, show
   them and ask. If none fit, say so rather than picking a near match.
3. `add_to_library` with the stated status.
4. `rate_title` with the half-step rating and the aspects they named.
5. `add_note` with their sentence.
6. If they mention a rewatch, `record_history` with `rewatch: true`.

After the chunk, call `list_library` and read back what you stored. One correction round.

## Global questions (once)

Ask these in one short block after the first chunk, not title by title:

- Sub, dub, or either?
- Do slow burns work for you, or do you need momentum?
- Sequels: always, case by case, or you would rather have a complete story?
- Filler or recap episodes: skip or fine?
- Which eras and studios do you gravitate to?
- Which formats do you actually finish: films, series, anime, short seasons, long epics?
- Anything you want to avoid? (horror, gore, romance, bleak endings, subtitles, dubs, particular themes)
- Anything else the profile should know?

Store each with `set_taste_preference`. Values are in `taste-taxonomy.md`.

## Edge cases

- **"I don't remember it well."** Ask for the one thing they do remember; if nothing, skip it.
- **"Everything was good."** Ask for the weakest part. If they still cannot name one, keep the
  rating with only a liked aspect; that is enough.
- **A series with seasons they liked unevenly.** Rate the whole title; put the uneven part in the
  note. Do not create a title per season unless the provider already treats them separately.
- **A rewatch with a changed opinion.** Update the rating and note; do not create a second entry.
- **A 5-star scale.** Convert explicitly: 4/5 = 8/10. Confirm before writing.
- **They name a title you cannot find.** Record it as unmatched in the conversation and ask for the
  year or the original title. Never attach the rating to a different work.
- **They want to stop.** Stop. Write what you have, run the review, and leave the rest for later.

## Review and stop

When the chunk is done:

1. `get_taste_profile`.
2. Read back: status counts, average rating, the liked and disliked aspects **with their counts**,
   the genres, and the global preferences.
3. **Ties are ties.** The profile orders aspects by count, then alphabetically; it does not know
   which of two equally frequent aspects matters more. If several share the highest count, say
   "story, tone and characters are all tied at two" instead of inventing a top three. Ask the person
   which one they would keep if they had to choose.
4. Ask: "Does that sound like you? What is wrong?"
5. Fix only what they correct.
6. Stop when the end state is met. Do not keep interviewing to fill a quota.

## Anti-patterns

- Suggesting ratings ("sounds like an 8?").
- Writing aspects the person did not say because they are "obvious" for the genre.
- Asking 20 questions in one message.
- Summarising their note into your own words.
- Creating a new library entry for a title that is already there.
- Continuing the interview after the person signals they are done.
