#!/usr/bin/env node
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

/**
 * Tiny bridge for agents or scripts that cannot attach an MCP client directly.
 * It speaks to the same server over stdio and prints the JSON envelope.
 *
 *   node scripts/mcp-cli.mjs --db /path/to.db list
 *   node scripts/mcp-cli.mjs --db /path/to.db call list_library '{"limit":5}'
 */

const packageDir = path.resolve(import.meta.dirname, "..");
const argv = process.argv.slice(2);
let dbPath = process.env.REELMIND_DB_PATH;
const rest = [];

for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index];
  if (arg === "--db") {
    dbPath = argv[index + 1];
    index += 1;
  } else if (arg === "--help" || arg === "-h") {
    console.log(`reelmind mcp bridge

  node scripts/mcp-cli.mjs [--db <path>] list
  node scripts/mcp-cli.mjs [--db <path>] call <tool> '<json arguments>'
`);
    process.exit(0);
  } else {
    rest.push(arg);
  }
}

const [command, tool, rawArgs] = rest;
if (command !== "list" && command !== "call") {
  console.error("usage: mcp-cli.mjs [--db <path>] list | call <tool> '<json>'");
  process.exit(2);
}

let args = {};
if (command === "call") {
  if (!tool) {
    console.error("call needs a tool name");
    process.exit(2);
  }
  if (rawArgs) {
    try {
      args = JSON.parse(rawArgs);
    } catch (error) {
      console.error(`arguments are not valid JSON: ${error.message}`);
      process.exit(2);
    }
  }
}

const transport = new StdioClientTransport({
  command: "node",
  args: [path.join(packageDir, "dist", "index.js"), ...(dbPath ? ["--db", dbPath] : [])],
  env: { ...process.env },
  stderr: "inherit",
});

const client = new Client({ name: "reelmind-cli", version: "0.0.0" });
await client.connect(transport);

try {
  if (command === "list") {
    const result = await client.listTools();
    console.log(JSON.stringify(result.tools.map((item) => ({ name: item.name, description: item.description })), null, 2));
  } else {
    const result = await client.callTool({ name: tool, arguments: args });
    const text = result.content?.find?.((item) => item.type === "text")?.text ?? "{}";
    console.log(text);
    if (result.isError) process.exitCode = 1;
  }
} finally {
  await client.close();
}
