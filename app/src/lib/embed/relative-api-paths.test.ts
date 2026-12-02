import { expect, test } from "bun:test";
import { join } from "node:path";

/**
 * Nothing in the app reaches the API by a relative address.
 *
 * Embedded in a host page, a relative `/api/...` goes to the host's origin, not the OpenBot's. Every
 * address that leaves the browser passes through `apiUrl` (lib/embed/config.ts), which `client`,
 * the generated client (through `client`), the sockets and the file links already do. This scans the
 * source for a literal `/api/` handed straight to something that makes a request, so a new one
 * cannot arrive unnoticed.
 */

const SRC = join(import.meta.dir, "..", "..");

/** A string, which is kept, or a comment, which becomes blanks that keep every line where it was. */
const STRING_OR_COMMENT =
  /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;

const RELATIVE_API =
  /\b(?:(?:fetch|new\s+WebSocket|new\s+EventSource)\s*\(|(?:src|href)\s*=\s*\{?)\s*["'`]\/api\//g;

function withoutComments(source: string): string {
  return source.replace(STRING_OR_COMMENT, (match, kept) =>
    kept ? match : match.replace(/[^\n]/g, " "),
  );
}

export function offenders(source: string): number[] {
  const text = withoutComments(source);
  return [...text.matchAll(RELATIVE_API)].map(
    (m) => text.slice(0, m.index).split("\n").length,
  );
}

test("the scan finds a relative address and ignores comments and apiUrl", () => {
  expect(offenders('fetch("/api/x")')).toEqual([1]);
  expect(offenders("a\nnew WebSocket(`/api/x`)")).toEqual([2]);
  expect(offenders('<img src="/api/x" />')).toEqual([1]);
  expect(offenders('<a href={"/api/x"}>')).toEqual([1]);
  expect(offenders("new EventSource(\n  '/api/x')")).toEqual([1]);
  expect(offenders('fetch(apiUrl("/api/x"))')).toEqual([]);
  expect(offenders('// fetch("/api/x")\n/* src="/api/x" */')).toEqual([]);
});

test("no source file hands a relative /api/ address to a request", async () => {
  const found: string[] = [];
  const glob = new Bun.Glob("**/*.{ts,tsx}");
  for await (const file of glob.scan({ cwd: SRC })) {
    if (
      file.startsWith("lib/api/generated/") ||
      file.startsWith("lib/embed/") ||
      /\.test\./.test(file)
    )
      continue;
    const source = await Bun.file(join(SRC, file)).text();
    for (const line of offenders(source)) found.push(`${file}:${line}`);
  }
  expect(found).toEqual([]);
});
