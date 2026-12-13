import path from "node:path";

import { defaultDbPath } from "./paths.js";

export interface ServerCommand {
  command: string;
  args: string[];
}

export interface ClientConfig {
  file: string;
  note: string;
  config: Record<string, unknown>;
}

export interface PrintedConfig {
  server: ServerCommand & { database: string; name: string; transport: "stdio" };
  clients: {
    claude: ClientConfig;
    opencode: ClientConfig;
    gemini: ClientConfig;
  };
}

/**
 * Work out how to start this exact server again: node + script, bun + script, or a
 * compiled single-file binary. The output has to be pasteable without edits.
 */
export function serverCommand(dbPath?: string): ServerCommand {
  const rawEntry = process.argv[1] ?? "";
  const entry = rawEntry ? path.resolve(rawEntry) : "";
  const execPath = path.resolve(process.execPath);
  // A `bun build --compile` binary runs from a virtual Bun filesystem, so its
  // argv[1] is not a real file next to the executable.
  const compiled = !entry || entry === execPath || rawEntry.includes("$bunfs");
  const extra = dbPath ? ["--db", path.resolve(dbPath)] : [];

  if (compiled) {
    return { command: process.execPath, args: extra };
  }

  const runtime = process.versions.bun ? process.execPath : "node";
  return { command: runtime, args: [entry, ...extra] };
}

export function printConfig(dbPath = defaultDbPath()): PrintedConfig {
  const server = serverCommand(dbPath);
  const geminiFile =
    process.platform === "win32" ? "%USERPROFILE%\\.gemini\\settings.json" : "~/.gemini/settings.json";

  return {
    server: {
      ...server,
      database: dbPath,
      name: "reelmind",
      transport: "stdio",
    },
    clients: {
      claude: {
        file: ".mcp.json",
        note: "Project scope, committed next to the code. Claude Code also reads ~/.claude.json.",
        config: {
          mcpServers: {
            reelmind: {
              command: server.command,
              args: server.args,
            },
          },
        },
      },
      opencode: {
        file: "opencode.jsonc",
        note: "Project or global OpenCode config. The command is one array, not command + args.",
        config: {
          $schema: "https://opencode.ai/config.json",
          mcp: {
            reelmind: {
              type: "local",
              command: [server.command, ...server.args],
              enabled: true,
            },
          },
        },
      },
      gemini: {
        file: geminiFile,
        note: "Gemini CLI user settings. A 30 s timeout covers a cold TMDB search.",
        config: {
          mcpServers: {
            reelmind: {
              command: server.command,
              args: server.args,
              timeout: 30000,
            },
          },
        },
      },
    },
  };
}
