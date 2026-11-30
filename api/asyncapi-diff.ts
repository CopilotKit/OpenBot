/**
 * The breaking-change check for api/asyncapi.yaml: `bun api/asyncapi-diff.ts <base.yaml> <head.yaml>`.
 *
 * The differences come from the AsyncAPI CLI's `diff` (pinned in api/asyncapi-tools), which wraps
 * the AsyncAPI Initiative's diff library. That library is still 0.x, and what it knows is the
 * AsyncAPI document's own structure: it calls a changed channel address, a removed channel or a
 * removed message breaking, and calls every change inside a message's payload schema
 * "unclassified", because a JSON Schema can be any depth and its rules are written per path.
 *
 * So this file relies on the library for one thing, the list of what changed and where, and decides
 * what a payload change means itself, strictly: a change is let through only when it is known to
 * take nothing from a client (new things, a new optional member, wording, an open enum that keeps
 * every value it had). Anything else fails, unless api/accepted-live-breaking-changes.md lists it
 * with its reason.
 *
 * It doesn't know which way a message goes. A message the app sends (an operation whose action is
 * `receive`, such as the screen's mouse and keys) is judged by the rules for one the app reads, so a
 * change that is safe only because the app sends it, a new value in an enum the app sends, fails
 * here though docs/api-and-migrations.md allows it in a request. List such a change in
 * api/accepted-live-breaking-changes.md, saying the app sends it.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

export type Change = {
  action: "add" | "remove" | "edit";
  path: string;
  type: "breaking" | "non-breaking" | "unclassified";
};

/** Wording: changing it changes no frame. */
const WORDING = new Set(["description", "summary", "title", "examples"]);

/**
 * Whether a path is a second copy of a change. The diff works on the document with every $ref
 * followed, so one change to a schema is reported where the schema is defined and again under every
 * message, channel and operation that uses it. The definition is judged; the copies are not.
 */
function isCopy(path: string): boolean {
  return (
    /^\/components\/messages\/[^/]+\/payload\/./.test(path) ||
    /^\/channels\/[^/]+\/messages\/[^/]+\/./.test(path) ||
    /^\/operations\/[^/]+\/messages\/[^/]+\/./.test(path) ||
    /^\/operations\/[^/]+\/channel\/./.test(path) ||
    /\/x-parser-[^/]+$/.test(path)
  );
}

/**
 * Whether a change is to wording only, on a schema, message, channel or operation. A payload member
 * that happens to be called "description" is a member, not wording.
 */
function isWording(path: string): boolean {
  const segments = path.split("/").slice(1);
  const last = segments[segments.length - 1] ?? "";
  const parent = segments[segments.length - 2] ?? "";
  return (
    (WORDING.has(last) && parent !== "properties") ||
    segments.includes("examples")
  );
}

/** An addition known to take nothing from a client. */
function isSafeAddition(change: Change): boolean {
  if (change.action !== "add") return false;
  // Something new: a channel, an operation, a message, a server, a component.
  if (/^\/(channels|operations|servers)\/[^/]+$/.test(change.path)) return true;
  if (/^\/channels\/[^/]+\/messages\/[^/]+$/.test(change.path)) return true;
  if (/^\/operations\/[^/]+\/messages\/[^/]+$/.test(change.path)) return true;
  if (/^\/components\/[^/]+\/[^/]+$/.test(change.path)) return true;
  // A new member of a payload. If it is also made required, that is its own change, under
  // `required`, and is not let through here.
  return /^\/components\/schemas\/.+\/properties\/[^/]+$/.test(change.path);
}

/** The two files, parsed: the diff says where a change is, and an open enum is judged by its values. */
export type Documents = { base: unknown; head: unknown };

/** The files at these paths, as the check reads them. */
export function documentsOf(base: string, head: string): Documents {
  return {
    base: parse(readFileSync(base, "utf8")),
    head: parse(readFileSync(head, "utf8")),
  };
}

/**
 * What a path in the diff names in one document. The diff works on the document with every `$ref`
 * followed, so a path can run through one: it is followed here too.
 */
function at(document: unknown, path: string, depth = 0): unknown {
  // A `$ref` that leads back to itself names nothing.
  if (depth > 32) return undefined;
  let node = document;
  for (const segment of path.split("/").slice(1)) {
    node = followed(document, node, depth);
    const key = segment.replaceAll("~1", "/").replaceAll("~0", "~");
    if (Array.isArray(node)) node = node[Number(key)];
    else if (node !== null && typeof node === "object")
      node = (node as Record<string, unknown>)[key];
    else return undefined;
  }
  return followed(document, node, depth);
}

