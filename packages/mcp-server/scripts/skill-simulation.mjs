import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/**
 * Executes the skill's four protocols (interview, taxonomy, import-style writes,
 * recommendation) through a real MCP client. Deterministic: no network, no LLM.
 *
 * It proves the protocol is executable and the hard rules hold:
 *  - every rating has a structured reason,
 *  - the candidate pool never contains watched/dropped titles,
 *  - preferences round-trip,
 *  - a 60-title profile still produces a small, evidenced set of picks.
 */

const packageDir = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(packageDir, "..", "..");
const migrations = path.join(repo, "src-tauri", "migrations");
const now = Math.floor(Date.now() / 1000);

function makeDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reelmind-skill-sim-"));
  const file = path.join(dir, "reelmind.db");
  const raw = new DatabaseSync(file);
  raw.exec("CREATE TABLE schema_version (version TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)");
  for (const name of fs.readdirSync(migrations).filter((n) => n.endsWith(".sql")).sort()) {
    raw.exec(fs.readFileSync(path.join(migrations, name), "utf8"));
    raw.prepare("INSERT INTO schema_version (version, applied_at) VALUES (?, ?)").run(
      name.replace(/\.sql$/, ""),
      now,
    );
  }
  raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('tmdb_api_key', 'test-key', ?)").run(now);
  return { raw, file, dir };
}

