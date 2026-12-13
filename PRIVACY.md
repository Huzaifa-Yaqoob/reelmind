# Privacy

ReelMind is local-first. There is no account, no telemetry, no crash reporting and no analytics.
The database, ratings, notes, taste profile and recommendation history stay on the machine.

## What leaves the device

Only metadata requests, and only when the app or an agent needs metadata:

| Destination | What is sent | Why |
| --- | --- | --- |
| `api.themoviedb.org` | search query or title id, language, page, the TMDB API key | film and series metadata |
| `image.tmdb.org` | the poster/backdrop path | artwork |
| `graphql.anilist.co` | search query or AniList id | anime metadata |
| `s4.anilist.co` / `img.anili.st` | the cover/banner URL | artwork |

No title ids, ratings, notes or taste data are sent to either provider. The provider sees the
public query (for example “dune”) and the network address, the same as a normal search on their
site. AniList needs no key.

The webview content security policy restricts images to those two CDNs and the app itself, and
blocks arbitrary remote scripts.

## API keys

The TMDB key is stored in the **OS keychain** (Secret Service on Linux, Keychain on macOS,
Credential Manager on Windows) under the service `com.reelmind.client`.

If the keychain is unavailable — a headless Linux session, a locked keyring, or Android — the app
falls back to the local SQLite `settings` table with owner-only (`0600`) permissions and says so in
Settings. Pre-1.0 keys stored in SQLite are moved to the keychain on the next launch when possible.
The key is never included in an export.

The MCP server reads the same keychain entry when it can (`secret-tool`, `security`, or PowerShell),
then falls back to the settings table or `REELMIND_TMDB_KEY`.

## Local files

The app-data directory contains:

- `reelmind.db` (+ `-wal`, `-shm`) — the library, ratings, notes, recommendations, preferences.
- `reelmind.db.backup-*` — automatic pre-migration backups.
- `reelmind.db.before-import-*` — backups made before a data import.
- WebView cache and storage (Chromium/WebKit cache files managed by Tauri).

The SQLite file is **not encrypted at rest** by ReelMind. Use full-disk encryption if the machine is
shared. The keychain protects the API key, not the library.

## MCP and agents

The MCP server is a local stdio process. It does not listen on a network port and has no
authentication because there is no remote surface. It reads and writes the same database, and it
can fetch the same provider metadata when a tool is called. Anything the agent itself does outside
those tools (its own telemetry, its own web access) is outside ReelMind's control.

## Export, import and deletion

- **Export** writes one JSON file with the library and profile, but never the API key.
- **Import** merges, writes a backup first, and never deletes titles that are not in the file.
- **Delete everything**: quit ReelMind and remove the app-data directory
  (`~/.local/share/com.reelmind.client` on Linux, `~/Library/Application Support/com.reelmind.client`
  on macOS, `%APPDATA%\com.reelmind.client` on Windows). Remove the keychain entry
  `com.reelmind.client` / `tmdb_api_key` with the OS keychain tool if desired.

An existing `com.reelmind.app` folder from a pre-1.0 build is copied once into the new folder; remove
the old one after confirming the new install works.
