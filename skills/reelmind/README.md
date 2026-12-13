# ReelMind skill

The agent-side judgment layer for ReelMind. It assumes the local MCP server in
`packages/mcp-server` is configured.

## Files

| File | Purpose |
| --- | --- |
| `SKILL.md` | Trigger description, the one rule, modes and non-negotiables. |
| `references/interview.md` | The question ladder, chunking, edge cases, stop rule. |
| `references/taste-taxonomy.md` | Closed aspect list, vibe tag namespaces, global preferences. |
| `references/import.md` | Resolve → confirm → write flow for a pasted/CSV/JSON history. |
| `references/recommendation.md` | Candidate pool, ranking, evidence format, refusals. |
| `references/tool-map.md` | Every MCP tool, its inputs and its envelope. |
| `scripts/install.mjs` | Copy or symlink into Claude Code, OpenCode and Gemini CLI. |
| `scripts/protocol-check.mjs` | Structural check: frontmatter, vocabulary, tool names, installer. |

## Install

```bash
node scripts/install.mjs --dry-run
node scripts/install.mjs                 # user scope, all three clients
node scripts/install.mjs --project       # project scope
node scripts/install.mjs --target opencode --copy
```

User destinations:

- Claude Code: `~/.claude/skills/reelmind`
- OpenCode: `~/.config/opencode/skills/reelmind`
- Gemini CLI: `~/.gemini/skills/reelmind`

Project destinations:

- Claude Code: `.claude/skills/reelmind`
- OpenCode: `.agents/skills/reelmind`
- Gemini CLI: `.gemini/skills/reelmind`

An existing folder is never deleted. Without `--force` the installer refuses; with `--force` it
renames the old folder to `reelmind.backup-<timestamp>` and installs the new one.

## Test gate

The repository's `pnpm skill:simulate` runs two deterministic profiles through a real MCP client:
a blank profile that is interviewed and rated, and a 60-entry profile that produces three
recommendations. It checks the hard rules: every rating has a reason, no watched/dropped title is
recommended, and every recommendation carries evidence.

For the human/LLM gate, give a fresh agent this folder plus the MCP server and ask it to run the
interview on a blank database. The expected end state: 12–20 rated titles, 3+ genres, 2+ disliked
aspects, the global preferences stored, and the person agreeing with the read-back.
