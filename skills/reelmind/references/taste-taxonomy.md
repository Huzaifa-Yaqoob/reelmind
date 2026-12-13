# Taste taxonomy

Three different things get stored in three different places. Keep them separate.

## 1. Aspects — what worked and what did not

Aspect words are a **closed list**. They go into `likedAspects` / `dislikedAspects` through
`rate_title` or `set_taste_aspects`. Never type a new one.

| Aspect | Means | Useful follow-ups |
| --- | --- | --- |
| `story` | plot, structure, stakes, mystery, payoff | "Was the ending earned?" |
| `characters` | people, relationships, arcs, acting | "Who did you care about?" |
| `pacing` | rhythm, slow burns, episode momentum | "Did it drag or rush?" |
| `animation` | animation, art direction, choreography | "Was the action readable?" |
| `music` | score, sound design, songs | "Any scene carried by sound?" |
| `tone` | mood, warmth, bleakness, humour | "How did it leave you feeling?" |
| `twist` | reveals, structural surprise, mystery payoff | "Did you see it coming?" |
| `world-building` | setting, rules, lore, production design | "Did the world feel lived in?" |

A title can have several liked aspects and several disliked aspects, but the same word cannot be on
both sides.

## 2. Vibe tags — the texture of one title

Vibe tags are free-form, but use the namespaces below so the profile stays queryable. Lowercase,
max 8 per title. Only tag a property the title actually has.

| Namespace | Values | Example |
| --- | --- | --- |
| `mood:` | cozy, bleak, hopeful, melancholic, epic, tense, playful, romantic, surreal | `mood:cozy` |
| `theme:` | grief, found-family, revenge, coming-of-age, politics, survival, romance, mystery, comedy | `theme:found-family` |
| `era:` | pre-1980, 1980s, 1990s, 2000s, 2010s, 2020s | `era:2010s` |
| `format:` | film, series, anime, short, long | `format:film` |
| `pacing:` | slow-burn, brisk | `pacing:slow-burn` |
| `audio:` | sub, dub | `audio:sub` |
| `source:` | book, game, manga, original | `source:book` |
| `studio:` | a studio slug, e.g. `studio:ghibli`, `studio:mappa` | `studio:ghibli` |

A title-level tag describes **that title**. A person-level preference (they always watch subs)
belongs in the global preferences below, not on every entry.

## 3. Global preferences — how the person watches

These go through `set_taste_preference`, are stored under the reserved `taste.*` keys in the app's
`settings` table, and come back from `get_taste_profile` under `preferences`.

| Key | Type | Allowed values |
| --- | --- | --- |
| `dubSub` | string | `sub`, `dub`, `either` |
| `pacing` | string | `slow-ok`, `fast-only` |
| `sequels` | string | `yes`, `case-by-case`, `no` |
| `filler` | string | `skip`, `ok` |
| `eras` | string[] | `pre-1980`, `1980s`, `1990s`, `2000s`, `2010s`, `2020s` |
| `studios` | string[] | free-form studio names, lowercase |
| `formats` | string[] | `film`, `series`, `anime`, `short`, `long` |
| `avoid` | string[] | free-form themes or content to avoid |
| `notes` | string | up to 2000 characters |

Examples:

```json
{ "key": "dubSub", "value": "sub" }
{ "key": "pacing", "value": "slow-ok" }
{ "key": "eras", "value": ["1990s", "2000s"] }
{ "key": "avoid", "value": ["gore", "sad endings"] }
```

## Mapping examples

| The person says | Store as |
| --- | --- |
| "The world felt real and the politics made sense" | liked `world-building` |
| "Beautiful, but it dragged in the middle" | liked `animation`, disliked `pacing` |
| "I only watch subs" | preference `dubSub: sub` |
| "I'm done with 200-episode shows" | preference `formats: ["film", "short"]` |
| "It was cozy and sad at the same time" | tags `mood:cozy`, `mood:melancholic` |
| "The twist ruined it for me" | disliked `twist` |

## Rules

- Never invent an aspect because the genre implies it.
- Never use a vibe tag as a substitute for a disliked aspect; they answer different questions.
- Keep the raw opinion in the note. The taxonomy is for retrieval, not for replacing their words.
- If a value is not in the allowed list, ask a clarifying question instead of coercing it.
