# Changelog

## 1.0.0 — 2026-12-14

The first complete local-first release.

### Metadata and search

- Tauri 2 desktop app (Linux, macOS, Windows) plus an Android build target.
- One normalized `Title` model across TMDB films/series and AniList anime.
- Search with kind filters, posters, warnings, TTL merge cache and detail enrichment.
- Exact provider-id dedupe and conservative title/year/family merge rules.

### Library and taste

- Statuses: wishlist, watching, watched, dropped.
- 1–10 ratings in half steps, with a mandatory liked/disliked aspect as the reason.
- Closed aspect vocabulary: story, characters, pacing, animation, music, tone, twist, world-building.
- Free-form vibe tags, recommend flag, rewatch count, last-watched date and one note.
- Filterable, virtualized shelf with a shelf editor on every detail page.
- CSV/JSON/paste import with provider-id matching, a review queue, manual matching and held ratings.

### Recommendations

- Deterministic local engine with learned aspect and feature weights.
- Candidate generation from the shelf, TMDB recommendations/similar and AniList recommendations.
- Hard exclusion of owned titles; every candidate carries a score, confidence, source and at least
  three signals with evidence from the person's own ratings.
- Feedback recomputes the weights and lowers rejected titles; reset and recompute tools.
- Inbox, watchlist queue and live sync from MCP writes, with toasts and a next-up card.
- Related titles on detail pages.

### Agents

- Local stdio MCP server, 22 tools, shared SQLite with WAL and busy retries.
- `--print-config` and one-command `--install-agents` for Claude Code, OpenCode and Gemini CLI,
  with config backups.
- Portable ReelMind skill with interview, taxonomy, import and recommendation protocols.
- Two-agent gate: blank profile interview and a 60-title recommendation run.

### Data and privacy

- OS keychain for the TMDB key, with a 0600 SQLite fallback and a visible storage state.
- Full JSON export/import of the library and profile (no secrets), with a backup before import.
- Automatic pre-migration backups, corruption quarantine, owner-only database permissions.
- Local-only by default; documented data egress list in `PRIVACY.md`.

### Packaging

- deb + AppImage, NSIS + MSI, universal dmg, Android APK/AAB.
- MCP sidecar inside the desktop installers.
- Signed updater artifacts, release matrix and checks workflow.
- v1.0.0 tag.

### Known limits

- Cross-provider dedupe between an AniList anime and a TMDB series is heuristic (normalized title +
  year + family); exact provider-id collisions always merge, and no id is guessed.
- Android can browse, rate and keep the library, but the MCP server is desktop-only because agents
  run in a terminal on the same machine.
- The SQLite library is not encrypted at rest; use full-disk encryption on a shared machine.
- Windows and macOS installers are produced by CI; signing/notarization needs the certificates
  described in `docs/PACKAGING.md`.
