/**
 * THE APP'S LAST FAILED REQUESTS, FOR A BUG REPORT.
 *
 * A report says what went wrong in the person's words. What support needs beside them is which of
 * the app's requests failed, so the server's own logs can be found by their request ids. The person
 * never sees this list or types any of it: Report a bug sends it as `client.recentFailures`.
 *
 * Filled at the one place the app's requests end (`watchRequest` in lib/desktop/problems.ts, which
 * `lib/client.ts` calls for every request). Only the last {@link RECENT_FAILURES} are kept, in memory,
 * and nothing survives a reload.
 *
 * ONLY WHAT SUPPORT NEEDS. When it failed, the method, the path without its query or fragment, the
 * status, the server's request id and the problem's `code`. Never a body, a query string, a header, a
 * cookie or a token.
 *
 * No imports, so the transport can record here without a cycle.
 */

/** How many failed requests are kept. The server takes at most this many. */
export const RECENT_FAILURES = 20;

/** One failed request, as a report sends it. */
export type RecentFailure = {
  /** When it was answered, as an ISO 8601 time. */
  at: string;
  /** "GET", "POST", ... */
  method: string;
  /** The pathname only, never the query or the fragment. */
  path: string;
  /** The status it was answered with, 400 or more. */
  status: number;
  /** The server's id for the request (`X-Request-Id`, or a problem's `requestId`), when it gave one. */
  requestId?: string;
  /** The problem's stable `code`, when it gave one. */
  code?: string;
};

const MAX_PATH = 300;
const MAX_ID = 200;
const MAX_CODE = 100;

let ring: RecentFailure[] = [];

/** The path without a query or a fragment, whatever form it was given in. */
function pathOnly(path: string): string {
  try {
    return new URL(path, "http://openbot.invalid").pathname;
  } catch {
    return path.split(/[?#]/, 1)[0] ?? "";
  }
}

/** A short, plain token, or nothing: an id or a code is never free text. */
function token(value: string | undefined, max: number): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length > max) return undefined;
  return /^[A-Za-z0-9_.:-]+$/.test(trimmed) ? trimmed : undefined;
}

/** Keep one failed request, dropping the oldest past {@link RECENT_FAILURES}. Never throws. */
export function noteFailure(failure: {
  at: number;
  method: string;
  path: string;
  status: number;
  requestId?: string;
  code?: string;
}): void {
  if (!Number.isInteger(failure.status) || failure.status < 400) return;
  const requestId = token(failure.requestId, MAX_ID);
  const code = token(failure.code, MAX_CODE);
  const kept: RecentFailure = {
    at: new Date(failure.at).toISOString(),
    method: failure.method.toUpperCase().slice(0, 10),
    path: pathOnly(failure.path).slice(0, MAX_PATH),
    status: failure.status,
    ...(requestId ? { requestId } : {}),
    ...(code ? { code } : {}),
  };
  ring = [...ring, kept].slice(-RECENT_FAILURES);
}

/** The failed requests kept, oldest first. */
export function recentFailures(): RecentFailure[] {
  return ring.map((failure) => ({ ...failure }));
}

/** For a test: forget every failed request kept. */
export function forgetRecentFailures(): void {
  ring = [];
}
