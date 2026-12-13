#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Tauri validates externalBin at compile time. Build the sidecar only when it is
 * missing, so repeat dev runs stay instant. Packaging rebuilds it explicitly.
 */

if (process.env.REELMIND_SKIP_SIDECAR === "1") process.exit(0);

const packageDir = path.resolve(import.meta.dirname, "..");
const repo = path.resolve(packageDir, "..", "..");

function hostTriple() {
  const output = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
  return output.match(/^host:\s*(.+)$/m)?.[1]?.trim() ?? "";
}

const triple = hostTriple();
const extension = process.platform === "win32" ? ".exe" : "";
const sidecar = path.join(repo, "src-tauri", "binaries", `reelmind-mcp-${triple}${extension}`);

if (triple && fs.existsSync(sidecar)) {
  process.exit(0);
}

console.log("sidecar missing; building it once…");
execFileSync(process.execPath, [path.join(packageDir, "scripts", "build-sidecar.mjs")], {
  stdio: "inherit",
});
