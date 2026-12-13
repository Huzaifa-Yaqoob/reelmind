import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

import { toToolError } from "./errors.js";

export function ok(data: unknown): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ ok: true, data }, null, 2) }],
    structuredContent: { ok: true, data },
  };
}

export function fail(error: unknown): CallToolResult {
  const payload = toToolError(error).toPayload();
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ ok: false, error: payload }, null, 2) }],
    structuredContent: { ok: false, error: payload },
  };
}

export async function run<T>(fn: () => T | Promise<T>): Promise<CallToolResult> {
  try {
    return ok(await fn());
  } catch (error) {
    return fail(error);
  }
}
