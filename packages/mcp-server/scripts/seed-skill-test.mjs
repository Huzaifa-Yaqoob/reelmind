#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

/**
 * Seeds the two databases used by the skill's two-agent test gate.
 *   node scripts/seed-skill-test.mjs blank /tmp/blank.db
 *   node scripts/seed-skill-test.mjs sixty /tmp/sixty.db
 */

const packageDir = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(packageDir, "..", "..");
const migrations = path.join(repo, "src-tauri", "migrations");
const now = Math.floor(Date.now() / 1000);

const [mode, target] = process.argv.slice(2);
if (!["blank", "sixty"].includes(mode) || !target) {
  console.error("usage: seed-skill-test.mjs blank|sixty <db path>");
  process.exit(2);
}

fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
fs.rmSync(target, { force: true });

const raw = new DatabaseSync(target);
raw.exec("CREATE TABLE schema_version (version TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)");
for (const name of fs.readdirSync(migrations).filter((n) => n.endsWith(".sql")).sort()) {
  raw.exec(fs.readFileSync(path.join(migrations, name), "utf8"));
  raw.prepare("INSERT INTO schema_version (version, applied_at) VALUES (?, ?)").run(
    name.replace(/\.sql$/, ""),
    now,
  );
}
raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('tmdb_api_key', 'test-key', ?)").run(now);

function title(id, kind, name, year, genres, popularity, externalIds) {
  return { id, kind, title: name, year, genres, popularity, source: id.split(":")[0], externalIds };
}

function seedTitle(item) {
  raw.prepare(
    `INSERT INTO titles (id, kind, title, year, genres, popularity, source, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(item.id, item.kind, item.title, item.year, JSON.stringify(item.genres), item.popularity, item.source, now);
  for (const [provider, value] of Object.entries(item.externalIds)) {
    raw.prepare("INSERT INTO title_ids (provider, external_id, title_id) VALUES (?, ?, ?)").run(
      provider,
      value,
      item.id,
    );
  }
}

function seedCache(query, kind, item) {
  const body = JSON.stringify([item]);
  for (const key of [
    `v2|${query.toLowerCase()}|all|full`,
    `v2|${query.toLowerCase()}|${kind}|full`,
  ]) {
    raw.prepare(
      `INSERT INTO provider_cache (provider, cache_key, body, fetched_at, expires_at)
       VALUES ('merged', ?, ?, ?, ?)`,
    ).run(key, body, now, now + 86_400);
  }
}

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

if (mode === "blank") {
  for (const item of FIXTURES) {
    seedTitle(item);
    seedCache(item.title, item.kind, item);
  }
  raw.close();
  console.log(target);
  process.exit(0);
}

// sixty: 40 watched, 10 wishlist, 10 dropped, plus 20 unseen.
const aspects = ["story", "characters", "pacing", "animation", "music", "tone", "twist", "world-building"];

for (let index = 0; index < 60; index += 1) {
  const id = `tmdb:movie:${1000 + index}`;
  seedTitle(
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
    `202${index % 6}-06-01`,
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
console.log(target);
