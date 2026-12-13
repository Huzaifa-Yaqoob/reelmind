import { execFileSync } from "node:child_process";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { now } from "./db.js";
import { rateTitle } from "./library.js";
import { createTempDb, removeTempDb, seedTitle } from "./test-helpers.js";

const packageDir = path.resolve(import.meta.dirname, "..");
let db: ReturnType<typeof createTempDb>;
let client: Client;

function parse(result: Awaited<ReturnType<Client["callTool"]>>): {
  ok: boolean;
  data?: Record<string, unknown>;
  error?: { code: string; message: string };
} {
  const text = result.content?.find?.((item) => item.type === "text")?.text ?? "{}";
  return JSON.parse(text);
}

async function call(name: string, args: Record<string, unknown> = {}) {
  const payload = parse(await client.callTool({ name, arguments: args }));
  expect(payload.ok, `${name} should succeed: ${payload.error?.message ?? ""}`).toBe(true);
  return payload.data ?? {};
}

beforeAll(async () => {
  execFileSync(process.execPath, [path.join(packageDir, "scripts", "bundle.mjs")], {
    cwd: packageDir,
    stdio: "ignore",
  });

  db = createTempDb();
  db.raw
    .prepare("INSERT INTO settings (key, value, updated_at) VALUES ('tmdb_api_key', 'test', 1)")
    .run();

  for (let index = 0; index < 8; index += 1) {
    seedTitle(db, {
      id: `tmdb:movie:${100 + index}`,
      title: `Fixture ${index}`,
      kind: "movie",
      year: 2000 + index,
      genres: index % 2 === 0 ? ["Drama"] : ["Action"],
      popularity: 50 - index,
      tmdb: String(100 + index),
    });
  }

  for (let index = 0; index < 6; index += 1) {
    rateTitle(db, `tmdb:movie:${100 + index}`, 8.5, ["story", "tone"]);
  }

  // Mark the fixtures enriched so get_title never falls through to a provider.
  db.raw.prepare("UPDATE titles SET enriched_at = ?").run(now());

  const cached = {
    id: "tmdb:movie:100",
    kind: "movie",
    title: "Fixture 0",
    year: 2000,
    genres: ["Drama"],
    popularity: 50,
    source: "tmdb",
    externalIds: { tmdb: "100" },
  };
  db.raw
    .prepare(
      `INSERT INTO provider_cache (provider, cache_key, body, fetched_at, expires_at)
       VALUES ('merged', 'v2|fixture 0|movie|full', ?, ?, ?)`,
    )
    .run(JSON.stringify([cached]), now(), now() + 3600);

  const transport = new StdioClientTransport({
    command: "node",
    args: [path.join(packageDir, "dist", "index.js"), "--db", db.path],
    env: { ...process.env, REELMIND_DISABLE_KEYCHAIN: "1" },
    stderr: "pipe",
  });
  client = new Client({ name: "reelmind-contract", version: "0.0.0" });
  await client.connect(transport);
}, 30_000);

afterAll(async () => {
  await client?.close();
  if (db) removeTempDb(db);
});

describe("MCP contract on a fixture database", () => {
  it("exposes the full frozen tool surface", async () => {
    const tools = await client.listTools();
    expect(tools.tools).toHaveLength(22);
    expect(tools.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        "search_metadata",
        "get_title",
        "list_library",
        "get_taste_profile",
        "get_history_stats",
        "build_candidate_pool",
        "list_recommendations",
        "get_recommendation",
        "add_to_library",
        "set_status",
        "rate_title",
        "set_taste_aspects",
        "add_note",
        "record_history",
        "set_taste_preference",
        "set_recommend",
        "save_recommendation",
        "record_recommendation_feedback",
        "generate_recommendations",
        "get_taste_weights",
        "recompute_taste_weights",
        "reset_taste_weights",
      ]),
    );
  });

  it("reads from the fixture database", async () => {
    const search = await call("search_metadata", { query: "Fixture 0", kind: "movie" });
    expect(search.cached).toBe(true);
    expect((search.hits as Array<{ id: string }>)[0]?.id).toBe("tmdb:movie:100");

    const title = await call("get_title", { titleId: "tmdb:movie:100" });
    expect((title.title as { title: string }).title).toBe("Fixture 0");

    const library = await call("list_library", { limit: 10 });
    expect(library.total).toBe(6);

    const profile = await call("get_taste_profile");
    expect(profile.rated).toBe(6);

    const stats = await call("get_history_stats");
    expect(stats.watched).toBe(6);

    const pool = await call("build_candidate_pool", { limit: 10 });
    expect(pool.count).toBe(2);

    const recommendations = await call("list_recommendations", { limit: 10 });
    expect(recommendations.count).toBe(0);

    const weights = await call("get_taste_weights");
    expect(Array.isArray(weights.weights)).toBe(true);
  });

  it("writes through the same envelope and keeps the invariants", async () => {
    await call("add_to_library", { titleId: "tmdb:movie:106", status: "wishlist" });
    await call("set_status", { titleId: "tmdb:movie:106", status: "watched" });
    await call("rate_title", {
      titleId: "tmdb:movie:106",
      rating: 8,
      likedAspects: ["story"],
    });
    await call("set_taste_aspects", { titleId: "tmdb:movie:106", vibeTags: ["mood:cozy"] });
    await call("add_note", { titleId: "tmdb:movie:106", note: "Contract note." });
    await call("set_recommend", { titleId: "tmdb:movie:106", recommend: true });
    await call("record_history", { titleId: "tmdb:movie:106", rewatch: true });
    await call("set_taste_preference", { key: "dubSub", value: "sub" });

    const saved = await call("save_recommendation", {
      titleId: "tmdb:movie:106",
      batchId: "contract",
      score: 0.8,
      reason: "Fixture reason.",
      signals: [{ key: "aspect:story", kind: "aspect", label: "Story", weight: 0.6 }],
    });
    const id = saved.id as string;

    const read = await call("get_recommendation", { recommendationId: id });
    expect((read.status as string)).toBe("new");

    await call("record_recommendation_feedback", {
      recommendationId: id,
      verdict: "down",
      reason: "too-slow",
      note: "Contract rejection.",
    });

    const dismissed = await call("get_recommendation", { recommendationId: id });
    expect(dismissed.status).toBe("dismissed");

    const run = await call("generate_recommendations", { limit: 5, includeProviders: false });
    expect(run.candidates as unknown[]).toHaveLength(1);

    await call("recompute_taste_weights");
    await call("reset_taste_weights");
  });

  it("returns a structured error for a missing recommendation", async () => {
    const payload = parse(
      await client.callTool({ name: "get_recommendation", arguments: { recommendationId: "rec_missing" } }),
    );
    expect(payload.ok).toBe(false);
    expect(payload.error?.code).toBe("NOT_FOUND");
  });
});
