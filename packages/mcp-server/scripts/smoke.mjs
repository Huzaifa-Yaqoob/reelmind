import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Read-only smoke against the person's real database. Safe to run while the app is open.
const packageDir = path.resolve(import.meta.dirname, "..");
const transport = new StdioClientTransport({
  command: "node",
  args: [path.join(packageDir, "dist/index.js")],
  env: { ...process.env },
  stderr: "pipe",
});

const client = new Client({ name: "reelmind-smoke", version: "0.0.0" });
await client.connect(transport);

const tools = await client.listTools();
const stats = await client.callTool({ name: "get_history_stats", arguments: {} });
const library = await client.callTool({ name: "list_library", arguments: { limit: 3 } });

const payload = (result) =>
  JSON.parse(result.content?.find?.((item) => item.type === "text")?.text ?? "{}");

console.log("tools:", tools.tools.length);
console.log("history:", JSON.stringify(payload(stats).data));
console.log("library:", JSON.stringify(payload(library).data));

await client.close();
