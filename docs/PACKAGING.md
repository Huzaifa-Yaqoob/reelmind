# Packaging and release

ReelMind ships from one Tauri 2 codebase. The desktop bundles are built natively on each OS; the
Android bundles come from the Tauri mobile target. The MCP server is a Bun-compiled sidecar so a
clean install already has the agent bridge on disk.

## Artifacts

| Platform | Bundles |
| --- | --- |
| Linux | `.deb`, `.AppImage` (and `.rpm` if `targets: all` is left as is) |
| Windows | NSIS `.exe`, MSI |
| macOS | `.app`, `.dmg` — universal (arm64 + x64) |
| Android | `.apk`, `.aab` |

The updater also produces signed `latest.json` and `.tar.gz`/`.sig` artifacts on desktop.

## Prerequisites

- Node 24 and pnpm 12
- Rust stable with the platform target(s)
- Bun (builds the single-file MCP sidecar)
- Linux only: `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`
- Android only: Java 17, Android SDK 34, NDK 26.1.10909125, the four Android Rust targets

## Local build

```bash
pnpm install
node packages/mcp-server/scripts/build-sidecar.mjs   # or --universal on macOS
pnpm tauri build
```

`tauri build` runs `beforeBuildCommand` (sidecar if missing, then the frontend) and
`beforeBundleCommand` (sidecar). The sidecar lands in `src-tauri/binaries/reelmind-mcp-<triple>`
and is listed in `bundle.externalBin`. That directory is gitignored; it is build output.

On Linux, to skip RPM and build only the two v1 bundles:

```bash
pnpm tauri build --bundles deb,appimage
```

The installer contains the sidecar. Verify with:

```bash
dpkg-deb -c src-tauri/target/release/bundle/deb/*.deb | grep reelmind-mcp
```

## Updater

The app uses `tauri-plugin-updater` with the public key in `src-tauri/tauri.conf.json` and the
latest GitHub release as the feed:

```
https://github.com/Huzaifa-Yaqoob/reelmind/releases/latest/download/latest.json
```

Generate a production key pair once (never commit the private key):

```bash
pnpm tauri signer generate -w ~/.tauri/reelmind-updater.key
```

Put the **public** key in `plugins.updater.pubkey`. Set these repository secrets for CI:

- `TAURI_SIGNING_PRIVATE_KEY` — the private key content (or a path Tauri can read)
- `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` — its password, if any

Local signed build:

```bash
TAURI_SIGNING_PRIVATE_KEY=~/.tauri/reelmind-updater.key \
TAURI_SIGNING_PRIVATE_KEY_PASSWORD='' \
pnpm tauri build
```

Without a key, `createUpdaterArtifacts` fails the build. That is intentional: an unsigned update
cannot be verified. Development builds disable the check in Settings.

## Agent auto-registration

The sidecar and the npm bundle both expose:

```bash
reelmind-mcp --install-agents
reelmind-mcp --install-agents --dry-run
reelmind-mcp --install-agents --target opencode
reelmind-mcp --install-agents --all          # write even if the client is not installed
```

It detects Claude Code (`~/.claude` or `~/.claude.json`), OpenCode (`~/.config/opencode`) and Gemini
CLI (`~/.gemini`), merges the `reelmind` server into the existing JSON/JSONC config, and copies the
old file to `<name>.reelmind-backup-<timestamp>` first. If a config is not valid JSON/JSONC it is
left alone and the command explains why.

From a checkout:

```bash
node packages/mcp-server/dist/index.js --install-agents
```

`--print-config` remains the manual path and emits a pasteable fragment for all three clients.

## CI

`.github/workflows/release.yml` builds a matrix on tag push (`v*`):

- `ubuntu-22.04` → deb + AppImage
- `macos-14` → universal dmg
- `windows-latest` → NSIS + MSI
- `ubuntu-latest` + Android SDK/NDK → APK + AAB

It uploads the installers to a **draft** GitHub release and generates the updater JSON when the
signing secrets exist. Publish the draft to make it the `/latest/` feed.

`.github/workflows/checks.yml` runs the frontend build, the 47 MCP tests, the skill checks, Rust
tests, rustfmt and clippy on every push and PR.

## Signing and notarization

Unsigned builds are clearly labelled and install with a warning.

- **macOS:** set `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`,
  `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`; Tauri signs and notarizes the dmg. Without them the
  dmg is unsigned.
- **Windows:** set `TAURI_SIGNING_PRIVATE_KEY` for the updater and a code-signing certificate
  (`WINDOWS_CERTIFICATE`, `WINDOWS_CERTIFICATE_PASSWORD`) for SmartScreen. Without them the
  installer is unsigned.
- **Linux:** AppImage and deb are not code-signed by default; publish checksums and the updater
  signature.

## Android

`tauri.android.conf.json` removes the desktop sidecar and updater artifacts. The app browses,
searches, rates and keeps the library on Android, but the MCP server is desktop-only by design:
agents run in a terminal on the same machine. Settings says so in-app on Android.

Build locally (with the SDK/NDK installed):

```bash
pnpm tauri android init --ci
pnpm tauri android build --apk --aab
```

The CI job uses Java 17, SDK 34 and NDK 26.1.10909125. This environment has no Android SDK, so the
Android build is configured and scripted but was not run here.

## Clean-machine check

1. Install from the artifact on a machine with no Rust, Node or Bun.
2. Launch ReelMind, search a title and rate it.
3. Run the bundled sidecar once:
   `reelmind-mcp --install-agents` (or `--print-config`).
4. Start the agent and ask for a recommendation; the inbox should fill live.
