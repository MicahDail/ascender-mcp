/**
 * Typed errors. Every error the server surfaces names the step that failed and a stable `cause` code,
 * and messages are redacted so the password, session ids and cookies never appear.
 */

export type ErrorCause =
  | "credential_missing"
  | "config_missing"
  | "credential_rejected"
  | "login_backoff"
  | "rate_limited"
  | "timeout"
  | "network_error"
  | "session_expired"
  | "not_found"
  | "http_error"
  | "parse_error"
  | "unknown";

export class AscenderError extends Error {
  constructor(
    message: string,
    public readonly cause: ErrorCause,
    public readonly step: string,
    public readonly fix?: string,
  ) {
    super(redact(message));
    this.name = new.target.name;
  }
  toJSON() {
    return { error: this.name, cause: this.cause, step: this.step, message: this.message, ...(this.fix ? { fix: this.fix } : {}) };
  }
}

export class RateLimitedError extends AscenderError {
  constructor(message: string, public readonly retryAfterMs: number | null, step = "request") {
    super(message, "rate_limited", step, "The portal asked to slow down (HTTP 429). Retry later; do not retry in a loop.");
  }
}
export class TimeoutError extends AscenderError {
  constructor(message: string, step = "request") {
    super(message, "timeout", step, "The request timed out. Check the network and retry.");
  }
}
export class NetworkError extends AscenderError {
  constructor(message: string, step = "request") {
    super(message, "network_error", step, "Could not reach the Ascender Parent Portal. Check the network connection and ASCENDER_PORTAL_URL.");
  }
}
export class HttpError extends AscenderError {
  constructor(message: string, public readonly status: number, step = "request", cause: ErrorCause = "http_error") {
    super(message, cause, step, "The portal's private pages may have changed (unofficial API).");
  }
}
export class ParseError extends AscenderError {
  constructor(message: string, step = "parse response") {
    super(message, "parse_error", step, "The portal's page format may have changed (unofficial private API).");
  }
}

const secrets = new Set<string>();
export function registerSecret(value: string | undefined | null) {
  if (value && value.length >= 3) secrets.add(value);
}

export function redact(input: string): string {
  let s = String(input ?? "");
  for (const v of secrets) if (v) s = s.split(v).join("[redacted]");
  s = s.replace(/((?:jsessionid|sessionid|awsalb|awsalbcors)=)[^&\s"';]+/gi, "$1[redacted]");
  s = s.replace(/((?:JSESSIONID|TCCSESSIONID|sessionId|TCCUSER|AWSALB|AWSALBCORS)=)[^;\s"']+/g, "$1[redacted]");
  s = s.replace(/(_csrf"?\s*[:=]\s*"?)([^"'&\s,}]+)/gi, "$1[redacted]");
  s = s.replace(/(password"?\s*[:=]\s*"?)([^"'&\s,}]+)/gi, "$1[redacted]");
  return s;
}

export function describeError(e: unknown): { error: string; cause: ErrorCause; step: string; message: string; fix?: string } {
  if (e instanceof AscenderError) return e.toJSON() as any;
  const msg = redact((e as any)?.message || String(e));
  return { error: (e as any)?.name || "Error", cause: "unknown", step: "tool call", message: msg };
}