/** A `$ref` to somewhere in the same document stands for what it names. */
function followed(document: unknown, node: unknown, depth: number): unknown {
  if (node === null || typeof node !== "object" || Array.isArray(node))
    return node;
  const ref = (node as { $ref?: unknown }).$ref;
  return typeof ref === "string" && ref.startsWith("#/")
    ? at(document, ref.slice(1), depth + 1)
    : node;
}

/** The open enum (`x-extensible-enum`) a change is to one value of, by its path. */
function openEnumOf(path: string): string | undefined {
  return /^(.+\/x-extensible-enum)\/\d+$/.exec(path)?.[1];
}

/**
 * Whether an open enum still has every value it had. A client reads a value it doesn't know as
 * "other", so new values take nothing from it, wherever they went: the diff reports a value put in
 * the middle of the list as every value after it edited and one more added at the end. The list can
 * be anywhere, a payload's schema or a channel binding's query. A value taken out fails, as does a
 * closed `enum` gaining one.
 */
function keepsEveryValue(list: string, documents: Documents): boolean {
  const before = at(documents.base, list);
  const after = at(documents.head, list);
  return (
    Array.isArray(before) &&
    Array.isArray(after) &&
    before.every((value) => after.includes(value))
  );
}

/** The lines of the accepted file: each names one change as `action path`. */
export function acceptedChanges(markdown: string): Set<string> {
  const accepted = new Set<string>();
  for (const line of markdown.split("\n")) {
    if (!line.startsWith("- ")) continue;
    const named = /`(add|remove|edit) (\/[^`]+)`/.exec(line);
    if (named) accepted.add(`${named[1]} ${named[2]}`);
  }
  return accepted;
}

/** The changes that fail the check, read against the two documents they were found in. */
export function failing(
  changes: readonly Change[],
  documents: Documents,
  accepted: ReadonlySet<string> = new Set(),
): Change[] {
  const kept = new Map<string, boolean>();
  const keeps = (list: string) => {
    let answer = kept.get(list);
    if (answer === undefined) {
      answer = keepsEveryValue(list, documents);
      kept.set(list, answer);
    }
    return answer;
  };
  return changes.filter((change) => {
    if (isCopy(change.path)) return false;
    if (accepted.has(`${change.action} ${change.path}`)) return false;
    if (isWording(change.path)) return false;
    const list = openEnumOf(change.path);
    if (list !== undefined) return !keeps(list);
    if (change.type === "breaking") return true;
    if (change.type === "non-breaking") return false;
    return !isSafeAddition(change);
  });
}

/** The changes from one file to the other that fail the check. */
export function check(
  base: string,
  head: string,
  accepted: ReadonlySet<string> = new Set(),
): Change[] {
  return failing(differences(base, head), documentsOf(base, head), accepted);
}

/** Every difference between two files, as the AsyncAPI CLI reports them. */
export function differences(base: string, head: string): Change[] {
  const cli = join(
    import.meta.dir,
    "asyncapi-tools/node_modules/.bin/asyncapi",
  );
  if (!existsSync(cli)) {
    throw new Error(
      "The AsyncAPI CLI is not installed. Run: bun install --cwd api/asyncapi-tools --frozen-lockfile",
    );
  }
  const run = spawnSync(
    cli,
    ["diff", base, head, "--type", "all", "--format", "json", "--no-error"],
    {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, ASYNCAPI_ANALYTICS: "false", CI: "true" },
    },
  );
  const start = run.stdout.indexOf("{");
  if (run.status !== 0 || start < 0) {
    throw new Error(
      `asyncapi diff failed (exit ${run.status}):\n${run.stdout}\n${run.stderr}`,
    );
  }
  const report = JSON.parse(run.stdout.slice(start)) as { changes: Change[] };
  return report.changes;
}

if (import.meta.main) {
  const [base, head] = process.argv.slice(2);
  if (!base || !head) {
    console.error("usage: bun api/asyncapi-diff.ts <base.yaml> <head.yaml>");
    process.exit(2);
  }
  const accepted = acceptedChanges(
    readFileSync(
      join(import.meta.dir, "accepted-live-breaking-changes.md"),
      "utf8",
    ),
  );
  const failed = check(base, head, accepted);
  if (failed.length === 0) {
    console.log("No change to api/asyncapi.yaml breaks a client.");
    process.exit(0);
  }
  for (const change of failed) {
    console.error(`${change.type}: \`${change.action} ${change.path}\``);
    if (process.env.GITHUB_ACTIONS) {
      console.error(
        `::error file=api/asyncapi.yaml::${change.type} change: ${change.action} ${change.path}`,
      );
    }
  }
  console.error(
    `\n${failed.length} change(s) to api/asyncapi.yaml could break a client. If one takes nothing from a client, list it with its reason in api/accepted-live-breaking-changes.md.`,
  );
  process.exit(1);
}
