# Contributing

ReelMind is built by agents and reviewed by a person. The repository is the plan, the tests are the
promise, and Handoff is the delivery record.

## Before you change anything

- Read `README.md`, `PRIVACY.md` and the relevant docs.
- Work one milestone at a time. Each milestone has a branch (`ree-xxxxx`), a requirement document
  and a test report in the Handoff project.
- Keep provider-specific shapes inside `src-tauri/src/providers/` and
  `packages/mcp-server/src/providers.ts`. The UI and the skill only see `Title`.

## Branches and commits

- Branch from the previous milestone branch; do not commit directly to `main`.
- One logical change per commit, conventional message, tests in the same commit.
- Never edit an applied migration. Add the next numbered file and update the runner.
- Contract changes are additive; the MCP tool surface is frozen after 1.0 except for additions.

## Verify

Run the repository's own commands before you call a change done:

```bash
pnpm build                      # TypeScript + Vite
pnpm mcp:build && pnpm mcp:test # 54 MCP tests
node packages/mcp-server/scripts/e2e.mjs
pnpm skill:check && pnpm skill:simulate
cd src-tauri && cargo fmt --check && cargo test && cargo clippy --all-targets -- -D warnings
```

Packaging changes also need:

```bash
pnpm sidecar:build
pnpm tauri build --bundles deb,appimage
```

Record what you verified and what you did not in the milestone's test report. An honest gap is
better than a false pass.

## Agent-driven development

- Load the `handoff-delivery` skill before planning or executing a milestone.
- Load the `reelmind` skill when working on taste, import or recommendation flows.
- Use the MCP server, not ad-hoc SQL, for library writes.
- The MCP server owns no schema migrations; the app owns them.
- Do not invent taste data in tests or fixtures beyond clearly labelled personas.
- Keep destructive operations out of the tool surface. Backups are copies, not deletions.

## Data and privacy

- Never log the TMDB key or export it.
- New network calls must be added to `PRIVACY.md`.
- New files with user data must be owner-only and included in the export/backup policy or
  explicitly excluded.
- Do not add telemetry.

## Docs to keep current

| File | When |
| --- | --- |
| `README.md` | run instructions, feature surface |
| `PRIVACY.md` | any new network call, key storage or data file |
| `CHANGELOG.md` | every release |
| `docs/PACKAGING.md` | bundle targets, signing, updater |
| `packages/mcp-server/README.md` | tool changes |
| `skills/reelmind/` | protocol or vocabulary changes |
