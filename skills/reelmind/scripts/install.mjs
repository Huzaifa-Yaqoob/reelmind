#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HELP = `Install the ReelMind skill for Claude Code, OpenCode and Gemini CLI.

Usage:
  node skills/reelmind/scripts/install.mjs [options]

Options:
  --target <list>      all (default), or a comma-separated list: claude,opencode,gemini
  --project            install into this repository instead of the user's home
  --project-root <p>   project root for --project (default: current directory)
  --copy               copy the folder instead of symlinking it
  --force              back up an existing install and replace it
  --dry-run            print the plan and change nothing
  -h, --help           show this help

Without --project, the destinations are:
  Claude Code  ~/.claude/skills/reelmind
  OpenCode     ~/.config/opencode/skills/reelmind
  Gemini CLI   ~/.gemini/skills/reelmind

With --project:
  Claude Code  <root>/.claude/skills/reelmind
  OpenCode     <root>/.agents/skills/reelmind
  Gemini CLI   <root>/.gemini/skills/reelmind
`;

const skillDir = path.resolve(import.meta.dirname, "..");
const home = os.homedir();
const isWindows = process.platform === "win32";

function parseArgs(argv) {
  const args = {
    targets: ["claude", "opencode", "gemini"],
    project: false,
    projectRoot: process.cwd(),
    copy: isWindows,
    force: false,
    dryRun: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg === "--project") args.project = true;
    else if (arg === "--copy") args.copy = true;
    else if (arg === "--force") args.force = true;
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--target") {
      const value = argv[index + 1];
      if (!value) throw new Error("--target needs a value.");
      args.targets = value.split(",").map((item) => item.trim()).filter(Boolean);
      index += 1;
    } else if (arg === "--project-root") {
      const value = argv[index + 1];
      if (!value) throw new Error("--project-root needs a path.");
      args.projectRoot = path.resolve(value);
      index += 1;
    } else {
      throw new Error(`Unknown argument '${arg}'. Try --help.`);
    }
  }

  if (args.targets.includes("all")) args.targets = ["claude", "opencode", "gemini"];
  return args;
}

function destinations(projectRoot) {
  const configHome = process.env.XDG_CONFIG_HOME ?? path.join(home, ".config");
  return {
    claude: {
      global: path.join(home, ".claude", "skills", "reelmind"),
      project: path.join(projectRoot, ".claude", "skills", "reelmind"),
    },
    opencode: {
      global: path.join(configHome, "opencode", "skills", "reelmind"),
      project: path.join(projectRoot, ".agents", "skills", "reelmind"),
    },
    gemini: {
      global: path.join(home, ".gemini", "skills", "reelmind"),
      project: path.join(projectRoot, ".gemini", "skills", "reelmind"),
    },
  };
}

function plan(args) {
  if (!fs.existsSync(path.join(skillDir, "SKILL.md"))) {
    throw new Error(`No SKILL.md in ${skillDir}. Run this script from the skill package.`);
  }

  const map = destinations(args.projectRoot);
  const entries = [];

  for (const target of args.targets) {
    const dest = map[target]?.[args.project ? "project" : "global"];
    if (!dest) throw new Error(`Unknown target '${target}'. Use claude, opencode, gemini or all.`);
    entries.push({ target, dest });
  }

  return entries;
}

function sameTarget(dest) {
  try {
    return fs.realpathSync(dest) === fs.realpathSync(skillDir);
  } catch {
    return false;
  }
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`reelmind skill: ${error.message}\n`);
    process.exit(2);
  }

  if (args.help) {
    process.stdout.write(HELP);
    return;
  }

  let entries;
  try {
    entries = plan(args);
  } catch (error) {
    process.stderr.write(`reelmind skill: ${error.message}\n`);
    process.exit(1);
  }

  const mode = args.copy ? "copy" : "symlink";
  let failures = 0;

  for (const { target, dest } of entries) {
    if (sameTarget(dest)) {
      console.log(`= ${target.padEnd(8)} already points at ${skillDir}`);
      continue;
    }

    if (fs.existsSync(dest)) {
      if (!args.force) {
        console.error(`! ${target.padEnd(8)} ${dest} already exists (use --force to back it up)`);
        failures += 1;
        continue;
      }
      const backup = `${dest}.backup-${new Date().toISOString().replace(/[:.]/g, "-")}`;
      if (args.dryRun) {
        console.log(`~ ${target.padEnd(8)} would back up ${dest} -> ${backup}`);
      } else {
        fs.renameSync(dest, backup);
        console.log(`~ ${target.padEnd(8)} backed up ${dest} -> ${backup}`);
      }
    }

    if (args.dryRun) {
      console.log(`+ ${target.padEnd(8)} would ${mode} ${skillDir} -> ${dest}`);
      continue;
    }

    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (args.copy) {
      fs.cpSync(skillDir, dest, { recursive: true });
    } else {
      fs.symlinkSync(skillDir, dest, "dir");
    }
    console.log(`+ ${target.padEnd(8)} ${mode} ${skillDir} -> ${dest}`);
  }

  if (failures > 0) process.exit(1);
  if (args.dryRun) console.log("\nDry run: nothing was changed.");
}

main();
