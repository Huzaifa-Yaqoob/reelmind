# ReelMind

A local-first, AI-native film, series and anime library for Windows, macOS, Linux and Android.

**ReelMind 1.0.0** is the complete local loop: one normalized metadata model, a shelf you own,
structured taste capture, a deterministic explainable recommendation engine, an inbox that updates
live when an agent writes, and a local MCP server plus portable skill for Claude Code, OpenCode and
Gemini CLI. No account, no telemetry, no cloud.

## Install

Download the installer for your platform from the latest GitHub release:

- Windows: NSIS `.exe` or MSI
- macOS: universal `.dmg` (unsigned until signing certificates are configured)
- Linux: `.deb` or `.AppImage`
- Android: `.apk` / `.aab` (browsing and the library; the MCP server is desktop-only)

Then:

1. Open ReelMind and add a free TMDB key in **Settings → TMDB**.
2. Connect an agent once: `reelmind-mcp --install-agents` (or paste `--print-config`).
3. Ask the agent for three things to watch. The picks appear in **Inbox** live.

From a checkout, use `pnpm install && pnpm dev` instead; the first run builds the MCP sidecar.

## Requirements

- Node 22.5+ (Node 24 recommended) and pnpm
- Rust 1.88+ (stable) with `cargo`
- Bun (builds the single-file MCP sidecar; the first `pnpm dev` and packaging need it)
- Linux only: `webkit2gtk-4.1`, `libsoup-3.0`, `gtk+-3.0`, `librsvg2`
- A free TMDB API key (v3 key or v4 read token) for films and series. AniList needs no key.

## Run

```bash
pnpm install
pnpm dev          # tauri dev: Vite on :1420 + the Rust backend
pnpm dev:web      # frontend only, for layout work (Tauri commands will fail)
```

Add your TMDB key in the app: **Settings → TMDB → Save key**. It goes into the **OS keychain**
(Secret Service, macOS Keychain, Windows Credential Manager) and never leaves the machine. If the
keychain is unavailable, ReelMind falls back to the local SQLite file with `0600` permissions and
says so in Settings. `REELMIND_TMDB_KEY` or `TMDB_API_KEY` also work as environment fallbacks.

## Where things live

| Path | Purpose |
| --- | --- |
| `src/` | React + TypeScript UI. Talks to Rust only through `invoke`. |
| `src-tauri/src/model.rs` | The normalized `Title` model — the only shape the UI renders. |
| `src-tauri/src/providers/` | TMDB and AniList adapters plus the merge/dedupe pass. |
| `src-tauri/src/library.rs` | The person's shelf: status, rating, aspect vocabulary, filters. |
| `src-tauri/src/import.rs` | CSV/JSON parsing, id-first matching, review queue and commit. |
| `packages/mcp-server/` | Local stdio MCP server over the same database. |
| `skills/reelmind/` | Portable agent skill: interview, import, taxonomy and recommendation protocols. |
| `src-tauri/src/db.rs` | App-data database path, PRAGMAs, migration runner. |
| `src-tauri/migrations/` | Numbered SQL. Never edit an applied file. |

## Library and taste

A library entry is keyed on the local title id. It carries one of four statuses
(`wishlist`, `watching`, `watched`, `dropped`), an optional rating, a recommend-to-a-friend flag,
rewatch count, last-watched date, free-text note, and three tag lists.

The taste vocabulary is closed on purpose: `story`, `characters`, `pacing`, `animation`, `music`,
`tone`, `twist`, `world-building`. Liked and disliked aspects are stored as words from that list, so
the same word means the same thing across every title and the later MCP server can read it. Vibe
tags stay free-form (up to eight, 32 characters each).

Two invariants hold in Rust and in the database:

- a rating is a half step from 1.0 to 10.0, and
- a rating carries at least one liked or disliked aspect.

Import accepts pasted CSV, pasted JSON, or a file. It matches provider ids first, then a unique
normalized title + year + kind in the local store. Ambiguous rows stay in the review queue; the
batch is persisted, so closing the window does not lose it. Ratings that arrive without a reason are
imported without the rating and reported, rather than inventing a reason.

## Bulk import shape

CSV headers are forgiving. Recognised names include `title`/`name`, `year`, `kind`/`type`,
`status`, `rating`, `liked`, `disliked`, `vibes`/`tags`, `note`, `recommend`, and
`tmdb_id`/`imdb_id`/`anilist_id`/`mal_id`. JSON takes the same keys, either as an array or under an
`items` key. A `5/5` rating is converted to the 10-point scale; a plain number is read as 1–10.

The database is created on first run at the OS app-data directory:

- Linux: `~/.local/share/com.reelmind.client/reelmind.db`
- macOS: `~/Library/Application Support/com.reelmind.client/reelmind.db`
- Windows: `%APPDATA%\com.reelmind.client\reelmind.db`

An existing library from the pre-1.0 `com.reelmind.app` folder is copied once into the new
`com.reelmind.client` folder. The exact path is shown in Settings. WAL mode and a busy timeout let
the MCP server read and write the same file while the app is running. The database is created with
owner-only permissions, backed up before every migration, and quarantined (not deleted) if it fails
an integrity check.

