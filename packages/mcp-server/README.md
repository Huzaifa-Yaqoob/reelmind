# @reelmind/mcp-server

ReelMind's local MCP server. It speaks the Model Context Protocol over **stdio** and reads and
writes the same SQLite database the ReelMind desktop app uses, so the app is the UI and the agent
is the brain. Nothing leaves the machine except the metadata requests ReelMind already makes.

## Before you start

The app owns the schema. Open ReelMind **once** after installing or upgrading so it applies the
pending migration; the server refuses to guess and tells you when the database is behind.

The database path is the app's app-data directory:

| OS | Path |
| --- | --- |
| Linux | `~/.local/share/com.reelmind.client/reelmind.db` |
| macOS | `~/Library/Application Support/com.reelmind.client/reelmind.db` |
| Windows | `%APPDATA%\com.reelmind.client\reelmind.db` |

If the pre-1.0 `com.reelmind.app` database still exists and the new one does not, the server reads the old file until ReelMind opens once and copies it.

Override it with `--db <path>` or `REELMIND_DB_PATH`. The app's Settings screen shows the exact path.

## Build from this repository

```bash
pnpm install
pnpm mcp:build          # tsc + one bundled dist/index.js
pnpm mcp:test           # 54 unit tests against the real migration files
```

Two distributables come out of the package:

```bash
pnpm --filter @reelmind/mcp-server build          # dist/index.js (Node >= 22.5, no native deps)
pnpm --filter @reelmind/mcp-server build:binary   # dist/reelmind-mcp (single Bun-compiled binary)
```

`node:sqlite` is built into Node and Bun, so there is no `better-sqlite3` native addon to install.

## The one-liner for each client

Print pasteable config that points at this exact checkout and database:

```bash
node packages/mcp-server/dist/index.js --print-config
```

It prints one JSON object with a `clients` key for Claude Code, OpenCode and Gemini CLI. The three
fragments are also shown here, using the default database path.

### Claude Code

`.mcp.json` in the project root (or `~/.claude.json` for user scope):

```json
{
  "mcpServers": {
    "reelmind": {
      "command": "node",
      "args": ["/absolute/path/to/packages/mcp-server/dist/index.js"]
    }
  }
}
```

### OpenCode