function seedTitle(raw, title) {
  raw.prepare(
    `INSERT INTO titles (id, kind, title, year, genres, popularity, source, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(title.id, title.kind, title.title, title.year, JSON.stringify(title.genres), title.popularity, title.source, now);

  for (const [provider, value] of Object.entries(title.externalIds)) {
    raw.prepare("INSERT INTO title_ids (provider, external_id, title_id) VALUES (?, ?, ?)").run(
      provider,
      value,
      title.id,
    );
  }
}

function seedCache(raw, query, kind, title) {
  const body = JSON.stringify([title]);
  const keys = [`v2|${query.toLowerCase()}|all|full`];
  if (kind) keys.push(`v2|${query.toLowerCase()}|${kind}|full`);
  for (const key of keys) {
    raw.prepare(
      `INSERT INTO provider_cache (provider, cache_key, body, fetched_at, expires_at)
       VALUES ('merged', ?, ?, ?, ?)`,
    ).run(key, body, now, now + 3600);
  }
}

function title(id, kind, name, year, genres, popularity, externalIds) {
  return { id, kind, title: name, year, genres, popularity, source: id.split(":")[0], externalIds };
}

async function connect(dbPath) {
  const transport = new StdioClientTransport({
    command: "node",
    args: [path.join(packageDir, "dist", "index.js"), "--db", dbPath],
    env: { ...process.env },
    stderr: "pipe",
  });
  const client = new Client({ name: "reelmind-skill-sim", version: "0.0.0" });
  await client.connect(transport);
  return client;
}

function parse(result) {
  const text = result.content?.find?.((item) => item.type === "text")?.text ?? "{}";
  return JSON.parse(text);
}

async function call(client, name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  const payload = parse(result);
  if (!payload.ok) {
    throw new Error(`${name} failed: ${payload.error?.code} ${payload.error?.message}`);
  }
  return payload.data;
}

const PERSONA = [
  {
    query: "Dune",
    kind: "movie",
    status: "watched",
    rating: 9,
    liked: ["story", "music"],
    disliked: ["pacing"],
    recommend: true,
    note: "The sound design is the whole film. Watch it loud.",
    vibes: ["mood:epic", "era:2020s"],
  },
  {
    query: "Breaking Bad",
    kind: "tv",
    status: "watched",
    rating: 10,
    liked: ["characters", "tone"],
    disliked: [],
    recommend: true,
    note: "Every season earns its ending; the quiet episodes are the best ones.",
    vibes: ["mood:tense", "era:2000s"],
  },
  {
    query: "Frieren",
    kind: "anime",
    status: "watching",
    rating: 8.5,
    liked: ["animation", "world-building"],
    disliked: ["pacing"],
    recommend: true,
    note: "Cozy and patient, with gorgeous backgrounds.",
    vibes: ["mood:cozy", "era:2020s"],
  },
  {
    query: "Perfect Days",
    kind: "movie",
    status: "watched",
    rating: 9,
    liked: ["tone", "characters"],
    disliked: [],
    recommend: true,
    note: "Almost no plot, and that is the point.",
    vibes: ["mood:cozy", "pacing:slow-burn"],
  },
  {
    query: "The Leftovers",
    kind: "tv",
    status: "dropped",
    rating: 6,
    liked: ["story"],
    disliked: ["pacing"],
    recommend: false,
    note: "Beautiful moments, but I could not take another hour of grief.",
    vibes: ["mood:bleak"],
  },
  {
    query: "Blue Eye Samurai",
    kind: "tv",
    status: "watched",
    rating: 9,
    liked: ["animation", "world-building"],
    disliked: [],
    recommend: true,
    note: "The action is readable and the revenge actually has weight.",
    vibes: ["mood:epic", "theme:revenge"],
  },
];

const FIXTURES = [
  title("tmdb:movie:438631", "movie", "Dune", 2021, ["Science Fiction", "Adventure"], 100, { tmdb: "438631" }),
  title("tmdb:tv:1396", "tv", "Breaking Bad", 2008, ["Drama", "Crime"], 90, { tmdb: "1396" }),
  title("anilist:anime:154587", "anime", "Frieren", 2023, ["Adventure", "Fantasy"], 80, { anilist: "154587" }),
  title("tmdb:movie:976893", "movie", "Perfect Days", 2023, ["Drama"], 70, { tmdb: "976893" }),
  title("tmdb:tv:54344", "tv", "The Leftovers", 2014, ["Drama", "Fantasy"], 60, { tmdb: "54344" }),
  title("tmdb:tv:111803", "tv", "Blue Eye Samurai", 2023, ["Animation", "Action"], 75, { tmdb: "111803" }),
  title("tmdb:movie:329865", "movie", "Arrival", 2016, ["Science Fiction", "Drama"], 85, { tmdb: "329865" }),
  title("tmdb:movie:666277", "movie", "Past Lives", 2023, ["Romance", "Drama"], 72, { tmdb: "666277" }),
  title("tmdb:tv:136315", "tv", "The Bear", 2022, ["Drama", "Comedy"], 88, { tmdb: "136315" }),
  title("anilist:anime:101991", "anime", "Vinland Saga", 2019, ["Action", "Adventure"], 65, { anilist: "101991" }),
];

async function blankProfileInterview() {
  const { raw, file, dir } = makeDb();

  for (const fixture of FIXTURES) seedTitle(raw, fixture);
  for (const item of PERSONA) {
    const fixture = FIXTURES.find((entry) => entry.title === item.query);
    seedCache(raw, item.query, item.kind, fixture);
  }
  raw.close();

  const client = await connect(file);
  try {
    const before = await call(client, "get_taste_profile");
    if (before.rated !== 0) throw new Error("blank profile was not blank");

    // Two chunks of three, the skill's normal ceiling.
    for (let chunk = 0; chunk < 2; chunk += 1) {
      for (const item of PERSONA.slice(chunk * 3, chunk * 3 + 3)) {
        const search = await call(client, "search_metadata", {
          query: item.query,
          kind: item.kind,
          limit: 5,
        });
        const hit = search.hits.find(
          (candidate) => candidate.title === item.query && candidate.kind === item.kind,
        );
        if (!hit) throw new Error(`did not resolve ${item.query}`);

        await call(client, "add_to_library", { titleId: hit.id, status: item.status });
        await call(client, "rate_title", {
          titleId: hit.id,
          rating: item.rating,
          likedAspects: item.liked,
          dislikedAspects: item.disliked,
        });
        await call(client, "set_recommend", { titleId: hit.id, recommend: item.recommend });
        await call(client, "add_note", { titleId: hit.id, note: item.note });
        await call(client, "set_taste_aspects", { titleId: hit.id, vibeTags: item.vibes });
      }

      const review = await call(client, "get_taste_profile");
      console.log(
        `chunk ${chunk + 1}: ${review.rated} rated, ` +
          `top aspects ${review.likedAspects
            .slice(0, 3)
            .map((item) => `${item.value}(${item.count})`)
            .join(", ")}`,
      );
    }

    const preferences = [
      ["dubSub", "sub"],
      ["pacing", "slow-ok"],
      ["sequels", "case-by-case"],
      ["filler", "skip"],
      ["eras", ["2000s", "2020s"]],
      ["formats", ["film", "series", "anime"]],
      ["avoid", ["gore", "bleak endings"]],
      ["notes", "No horror or gore; gentle endings preferred."],
    ];
    for (const [key, value] of preferences) {
      await call(client, "set_taste_preference", { key, value });
    }

    const profile = await call(client, "get_taste_profile");
    if (profile.rated !== 6) throw new Error(`expected 6 rated, got ${profile.rated}`);
    if (profile.preferences.dubSub !== "sub") throw new Error("preference did not round-trip");
    if (!profile.likedAspects.some((item) => item.value === "tone")) {
      throw new Error("profile lost the tone aspect");
    }

    const check = new DatabaseSync(file);
    const bad = check
      .prepare(
        `SELECT COUNT(*) AS n FROM library_entries
         WHERE rating_x2 IS NOT NULL
           AND json_array_length(liked_aspects) = 0
           AND json_array_length(disliked_aspects) = 0`,
      )
      .get();
    if (Number(bad.n) !== 0) throw new Error("a rating without a reason reached the database");

    const pool = await call(client, "build_candidate_pool", { limit: 50 });
    if (pool.count !== 4) throw new Error(`expected 4 unseen candidates, got ${pool.count}`);
    if (pool.candidates.some((item) => item.inLibrary && item.libraryStatus !== "wishlist")) {
      throw new Error("candidate pool leaked a watched/dropped title");
    }
    check.close();

    const picks = pool.candidates.slice(0, 2);
    for (const pick of picks) {
      await call(client, "save_recommendation", {
        titleId: pick.title.id,
        batchId: "sim-interview",
        score: 0.82,
        reason: "Matches your tone and slow-pacing preferences.",
        signals: [
          { key: "aspect:tone", label: "You liked tone on Perfect Days", weight: 0.5 },
          { key: "preference:pacing", label: "slow-ok", weight: 0.3 },
        ],
      });
    }

    const saved = await call(client, "list_recommendations", { batchId: "sim-interview" });
    if (saved.count !== 2) throw new Error(`expected 2 recommendations, got ${saved.count}`);
    if (saved.recommendations.some((rec) => !rec.reason || !rec.signals?.length)) {
      throw new Error("recommendation missing its evidence");
    }

    await call(client, "record_recommendation_feedback", {
      recommendationId: saved.recommendations[0].id,
      verdict: "up",
    });

    console.log(
      `profile: ${profile.rated} rated, average ${profile.averageRating}, ` +
        `${profile.counts.total} entries, preferences ${Object.keys(profile.preferences).length}`,
    );
    console.log(`picks: ${saved.recommendations.map((rec) => rec.title?.title).join(", ")}`);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function sixtyTitleProfile() {
  const { raw, file, dir } = makeDb();
  const aspects = ["story", "characters", "pacing", "animation", "music", "tone", "twist", "world-building"];

  for (let index = 0; index < 60; index += 1) {
    const id = `tmdb:movie:${1000 + index}`;
    seedTitle(
      raw,
      title(id, "movie", `Library ${index + 1}`, 1990 + (index % 35), ["Drama", "Science Fiction"], 100 - index, {
        tmdb: String(1000 + index),
      }),
    );

    let status = "watched";
    let rating = null;
    let liked = [];
    let disliked = [];
    if (index >= 40 && index < 50) status = "wishlist";
    if (index >= 50) {
      status = "dropped";
      rating = 6;
      liked = ["story"];
      disliked = ["pacing"];
    } else if (status === "watched") {
      rating = 7 + ((index % 6) / 2);
      liked = [aspects[index % aspects.length], aspects[(index + 3) % aspects.length]];
      if (index % 5 === 0) disliked = ["pacing"];
    }

    raw.prepare(
      `INSERT INTO library_entries (title_id, status, rating_x2, recommend, rewatch_count,
         last_watched_at, note, liked_aspects, disliked_aspects, vibe_tags, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      status,
      rating == null ? null : Math.round(rating * 2),
      rating != null && rating >= 8.5 ? 1 : 0,
      index % 4 === 0 ? 1 : 0,
      `20${20 + (index % 5)}-06-01`,
      index % 7 === 0 ? "A quiet, patient film." : null,
      JSON.stringify(liked),
      JSON.stringify(disliked),
      JSON.stringify(index % 2 === 0 ? ["mood:cozy"] : ["mood:epic"]),
      now,
      now,
    );
  }

  for (let index = 0; index < 20; index += 1) {
    seedTitle(
      raw,
      title(
        `tmdb:movie:${2000 + index}`,
        "movie",
        `Unseen ${index + 1}`,
        2000 + (index % 25),
        ["Drama", "Science Fiction"],
        80 - index,
        { tmdb: String(2000 + index) },
      ),
    );
  }
  raw.close();

  const client = await connect(file);
  try {
    const pool = await call(client, "build_candidate_pool", { limit: 200 });
    if (pool.count !== 30) throw new Error(`expected 30 candidates, got ${pool.count}`);
    if (pool.candidates.some((item) => item.libraryStatus === "watched" || item.libraryStatus === "dropped")) {
      throw new Error("60-title pool leaked a watched/dropped title");
    }

    const run = await call(client, "generate_recommendations", {
      limit: 20,
      includeProviders: false,
    });
    if (run.candidates.length !== 20) {
      throw new Error(`expected 20 ranked candidates, got ${run.candidates.length}`);
    }
    if (run.candidates.some((candidate) => candidate.signals.length < 3)) {
      throw new Error("a candidate carried fewer than three signals");
    }

    const library = await call(client, "list_library", { limit: 5000 });
    const owned = new Set(library.rows.map((row) => row.titleId));
    if (run.candidates.some((candidate) => owned.has(candidate.title.id))) {
      throw new Error("the engine recommended an owned title");
    }

    const weights = await call(client, "get_taste_weights");
    if (!weights.weights.length) throw new Error("the engine stored no weights");
    await call(client, "recompute_taste_weights");

    for (const pick of run.candidates.slice(0, 3)) {
      await call(client, "save_recommendation", {
        id: pick.recommendationId,
        titleId: pick.title.id,
        batchId: run.runId,
        rationale: "Deterministic engine pick; the rationale is the agent's summary of the signals.",
        confidence: pick.confidence,
        source: pick.source,
      });
    }

    const saved = await call(client, "list_recommendations", { batchId: run.runId });
    if (saved.count !== 20) throw new Error(`expected 20 stored recommendations, got ${saved.count}`);
    if (saved.recommendations.slice(0, 3).some((rec) => !rec.rationale)) {
      throw new Error("the agent rationale did not persist");
    }

    const top = run.candidates[0];
    const before = top.score;
    await call(client, "record_recommendation_feedback", {
      recommendationId: top.recommendationId,
      verdict: "down",
      note: "Not this one.",
    });
    const second = await call(client, "generate_recommendations", {
      limit: 20,
      includeProviders: false,
    });
    const again = second.candidates.find((candidate) => candidate.title.id === top.title.id);
    if (again && again.score >= before) {
      throw new Error("rejecting the top pick did not lower its score");
    }

    await call(client, "reset_taste_weights");
    console.log(
      `60-title profile: engine ${run.candidates.length} candidates, ` +
        `top ${top.title.title} ${before.toFixed(3)} -> ${again ? again.score.toFixed(3) : "dropped"}, ` +
        `${weights.weights.length} weights`,
    );
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

await blankProfileInterview();
await sixtyTitleProfile();
console.log("SKILL SIMULATION: PASS");
