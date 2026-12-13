import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse as parseJsonc } from "jsonc-parser";

import { serverCommand, type ServerCommand } from "./config.js";
import { ToolError } from "./errors.js";

export type AgentClient = "claude" | "opencode" | "gemini";

export const AGENT_CLIENTS: AgentClient[] = ["claude", "opencode", "gemini"];

export interface InstallerOptions {
  clients?: AgentClient[];
  dryRun?: boolean;
  all?: boolean;
  home?: string;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  command?: ServerCommand;
  /** Tests pass false so a binary on PATH cannot change the result. */
  detectCommands?: boolean;
}

export interface PlannedInstall {
  client: AgentClient;
  file: string;
  detected: boolean;
  action: "create" | "update" | "skip";
  config: Record<string, unknown>;
  backup: string | null;
}

export interface InstallResult extends Omit<PlannedInstall, "config"> {
  written: boolean;
  error?: string;
}

interface ClientPaths {
  client: AgentClient;
  file: string;
  detect: string[];
  command: string;
}

function configHome(home: string, env: Record<string, string | undefined>): string {
  return env.XDG_CONFIG_HOME ?? path.join(home, ".config");
}

function pathsFor(home: string, env: Record<string, string | undefined>): ClientPaths[] {
  const xdg = configHome(home, env);
  const opencodeDir = path.join(xdg, "opencode");
  const opencodeJson = path.join(opencodeDir, "opencode.json");
  const opencodeJsonc = path.join(opencodeDir, "opencode.jsonc");

  return [
    {
      client: "claude",
      file: path.join(home, ".claude.json"),
      detect: [path.join(home, ".claude"), path.join(home, ".claude.json")],
      command: "claude",
    },
    {
      client: "opencode",
      file: fs.existsSync(opencodeJson) ? opencodeJson : opencodeJsonc,
      detect: [opencodeDir],
      command: "opencode",
    },
    {
      client: "gemini",
      file: path.join(home, ".gemini", "settings.json"),
      detect: [path.join(home, ".gemini")],
      command: "gemini",
    },
  ];
}

function commandExists(command: string): boolean {
  try {
    execFileSync(process.platform === "win32" ? "where" : "which", [command], {
      stdio: "ignore",
    });
    return true;
  } catch {
    return false;
  }
}

function readConfig(file: string): Record<string, unknown> {
  if (!fs.existsSync(file)) return {};

  const text = fs.readFileSync(file, "utf8");
  if (!text.trim()) return {};

  const errors: Array<{ error: number; offset: number; length: number }> = [];
  const parsed: unknown = parseJsonc(text, errors, { allowTrailingComma: true });

  if (errors.length > 0) {
    throw new ToolError(
      "VALIDATION",
      `${file} is not valid JSON or JSONC, so it was left alone.`,
      "Fix the file, or register the server by hand from --print-config.",
    );
  }

  if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new ToolError("VALIDATION", `${file} does not contain a JSON object.`);
  }

  return parsed as Record<string, unknown>;
}

function objectAt(root: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = root[key];
  if (value != null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function withEntry(
  client: AgentClient,
  existing: Record<string, unknown>,
  command: ServerCommand,
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...existing };

  if (client === "claude") {
    next.mcpServers = {
      ...objectAt(next, "mcpServers"),
      reelmind: { command: command.command, args: command.args },
    };
  } else if (client === "opencode") {
    next.$schema = next.$schema ?? "https://opencode.ai/config.json";
    next.mcp = {
      ...objectAt(next, "mcp"),
      reelmind: {
        type: "local",
        command: [command.command, ...command.args],
        enabled: true,
      },
    };
  } else {
    next.mcpServers = {
      ...objectAt(next, "mcpServers"),
      reelmind: {
        command: command.command,
        args: command.args,
        timeout: 30000,
      },
    };
  }

  return next;
}

function backupName(file: string): string {
  return `${file}.reelmind-backup-${new Date().toISOString().replace(/[:.]/g, "-")}`;
}

export function planAgentInstalls(options: InstallerOptions = {}): PlannedInstall[] {
  const home = options.home ?? os.homedir();
  const env = options.env ?? process.env;
  const command = options.command ?? serverCommand();
  const wanted = options.clients ?? AGENT_CLIENTS;
  const all = options.all ?? false;

  const out: PlannedInstall[] = [];

  for (const paths of pathsFor(home, env)) {
    if (!wanted.includes(paths.client)) continue;

    const detected =
      paths.detect.some((candidate) => fs.existsSync(candidate)) ||
      (options.detectCommands !== false && commandExists(paths.command));

    if (!detected && !all) {
      out.push({
        client: paths.client,
        file: paths.file,
        detected: false,
        action: "skip",
        config: {},
        backup: null,
      });
      continue;
    }

    const existing = readConfig(paths.file);
    out.push({
      client: paths.client,
      file: paths.file,
      detected: true,
      action: fs.existsSync(paths.file) ? "update" : "create",
      config: withEntry(paths.client, existing, command),
      backup: fs.existsSync(paths.file) ? backupName(paths.file) : null,
    });
  }

  return out;
}

export function applyAgentInstalls(
  plan: PlannedInstall[],
  options: InstallerOptions = {},
): InstallResult[] {
  const dryRun = options.dryRun ?? false;
  const out: InstallResult[] = [];

  for (const entry of plan) {
    if (entry.action === "skip") {
      out.push({ ...entry, written: false });
      continue;
    }

    if (dryRun) {
      out.push({ ...entry, written: false });
      continue;
    }

    try {
      if (entry.backup) fs.copyFileSync(entry.file, entry.backup);
      fs.mkdirSync(path.dirname(entry.file), { recursive: true });
      fs.writeFileSync(entry.file, `${JSON.stringify(entry.config, null, 2)}\n`, "utf8");
      out.push({ ...entry, written: true });
    } catch (error) {
      out.push({
        ...entry,
        written: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return out;
}

export function formatInstallReport(results: InstallResult[], dryRun: boolean): string {
  const lines = ["ReelMind agent setup", ""];
  const written = results.filter((item) => item.written);
  const planned = results.filter((item) => item.action !== "skip");
  const skipped = results.filter((item) => item.action === "skip");

  if (planned.length === 0) {
    lines.push(
      "No supported agent was detected. Install Claude Code, OpenCode or Gemini CLI,",
      "or run with --all to write the configs anyway.",
    );
    return lines.join("\n");
  }

  for (const item of results) {
    if (item.action === "skip") {
      lines.push(`- ${item.client.padEnd(8)} not detected (${item.file})`);
      continue;
    }

    const verb = dryRun ? "would write" : item.written ? "wrote" : "FAILED";
    lines.push(`+ ${item.client.padEnd(8)} ${verb} ${item.file}`);
    if (item.backup) lines.push(`  backup: ${item.backup}`);
    if (item.error) lines.push(`  error: ${item.error}`);
  }

  lines.push("");
  lines.push(
    dryRun
      ? `${planned.length} config(s) planned, nothing changed.`
      : `${written.length} config(s) updated. Start a new agent session to see the reelmind tools.`,
  );

  if (skipped.length) {
    lines.push(
      `Skipped ${skipped.length}: use --all to register the server even when the client is not installed.`,
    );
  }

  return lines.join("\n");
}