`opencode.jsonc` (project or global). The command is **one array**, not `command` + `args`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "reelmind": {
      "type": "local",
      "command": ["node", "/absolute/path/to/packages/mcp-server/dist/index.js"],
      "enabled": true
    }
  }
}
```

### Gemini CLI

`~/.gemini/settings.json`:

```json
{
  "mcpServers": {
    "reelmind": {
      "command": "node",
      "args": ["/absolute/path/to/packages/mcp-server/dist/index.js"],
      "timeout": 30000
    }
  }
}
```

If you built the binary, use its absolute path as `command` and drop `args` (keep `--db` if you
use a custom database). `--print-config` already does that for you.

## Tools

Every read tool is safe to call freely. Writes are idempotent except recommendation feedback.

### Reads

| Tool | Returns |
| --- | --- |
| `search_metadata` | TMDB + AniList search results normalized into one `Title`, stored locally. Reads the app's merged cache first. |
| `get_title` | One stored title, its library record, and whether stale details were refreshed. |
| `list_library` | Filtered shelf rows (kind, status, rating, genre, year, text), matching total and status counts. |
| `get_taste_profile` | Status counts, rating average and spread, liked/disliked aspects, vibe tags, top genres, recommend rate, rewatches, global preferences and the closed vocabulary. |
| `get_history_stats` | Watched/watching/wishlist/dropped counts, completion rate, ratings, rewatches, kind mix, watched per year. |
| `build_candidate_pool` | A raw pool of unseen or wishlist titles by kind, genre and year. Not a ranking. |
| `generate_recommendations` | A deterministic run of 20 ranked candidates with scores, confidence, source and at least three signals; hard-excludes the shelf and persists the run. |
| `get_taste_weights` | The stored feature/aspect weights, for inspection. |
| `list_recommendations` | Stored recommendations, best score first. |
| `get_recommendation` | One recommendation with its reason, signals and feedback count. |

### Writes

| Tool | Behaviour |
| --- | --- |
| `add_to_library` | Upserts a shelf row; defaults to `wishlist`; keeps the existing status unless you pass one. |
| `set_status` | Moves between `wishlist`, `watching`, `watched`, `dropped`. |
| `rate_title` | Sets a 1–10 rating in half steps, or `null` to clear. Requires a liked or disliked aspect. Rating a wishlist title promotes it to `watched`. |
| `set_taste_aspects` | Sets liked/disliked aspects and vibe tags; omitted fields stay unchanged. |
| `add_note` | Sets (or clears) the one free-text note, max 4000 characters. |
| `record_history` | Marks watched, sets the last-watched date, optionally counts a rewatch. |
| `set_recommend` | Records the would-recommend-to-a-friend flag independently of a rating. |
| `set_taste_preference` | Stores one global preference (dub/sub, pacing, sequels, filler, eras, studios, formats, avoid, notes). |
| `save_recommendation` | Stores a score, reason and explainable signals; idempotent on `batchId + titleId` or a supplied id. |
| `recompute_taste_weights` | Rebuilds the weights from the library and all feedback. |
| `reset_taste_weights` | Drops the feedback adjustments and rebuilds the base weights. |
| `record_recommendation_feedback` | Records `up`, `down`, `dismiss` or `watched`, plus an optional structured reason (`too-slow`, `too-fast`, `wrong-mood`, `too-violent`, `not-my-genre`, `already-seen`, `other`). A down/reject moves the status and the weights recompute. |

### Invariants the server enforces

- **A rating carries a reason.** At least one liked or disliked aspect from the closed list:
  `story`, `characters`, `pacing`, `animation`, `music`, `tone`, `twist`, `world-building`.
- **A rating is a half step from 1.0 to 10.0.**
- **A wishlist title cannot keep a rating.** `set_status` refuses; `rate_title` promotes it instead.
- **Vibe tags are free-form**, up to 8, 32 characters each.
- **No hidden writes.** A read tool never changes the library; `search_metadata` only upserts the
  metadata it just fetched, exactly like the app.

## Recommendation engine

`generate_recommendations` is local and deterministic. It builds candidates from unseen titles,
TMDB recommendations/similar and AniList recommendations, hard-excludes everything already on the
shelf, and scores each one with inspectable weights:

- per-aspect weights learned from ratings and liked/disliked aspects;
- per-feature weights for genres, keywords, studios, people, era, format and runtime band;
- global preferences for dub/sub, pacing, sequels, filler, eras, studios, formats and avoid;
- a mild novelty bonus so the list is not a top-50 echo chamber;
- a direct penalty when the person rejected the exact title before.

Every candidate carries `score`, `confidence` (high/medium/low), `source` and at least three
signals. The engine stores the run in `engine_runs` and each candidate in `recommendations` with
provenance. Feedback adjusts the weights; `reset_taste_weights` drops the feedback adjustments
without touching the library.

## Response envelope

Success:

```json
{
  "ok": true,
  "data": {}
}
```

Failure (also sets `isError: true`):

```json
{
  "ok": false,
  "error": {
    "code": "VALIDATION",
    "message": "A rating needs at least one structured reason.",
    "hint": "Pick at least one liked or disliked aspect from: story, characters, ...",
    "retryable": false
  }
}
```

Codes: `VALIDATION`, `NOT_FOUND`, `CONFLICT`, `DB_BUSY`, `DB_SCHEMA`, `PROVIDER`, `INTERNAL`.

## Shared-database discipline

- WAL mode, `synchronous=NORMAL`, `busy_timeout=3000`, foreign keys on.
- Every write runs in `BEGIN IMMEDIATE` and is retried up to four times on `SQLITE_BUSY`.
- The server never migrates the schema; it checks the app's `schema_version` and stops with a
  clear message when the app is behind.
- Reads use short-lived prepared statements, so the app stays responsive while the agent works.

## CLI

```bash
reelmind-mcp                          # start the stdio server
reelmind-mcp --print-config           # pasteable config for the three clients
reelmind-mcp --db /path/to/copy.db    # use another database copy
reelmind-mcp --install-agents         # register with Claude Code, OpenCode and Gemini CLI
reelmind-mcp --install-agents --dry-run
reelmind-mcp --help
reelmind-mcp --version
```

Only stdout carries the MCP protocol. Logs go to stderr.

## Verify

```bash
pnpm mcp:test                         # unit tests (migrations, library, taste, recommendations, config)
node packages/mcp-server/scripts/e2e.mjs    # real stdio client: add, rate, refuse, list, recommend
node packages/mcp-server/scripts/smoke.mjs  # read-only against the real app database
```

The e2e script builds a temporary database from the same SQL files the app applies, then drives the
server through a real MCP client.