## Local MCP server

`packages/mcp-server` is a TypeScript MCP server over stdio. It reads and writes the same SQLite
file the app uses, so an agent can search, add, rate, note and recommend titles while the app is
open. It uses Node's built-in `node:sqlite` (no native addon) and also compiles to a single Bun
binary.

```bash
pnpm mcp:build                                  # dist/index.js
pnpm mcp:test                                   # 54 tests against the app's migrations
pnpm --filter @reelmind/mcp-server build:binary # dist/reelmind-mcp
node packages/mcp-server/dist/index.js --print-config
```

`--print-config` emits pasteable config for Claude Code, OpenCode and Gemini CLI, pointed at this
checkout and the app database. The full tool reference, envelopes and invariants are in
`packages/mcp-server/README.md`.

The server never migrates the database: the app owns the schema, and the server checks
`schema_version` and stops with a clear message when the app needs to be opened once after an
upgrade.

The recommendation engine is local, deterministic and inspectable: unseen candidates plus TMDB
recommendations/similar and AniList recommendations, scored by learned aspect and feature weights,
with every candidate carrying a score, confidence, source and at least three signals. Rejecting a
pick recomputes the weights and measurably lowers the next round.

The app's **Inbox** reads the same tables and refreshes live: the Rust side polls a cheap database
fingerprint and emits an event when the MCP server writes, so new picks appear with a toast instead
of a restart. The **Watchlist queue** orders the agent's picks by engine score and then your own
wishlist, with a next-up card. Rejections in the app store a structured reason (`too-slow`,
`too-violent`, `not-my-genre`, and so on) that the engine turns into a targeted weight adjustment.

## Agent skill

`skills/reelmind` is the judgment layer: a portable `SKILL.md` plus five references that tell any
capable agent how to interview a person, import a history, fill the taste taxonomy, and recommend
with evidence from their own notes. It never invents ratings and never recommends something already
watched or dropped.

```bash
pnpm skill:check                 # frontmatter, vocabulary, tool names, installer dry run
pnpm skill:simulate              # blank interview + 60-title recommendation, through real MCP calls
pnpm skill:install --dry-run     # show the Claude / OpenCode / Gemini destinations
pnpm skill:install               # symlink into the three user skill folders
pnpm skill:install --project     # project-local copies instead
```

The installer supports `--copy`, `--force` (backs up an existing install, never deletes it), and
`--target claude,opencode,gemini`. The skill assumes the MCP server above is configured.

## Packaging and agent setup

The MCP server ships as a Tauri sidecar and the npm bundle. One command connects the installed
agents:

```bash
reelmind-mcp --install-agents          # detect Claude Code, OpenCode and Gemini CLI
reelmind-mcp --install-agents --dry-run
reelmind-mcp --print-config            # manual JSON instead
```

The installer backs up each config before merging. Desktop bundles (deb/AppImage, NSIS/MSI,
universal dmg) and Android APK/AAB are configured in `src-tauri/tauri.conf.json` and built by the
release matrix in `.github/workflows/release.yml`, with signed updater artifacts. The full
prerequisites, signing, notarization and Android notes are in
[`docs/PACKAGING.md`](docs/PACKAGING.md).

## Your data

- **Export** in Settings writes one JSON file with every title, shelf entry, recommendation, feedback
  row and preference. The TMDB key is never included.
- **Import** merges that file back, replaces matching ids, leaves absent titles alone, and writes a
  consistent backup first.
- A pre-migration backup (`reelmind.db.backup-*`) is created automatically before every schema
  change.
- Deleting the app-data folder removes everything; see `PRIVACY.md` for the keychain entry too.

## Documentation

| Document | What it covers |
| --- | --- |
| [`PRIVACY.md`](PRIVACY.md) | what leaves the device, key storage, local files, deletion |
| [`docs/PACKAGING.md`](docs/PACKAGING.md) | bundles, signing, notarization, updater, Android |
| [`packages/mcp-server/README.md`](packages/mcp-server/README.md) | every MCP tool, envelopes, config |
| [`skills/reelmind/README.md`](skills/reelmind/README.md) | skill install and protocols |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | branch/commit conventions, verification, agent-driven work |
| [`CHANGELOG.md`](CHANGELOG.md) | the 1.0.0 feature set and known limits |

## Checks

```bash
pnpm build                      # tsc --noEmit + vite build
cd src-tauri && cargo test      # schema, store, providers, library invariants, import matching
cd src-tauri && cargo clippy --all-targets -- -D warnings
```

The suite includes a 5,000-row shelf query, a 100-title import that carries a rating and a reason
for every row, a pre-migration backup test, a corrupt-database recovery test, and a contract test
for every MCP tool. Current counts: **55 Rust tests**, **54 MCP tests**, clean clippy and builds.

Live smoke test against the real providers (network + a TMDB key). It proves one normalized
`Title` covers a film, a series and an anime, and that all three land in the same table:

```bash
cd src-tauri
REELMIND_TMDB_KEY=... cargo test --test live_providers -- --ignored --nocapture
```
