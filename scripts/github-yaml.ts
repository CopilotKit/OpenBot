/**
 * A workflow's triggers read the way GitHub reads them when it takes a dispatch, not the way our
 * tests do.
 *
 * Bun.YAML and the `yaml` package read YAML 1.2, where `on`, `off`, `yes` and `010` are the strings
 * they look like. GitHub checks a dispatch's inputs against the workflow's `on:` block read with
 * YAML 1.1's types: an unquoted `on` or `yes` is the boolean true, `off` false, `010` the octal 8,
 * `0x1F` 31 and `1_000` 1000. So `options: [on, off]` offers "true" and "false", and dispatching
 * `action=on` is refused with HTTP 422 "Provided value 'on' for input 'action' not in the list of
 * allowed values": the release freeze never started for 1.2.17. GitHub's own workflow parser
 * (@actions/workflow-parser 0.3.62) and actionlint 1.7.12 both read `on` as "on", so neither
 * catches it.
 *
 * Probed on CopilotKit/OpenBot on 11 December 2026 by dispatching a workflow whose choice options
 * were `[on, off, ...]` and `[yes, y, null, 0x1F, 1_000, On, 010]`: GitHub accepted `true`,
 * `false`, `31`, `1000`, `8` and `y`, and refused `on`, `off`, `On`, `yes`, `0x1F`, `1_000`, `010`
 * and `null`; a quoted `"on"` it accepted. That is YAML 1.1 as PyYAML and Ruby's Psych read it:
 * `y` and `n` stay strings, which the `yaml` package's 1.1 schema would make booleans, so they are
 * put back here.
 *
 * Only the `on:` block was probed. The jobs and steps are read by the runner's own parser, which
 * reads YAML 1.2 the way @actions/workflow-parser does, so they are left as written.
 */
import { type Document, parseDocument, Scalar, visit } from "yaml";

/** YAML 1.1's one-letter booleans, which GitHub keeps as strings (probed above). */
const KEPT_AS_STRINGS = new Set(["y", "Y", "n", "N"]);

/** The text a plain scalar was written as. */
function written(node: Scalar): string {
  const token = node.srcToken;
  return token && "source" in token ? token.source : String(node.value);
}

type Plain = { node: Scalar; trigger: boolean; inTriggers: boolean };

/**
 * Every plain (unquoted) scalar, in document order: whether it is the top-level `on:` key itself,
 * and whether it sits inside the `on:` block.
 */
function plainScalars(document: Document): Plain[] {
  const out: Plain[] = [];
  visit(document, {
    Scalar(key, node, path) {
      if (node.type !== Scalar.PLAIN) return;
      // path is [Document, YAMLMap, Pair, ...]: path[2] is the top-level entry this sits in.
      const top = path[2] as { key?: unknown } | undefined;
      const topKey = top?.key instanceof Scalar ? written(top.key) : undefined;
      const trigger =
        key === "key" && path.length === 3 && written(node) === "on";
      out.push({ node, trigger, inTriggers: topKey === "on" && !trigger });
    },
  });
  return out;
}

function read(content: string, version: "1.1" | "1.2"): Document {
  return parseDocument(content, { version, keepSourceTokens: true });
}

/** The `on:` block of a workflow as GitHub reads it when it checks a dispatch. */
export function triggersAsGitHub(content: string): Record<string, unknown> {
  const document = read(content, "1.1");
  for (const { node, trigger } of plainScalars(document)) {
    const source = written(node);
    if (trigger || KEPT_AS_STRINGS.has(source)) node.value = source;
  }
  const value = (document.toJS() ?? {}) as Record<string, unknown>;
  return (value.on ?? {}) as Record<string, unknown>;
}

/** How GitHub turns a value it read into the string a dispatch is compared with. */
export function asGitHubString(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value);
}

export type Misread = {
  line: number;
  /** As written in the file. */
  written: string;
  /** As GitHub reads it. */
  github: string;
};

/**
 * Every plain (unquoted) value in a workflow's `on:` block that GitHub reads as something other
 * than what YAML 1.2, and so every test of ours, reads: an unquoted `on`, `yes`, `010` or `1_000`.
 * Each must be quoted, or written the way GitHub reads it. Both readings walk the same text, so
 * their scalars pair up one for one.
 */
export function misreadByGitHub(content: string): Misread[] {
  const asWritten = plainScalars(read(content, "1.2"));
  const asGitHub = plainScalars(read(content, "1.1"));
  const out: Misread[] = [];
  asWritten.forEach(({ node, inTriggers }, i) => {
    const source = written(node);
    if (!inTriggers || KEPT_AS_STRINGS.has(source)) return;
    const github = asGitHub[i]?.node.value;
    if (Object.is(node.value, github)) return;
    out.push({
      line: content.slice(0, node.range?.[0] ?? 0).split("\n").length,
      written: source,
      github: asGitHubString(github),
    });
  });
  return out;
}
