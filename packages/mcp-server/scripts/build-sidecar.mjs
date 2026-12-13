#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Build the MCP server as the Tauri sidecar. On macOS, --universal produces the
 * universal binary Tauri expects for a universal app.
 *
 *   node packages/mcp-server/scripts/build-sidecar.mjs
 *   node packages/mcp-server/scripts/build-sidecar.mjs --universal
 */

const packageDir = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(packageDir, "..", "..");
const outDir = path.join(repo, "src-tauri", "binaries");
const entry = path.join(packageDir, "src", "index.ts");
const universal = process.argv.includes("--universal");

function hostTriple() {
  const output = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  const match = output.match(/^host:\s*(.+)$/m);
  if (!match) throw new Error("Could not read the Rust host triple.");
  return match[1].trim();
}

function compile(outfile, extraArgs = []) {
  execFileSync(
    "bun",
    ["build", entry, "--compile", "--outfile", outfile, ...extraArgs],
    { stdio: "inherit", cwd: packageDir },
  );
}

fs.mkdirSync(outDir, { recursive: true });
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "reelmind-sidecar-"));

try {
  if (universal) {
    if (process.platform !== "darwin") {
      throw new Error("--universal is only valid on macOS.");
    }
    const arm = path.join(temp, "reelmind-mcp-arm64");
    const intel = path.join(temp, "reelmind-mcp-x64");
    compile(arm, ["--target=bun-darwin-arm64"]);
    compile(intel, ["--target=bun-darwin-x64"]);

    const outfile = path.join(outDir, "reelmind-mcp-universal-apple-darwin");
    execFileSync("lipo", ["-create", "-output", outfile, arm, intel], { stdio: "inherit" });
    fs.chmodSync(outfile, 0o755);
    console.log(`sidecar: ${outfile} (${Math.round(fs.statSync(outfile).size / 1024 / 1024)} MB)`);
  } else {
    const triple = hostTriple();
    const extension = process.platform === "win32" ? ".exe" : "";
    const outfile = path.join(outDir, `reelmind-mcp-${triple}${extension}`);
    compile(outfile);
    fs.chmodSync(outfile, 0o755);
    console.log(`sidecar: ${outfile} (${Math.round(fs.statSync(outfile).size / 1024 / 1024)} MB)`);
  }
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
