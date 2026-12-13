#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const skillDir = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(skillDir, "..", "..");
const failures = [];

function fail(message) {
  failures.push(message);
  console.error(`FAIL ${message}`);
}

function pass(message) {
  console.log(`ok   ${message}`);
}

function read(relative) {
  const file = path.join(skillDir, relative);
  if (!fs.existsSync(file)) {
    fail(`${relative} is missing`);
    return "";
  }
  return fs.readFileSync(file, "utf8");
}

// 1. Frontmatter.
const skill = read("SKILL.md");
const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/);
if (!frontmatter) {
  fail("SKILL.md has no YAML frontmatter");
} else {
  const name = frontmatter[1].match(/^name:\s*(.+)$/m)?.[1]?.trim();
  const description = frontmatter[1].match(/^description:\s*(.+)$/m)?.[1]?.trim();
  if (name !== "reelmind") fail(`frontmatter name is '${name}', expected 'reelmind'`);
  else pass("frontmatter name is reelmind");
  if (!description || description.length < 80) fail("description is too short to trigger reliably");
  else if (description.length > 1024) fail("description is over 1024 characters");
  else pass(`description is ${description.length} characters`);
}

// 2. Required references and links.
const references = ["interview", "taste-taxonomy", "import", "recommendation", "tool-map"];
for (const name of references) {
  const body = read(`references/${name}.md`);
  if (body.trim().length < 500) fail(`references/${name}.md is too thin`);
  else pass(`references/${name}.md present`);
  if (!skill.includes(`references/${name}.md`)) fail(`SKILL.md does not link references/${name}.md`);
}

// 3. Aspect vocabulary must match the MCP server.
const taxonomy = read("references/taste-taxonomy.md");
const librarySource = fs.readFileSync(
  path.join(repo, "packages", "mcp-server", "src", "library.ts"),
  "utf8",
);
const aspectBlock = librarySource.match(/export const ASPECTS = \[([\s\S]*?)\] as const/);
const sourceAspects = aspectBlock
  ? [...aspectBlock[1].matchAll(/"([^"]+)"/g)].map((match) => match[1])
  : [];
const aspectSection = taxonomy.split("## 1. Aspects")[1]?.split("## 2.")[0] ?? "";
const taxonomyAspects = [...aspectSection.matchAll(/^\| `([a-z-]+)` \|/gm)].map((match) => match[1]);
const missing = sourceAspects.filter((aspect) => !taxonomyAspects.includes(aspect));
const extra = taxonomyAspects.filter((aspect) => !sourceAspects.includes(aspect));
if (sourceAspects.length !== 8) fail(`expected 8 aspects in library.ts, found ${sourceAspects.length}`);
if (missing.length) fail(`taxonomy is missing aspects: ${missing.join(", ")}`);
if (extra.length) fail(`taxonomy invents aspects: ${extra.join(", ")}`);
if (!missing.length && !extra.length && sourceAspects.length === 8) {
  pass("aspect vocabulary matches library.ts");
}

// 4. Every tool named in the skill must exist.
const toolsSource = fs.readFileSync(
  path.join(repo, "packages", "mcp-server", "src", "tools.ts"),
  "utf8",
);
const registered = new Set(
  [...toolsSource.matchAll(/registerTool\(\s*"([a-z_]+)"/g)].map((match) => match[1]),
);
const toolMap = read("references/tool-map.md");
const mentioned = new Set([...toolMap.matchAll(/`([a-z_]+)`/g)].map((match) => match[1]));
const known = [...mentioned].filter((name) => name.includes("_") || name === "ping");
const invented = known.filter((name) => !registered.has(name));
if (invented.length) fail(`tool map mentions unregistered tools: ${invented.join(", ")}`);
else pass(`tool map mentions only registered tools (${registered.size} total)`);

// 5. The installer must describe all three clients in a dry run.
try {
  const output = execFileSync(
    process.execPath,
    [path.join(skillDir, "scripts", "install.mjs"), "--dry-run"],
    { encoding: "utf8" },
  );
  for (const target of ["claude", "opencode", "gemini"]) {
    if (!output.includes(target)) fail(`install dry run does not mention ${target}`);
  }
  if (!output.includes("nothing was changed")) fail("install dry run did not confirm it changed nothing");
  pass("installer dry run covers all three clients");
} catch (error) {
  fail(`installer dry run failed: ${error.message}`);
}

if (failures.length) {
  console.error(`\n${failures.length} protocol check(s) failed.`);
  process.exit(1);
}

console.log("\nSkill protocol check: PASS");
