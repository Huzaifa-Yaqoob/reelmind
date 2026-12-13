import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const packageDir = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(packageDir, "..", "..");
const migrations = path.join(repo, "src-tauri", "migrations");
const target = process.env.REELMIND_E2E_DB;
const dir = target ? path.dirname(target) : fs.mkdtempSync(path.join(os.tmpdir(), "reelmind-mcp-e2e-"));
const dbPath = target ?? path.join(dir, "reelmind.db");
if (target) fs.rmSync(target, { force: true });

const raw = new DatabaseSync(dbPath);
raw.exec("CREATE TABLE schema_version (version TEXT PRIMARY KEY, applied_at INTEGER NOT NULL)");
for (const name of fs.readdirSync(migrations).filter((n) => n.endsWith(".sql")).sort()) {
  raw.exec(fs.readFileSync(path.join(migrations, name), "utf8"));
  raw.prepare("INSERT INTO schema_version (version, applied_at) VALUES (?, ?)").run(
    name.replace(/\.sql$/, ""),
    Math.floor(Date.now() / 1000),
  );
}
const now = Math.floor(Date.now() / 1000);
raw.prepare(
  "INSERT INTO titles (id, kind, title, year, genres, popularity, source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
).run("tmdb:movie:438631", "movie", "Dune", 2021, '["Science Fiction","Adventure"]', 100, "tmdb", now);
raw.prepare("INSERT INTO title_ids (provider, external_id, title_id) VALUES (?, ?, ?)").run(
  "tmdb",
  "438631",
  "tmdb:movie:438631",
);
raw.prepare(
  "INSERT INTO titles (id, kind, title, year, genres, popularity, source, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
).run("tmdb:movie:693134", "movie", "Dune: Part Two", 2024, '["Science Fiction","Adventure"]', 95, "tmdb", now);
raw.prepare("INSERT INTO title_ids (provider, external_id, title_id) VALUES (?, ?, ?)").run(
  "tmdb",
  "693134",
  "tmdb:movie:693134",
);
raw.close();

const transport = new StdioClientTransport({
  command: "node",
  args: [path.join(packageDir, "dist/index.js")],
  env: { ...process.env, REELMIND_DB_PATH: dbPath },
  stderr: "pipe",
});

const client = new Client({ name: "reelmind-e2e", version: "0.0.0" });
await client.connect(transport);

function payload(result) {
  const text = result.content?.find?.((item) => item.type === "text")?.text ?? "{}";
  return JSON.parse(text);
}

const tools = await client.listTools();
console.log("tools:", tools.tools.length);
console.log(tools.tools.map((tool) => tool.name).join(", "));
if (tools.tools.length !== 18) throw new Error(`expected 18 tools, got ${tools.tools.length}`);

const add = payload(
  await client.callTool({
    name: "add_to_library",
    arguments: { titleId: "tmdb:movie:438631", status: "wishlist" },
  }),
);
console.log("add:", add.ok, add.data.status);
if (!add.ok || add.data.status !== "wishlist") throw new Error("add failed");

const rated = payload(
  await client.callTool({
    name: "rate_title",
    arguments: { titleId: "tmdb:movie:438631", rating: 8.5, likedAspects: ["story", "music"] },
  }),
);
console.log("rate:", rated.ok, rated.data.status, rated.data.rating, rated.data.likedAspects);
if (!rated.ok || rated.data.rating !== 8.5 || rated.data.status !== "watched") {
  throw new Error("rate failed");
}

const refused = payload(
  await client.callTool({
    name: "rate_title",
    arguments: { titleId: "tmdb:movie:693134", rating: 9 },
  }),
);
console.log("refused rating:", refused.ok, refused.error?.code, refused.error?.message);
if (refused.ok || refused.error?.code !== "VALIDATION") throw new Error("rating invariant failed");

const listed = payload(await client.callTool({ name: "list_library", arguments: {} }));
console.log("list:", listed.ok, listed.data.total, listed.data.rows[0].title);
if (!listed.ok || listed.data.total !== 1) throw new Error("list failed");

const pref = payload(
  await client.callTool({
    name: "set_taste_preference",
    arguments: { key: "dubSub", value: "sub" },
  }),
);
console.log("preference:", pref.ok, pref.data);
if (!pref.ok || pref.data !== "sub") throw new Error("preference write failed");

const profile = payload(await client.callTool({ name: "get_taste_profile", arguments: {} }));
console.log("profile:", profile.ok, profile.data.rated, profile.data.averageRating, profile.data.likedAspects);
if (!profile.ok || profile.data.rated !== 1 || profile.data.preferences.dubSub !== "sub") {
  throw new Error("profile failed");
}

const pool = payload(
  await client.callTool({
    name: "build_candidate_pool",
    arguments: { kinds: ["movie"] },
  }),
);
console.log("pool:", pool.ok, pool.data.count, pool.data.candidates.map((c) => c.title.title));
if (!pool.ok || pool.data.count !== 1 || pool.data.candidates[0].title.title !== "Dune: Part Two") {
  throw new Error("candidate pool failed");
}

const saved = payload(
  await client.callTool({
    name: "save_recommendation",
    arguments: {
      titleId: "tmdb:movie:693134",
      batchId: "e2e",
      score: 0.88,
      reason: "You rate slow, large-scale science fiction highly.",
      signals: [{ key: "genre:science-fiction", label: "Science Fiction", weight: 0.6 }],
    },
  }),
);
console.log("recommendation:", saved.ok, saved.data.id, saved.data.status);
if (!saved.ok || saved.data.status !== "new") throw new Error("save recommendation failed");

const feedback = payload(
  await client.callTool({
    name: "record_recommendation_feedback",
    arguments: { recommendationId: saved.data.id, verdict: "dismiss", note: "Not tonight." },
  }),
);
console.log("feedback:", feedback.ok, feedback.data.verdict);
if (!feedback.ok) throw new Error("feedback failed");

const after = payload(
  await client.callTool({ name: "get_recommendation", arguments: { recommendationId: saved.data.id } }),
);
console.log("after feedback:", after.ok, after.data.status, after.data.feedbackCount);
if (!after.ok || after.data.status !== "dismissed" || after.data.feedbackCount !== 1) {
  throw new Error("feedback status failed");
}

await client.close();

const check = new DatabaseSync(dbPath);
const row = check
  .prepare("SELECT status, rating_x2, liked_aspects FROM library_entries WHERE title_id = ?")
  .get("tmdb:movie:438631");
const rec = check.prepare("SELECT status FROM recommendations WHERE id = ?").get(saved.data.id);
console.log("db library:", row, "db recommendation:", rec);
if (row?.status !== "watched" || row?.rating_x2 !== 17) throw new Error("DB library mismatch");
if (rec?.status !== "dismissed") throw new Error("DB recommendation mismatch");
check.close();

if (!target) fs.rmSync(dir, { recursive: true, force: true });
console.log("MCP end-to-end: PASS", dbPath);
