import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

import { printConfig } from "./config.js";
import { closeDb, openDb, type Db } from "./db.js";
import { ToolError } from "./errors.js";
import {
  AGENT_CLIENTS,
  applyAgentInstalls,
  formatInstallReport,
  planAgentInstalls,
  type AgentClient,
} from "./install-agents.js";
import { defaultDbPath } from "./paths.js";
import { registerTools } from "./tools.js";

const VERSION = "0.1.0";

const HELP = `reelmind-mcp ${VERSION}

A local MCP server over the same SQLite database ReelMind uses.

Usage:
  reelmind-mcp [--db <path>]              start the stdio server
  reelmind-mcp --print-config [--db <p>]  print pasteable config for Claude Code, OpenCode and Gemini CLI
  reelmind-mcp --install-agents           detect installed agents and register the server
  reelmind-mcp --install-agents --dry-run show the plan without writing
  reelmind-mcp --help                     show this help
  reelmind-mcp --version                  print the version

The database defaults to ReelMind's app-data directory:
  ${defaultDbPath()}

Set REELMIND_DB_PATH or pass --db to use another copy.
`;

interface Args {
  printConfig: boolean;
  installAgents: boolean;
  dryRun: boolean;
  all: boolean;
  targets?: AgentClient[];
  dbPath?: string;
  help: boolean;
  version: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    printConfig: false,
    installAgents: false,
    dryRun: false,
    all: false,
    help: false,
    version: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;

    if (arg === "--print-config") {
      args.printConfig = true;
    } else if (arg === "--install-agents") {
      args.installAgents = true;
    } else if (arg === "--dry-run") {
      args.dryRun = true;
    } else if (arg === "--all") {
      args.all = true;
    } else if (arg === "--target") {
      const value = argv[index + 1];
      if (!value) throw new Error("--target needs claude, opencode, gemini or all.");
      const requested = value.split(",").map((item) => item.trim()).filter(Boolean);
      if (requested.includes("all")) {
        args.targets = [...AGENT_CLIENTS];
      } else {
        const invalid = requested.filter((item) => !AGENT_CLIENTS.includes(item as AgentClient));
        if (invalid.length) throw new Error(`Unknown target '${invalid[0]}'.`);
        args.targets = requested as AgentClient[];
      }
      index += 1;
    } else if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else if (arg === "--version" || arg === "-v") {
      args.version = true;
    } else if (arg === "--db") {
      const value = argv[index + 1];
      if (!value) throw new Error("--db needs a path.");
      args.dbPath = value;
      index += 1;
    } else if (arg.startsWith("--db=")) {
      args.dbPath = arg.slice("--db=".length);
    } else {
      throw new Error(`Unknown argument '${arg}'. Try --help.`);
    }
  }

  return args;
}

function fatal(error: unknown): never {
  if (error instanceof ToolError) {
    process.stderr.write(`reelmind-mcp: ${error.message}\n`);
    if (error.hint) process.stderr.write(`  ${error.hint}\n`);
  } else {
    process.stderr.write(`reelmind-mcp: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  process.exit(1);
}

async function main(): Promise<void> {
  let args: Args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`reelmind-mcp: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  }

  if (args.help) {
    process.stdout.write(HELP);
    return;
  }

  if (args.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  if (args.printConfig && args.installAgents) {
    process.stderr.write("reelmind-mcp: choose --print-config or --install-agents, not both.\n");
    process.exit(2);
  }

  if (args.printConfig) {
    process.stdout.write(`${JSON.stringify(printConfig(args.dbPath ?? defaultDbPath()), null, 2)}\n`);
    return;
  }

  if (args.installAgents) {
    try {
      const plan = planAgentInstalls({
        clients: args.targets,
        dryRun: args.dryRun,
        all: args.all,
      });
      const results = applyAgentInstalls(plan, { dryRun: args.dryRun });
      process.stdout.write(`${formatInstallReport(results, args.dryRun)}\n`);
    } catch (error) {
      fatal(error);
    }
    return;
  }

  let db: Db;
  try {
    db = openDb(args.dbPath ?? defaultDbPath());
  } catch (error) {
    fatal(error);
  }

  const server = new McpServer(
    { name: "reelmind", version: VERSION },
    {
      instructions: [
        "ReelMind is a local-first film, series and anime library.",
        "Search before writing: search_metadata returns the title ids every write tool accepts.",
        "A rating must carry at least one liked or disliked aspect from the closed vocabulary;",
        "rate_title will refuse without one, and will move a wishlist title to watched.",
        "The person owns the data. Prefer their stored notes and taste profile over generic assumptions.",
        "Read tools are safe to call freely. Writes are idempotent except recommendation feedback.",
      ].join(" "),
    },
  );

  registerTools(server, db);

  const transport = new StdioServerTransport();
  await server.connect(transport);
  process.stderr.write(`reelmind-mcp ${VERSION} ready: ${db.path}\n`);

  let closing = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (closing) return;
    closing = true;
    process.stderr.write(`reelmind-mcp: ${signal}, closing\n`);
    try {
      await server.close();
    } finally {
      closeDb(db);
      process.exit(0);
    }
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

await main();
