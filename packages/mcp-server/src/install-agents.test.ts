import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  applyAgentInstalls,
  formatInstallReport,
  planAgentInstalls,
} from "./install-agents.js";

let home: string | null = null;

function makeHome(): string {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "reelmind-agents-"));
  return home;
}

afterEach(() => {
  if (home) fs.rmSync(home, { recursive: true, force: true });
  home = null;
});

const command = { command: "node", args: ["/opt/reelmind/dist/index.js"] };

describe("agent auto-registration", () => {
  it("detects the three clients and merges the server into their configs", () => {
    const root = makeHome();
    fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
    fs.mkdirSync(path.join(root, ".config", "opencode"), { recursive: true });
    fs.mkdirSync(path.join(root, ".gemini"), { recursive: true });

    fs.writeFileSync(
      path.join(root, ".claude.json"),
      JSON.stringify({ mcpServers: { other: { command: "other" } }, theme: "dark" }),
    );
    fs.writeFileSync(
      path.join(root, ".config", "opencode", "opencode.jsonc"),
      `// existing config\n{\n  "mcp": { "other": { "type": "local", "command": ["other"] } }\n}\n`,
    );
    fs.writeFileSync(path.join(root, ".gemini", "settings.json"), JSON.stringify({ theme: "dark" }));

    const plan = planAgentInstalls({ home: root, command });
    expect(plan.map((item) => item.action)).toEqual(["update", "update", "update"]);
    expect(plan.map((item) => item.backup != null)).toEqual([true, true, true]);

    const results = applyAgentInstalls(plan, { home: root });
    expect(results.every((item) => item.written)).toBe(true);

    const claude = JSON.parse(fs.readFileSync(path.join(root, ".claude.json"), "utf8"));
    expect(claude.theme).toBe("dark");
    expect(claude.mcpServers.other.command).toBe("other");
    expect(claude.mcpServers.reelmind).toEqual(command);

    const opencode = JSON.parse(
      fs.readFileSync(path.join(root, ".config", "opencode", "opencode.jsonc"), "utf8"),
    );
    expect(opencode.mcp.other.type).toBe("local");
    expect(opencode.mcp.reelmind.type).toBe("local");
    expect(opencode.mcp.reelmind.command).toEqual(["node", "/opt/reelmind/dist/index.js"]);
    expect(opencode.$schema).toBe("https://opencode.ai/config.json");

    const gemini = JSON.parse(fs.readFileSync(path.join(root, ".gemini", "settings.json"), "utf8"));
    expect(gemini.theme).toBe("dark");
    expect(gemini.mcpServers.reelmind.timeout).toBe(30000);

    for (const item of results) {
      expect(item.backup && fs.existsSync(item.backup)).toBe(true);
    }
  });

  it("dry-run writes nothing", () => {
    const root = makeHome();
    fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
    fs.writeFileSync(path.join(root, ".claude.json"), "{}");

    const plan = planAgentInstalls({ home: root, command });
    const results = applyAgentInstalls(plan, { home: root, dryRun: true });
    expect(results.some((item) => item.written)).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(root, ".claude.json"), "utf8"))).toEqual({});
  });

  it("--all creates configs on a machine with no detected client", () => {
    const root = makeHome();
    const plan = planAgentInstalls({ home: root, command, all: true });
    expect(plan).toHaveLength(3);
    expect(plan.every((item) => item.action === "create")).toBe(true);

    const results = applyAgentInstalls(plan, { home: root });
    expect(results.filter((item) => item.written)).toHaveLength(3);
    expect(fs.existsSync(path.join(root, ".gemini", "settings.json"))).toBe(true);
  });

  it("refuses to rewrite a config it cannot parse", () => {
    const root = makeHome();
    fs.mkdirSync(path.join(root, ".gemini"), { recursive: true });
    fs.writeFileSync(path.join(root, ".gemini", "settings.json"), "{not json");

    expect(() => planAgentInstalls({ home: root, command })).toThrow(/not valid JSON/);
  });

  it("reports skipped clients without pretending they were written", () => {
    const root = makeHome();
    const plan = planAgentInstalls({ home: root, command, detectCommands: false });
    expect(plan.every((item) => item.action === "skip")).toBe(true);

    const results = applyAgentInstalls(plan, { home: root });
    const report = formatInstallReport(results, false);
    expect(report).toContain("No supported agent was detected");
  });
});
