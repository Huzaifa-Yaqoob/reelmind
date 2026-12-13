export type ErrorCode =
  | "VALIDATION"
  | "NOT_FOUND"
  | "CONFLICT"
  | "DB_BUSY"
  | "DB_SCHEMA"
  | "PROVIDER"
  | "INTERNAL";

export interface ErrorPayload {
  code: ErrorCode;
  message: string;
  hint?: string;
  retryable: boolean;
}

/** Every domain failure is a sentence an agent can act on, not a stack trace. */
export class ToolError extends Error {
  readonly code: ErrorCode;
  readonly hint?: string;
  readonly retryable: boolean;

  constructor(code: ErrorCode, message: string, hint?: string, retryable = false) {
    super(message);
    this.name = "ToolError";
    this.code = code;
    this.hint = hint;
    this.retryable = retryable;
  }

  toPayload(): ErrorPayload {
    return {
      code: this.code,
      message: this.message,
      ...(this.hint ? { hint: this.hint } : {}),
      retryable: this.retryable,
    };
  }
}

export function isSqliteBusy(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /database is locked|SQLITE_BUSY|database table is locked/i.test(message);
}

export function toToolError(error: unknown): ToolError {
  if (error instanceof ToolError) return error;

  if (isSqliteBusy(error)) {
    return new ToolError(
      "DB_BUSY",
      "The library is busy because ReelMind is writing to it.",
      "Retry in a moment. The server retries briefly on its own.",
      true,
    );
  }

  if (error instanceof Error) {
    return new ToolError("INTERNAL", error.message);
  }

  return new ToolError("INTERNAL", String(error));
}
