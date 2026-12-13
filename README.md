# ReelMind

A local-first, AI-native movie and anime app. Tauri 2 for Windows, macOS, Linux and Android.

Phase 1 is the walking skeleton: a Tauri shell, one SQLite store, two metadata providers behind a
single normalized model, and a search + detail screen that renders only that model.

## Requirements

- Node 20+ and pnpm
- Rust 1.77+ (stable) with `cargo`
- Linux only: `webkit2gtk-4.1`, `libsoup-3.0`, `gtk+-3.0`, `librsvg2`
- A free TMDB API key (v3 key or v4 read token) for films and series. AniList needs no key.

## Run

```bash
pnpm install
pnpm dev          # tauri dev: Vite on :1420 + the Rust backend
pnpm dev:web      # frontend only, for layout work (Tauri commands will fail)
```

Add your TMDB key in the app: **Settings → TMDB → Save key**. It is stored in the local SQLite
`settings` table and never leaves the machine. `REELMIND_TMDB_KEY` or `TMDB_API_KEY` also work as
environment fallbacks for development.

## Where things live

| Path | Purpose |
| --- | --- |
| `src/` | React + TypeScript UI. Talks to Rust only through `invoke`. |
| `src-tauri/src/model.rs` | The normalized `Title` model — the only shape the UI renders. |
| `src-tauri/src/providers/` | TMDB and AniList adapters plus the merge/dedupe pass. |
| `src-tauri/src/db.rs` | App-data database path, PRAGMAs, migration runner. |
| `src-tauri/migrations/` | Numbered SQL. Never edit an applied file. |

The database is created on first run at the OS app-data directory:

- Linux: `~/.local/share/com.reelmind.app/reelmind.db`
- macOS: `~/Library/Application Support/com.reelmind.app/reelmind.db`
- Windows: `%APPDATA%\com.reelmind.app\reelmind.db`

The exact path is shown in Settings. WAL mode and a busy timeout mean the future MCP server can open
the same file while the app is running.

## Checks

```bash
pnpm build                      # tsc --noEmit + vite build
cd src-tauri && cargo test      # unit tests: schema, store round-trip, provider mapping, dedupe
cd src-tauri && cargo clippy --all-targets -- -D warnings
```

Live smoke test against the real providers (network + a TMDB key). It proves one normalized
`Title` covers a film, a series and an anime, and that all three land in the same table:

```bash
cd src-tauri
REELMIND_TMDB_KEY=... cargo test --test live_providers -- --ignored --nocapture
```
