/**
 * EVERY RETRY AND RESTART WAIT IS JITTERED, IN EVERY LANGUAGE WE WRITE ONE IN.
 *
 * David, 12 Dec 2026: "jitter is always good so we don't storm the db". A wait that is the same for
 * every caller brings back together everything one outage failed, to fail together again. The
 * leaders never retry on a fixed beat: AWS's full jitter (Builders' Library, "Timeouts, retries and
 * backoff with jitter"), gRPC's connection backoff (multiplier 1.6, jitter 0.2), the Anthropic and
 * OpenAI SDKs (each wait scaled by a random 0.75 to 1). No open-source linter checks this (searched
 * 14 Dec 2026: ShellCheck, Semgrep's registry, Clippy and Ruff have no such rule), so this does.
 *
 * Only TypeScript was read until 14 Dec 2026, when a server's s6 finish script that doubled its
 * restart wait 1, 2, 4 ... 60 s on every container alike went unseen. This reads the rest,
 * lexically:
 *
 * - shell: *.sh, extensionless scripts with a shell shebang, s6 run and finish scripts, Dockerfiles,
 *   and the shell inside YAML (workflow and action `run:` steps, Compose and Helm commands);
 * - Python and Rust.
 *
 * It flags:
 * - `sleep-in-loop`: a sleep inside a loop when no enclosing loop draws anything at random. An s6
 *   run or finish script is itself a loop (s6 runs it again after each exit), so the whole file is.
 * - `doubling-wait`: a wait doubled or raised to a power (`$((delay * 2))`, `1 << try`,
 *   `delay *= 2`, `2 ** n`) where its loop, or else its file, draws nothing at random.
 *
 * A random part is `$RANDOM`, /dev/urandom, `shuf`, awk's `rand()`, Python's `random`, Rust's
 * `rand`, or a helper named for jitter (anything with "jitter" in it, Rust's jittered `Backoff`).
 *
 * A wait that must stay exact says so within the three lines before it, in a comment:
 * `exact-wait: <why, in four words or more>`. Polling something only this machine or this runner
 * holds (its own child process, a local port, a lock file) is the usual reason: it storms nothing.
 *
 * Declarative restart and probe settings are the platform's, not ours, and the platform already
 * spreads or owns them: Docker's restart policy (a delay that doubles from 100 ms, not settable),
 * Kubernetes' CrashLoopBackOff and Job backoffLimit (the kubelet's), and probes (each probe worker
 * starts at a random point in its period). Compose `restart:`, `healthcheck:` and Helm probe values
 * therefore carry no wait we choose; any shell they run is read like the rest.
 *
 * ci-reads: ** (every tracked shell, YAML, Dockerfile, Python and Rust file, found by git ls-files)
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export type Finding = {
  file: string;
  line: number;
  kind: string;
  text: string;
};

type Lang = "shell" | "python" | "rust";

/**
 * `exact-wait: <why>` for a wait that must stay as it is; `jittered: <where>` for a wait drawn at
 * random somewhere this reader can't see (another file's helper, a value passed in).
 */
const MARKER = /(?:#|\/\/)\s*(?:exact-wait|jittered):\s*(.*)$/;

/** Which reader a file needs, from its path and first line; undefined when it holds no waits we read. */
export function languageOf(file: string, firstLine = ""): Lang | undefined {
  const name = file.split("/").pop() ?? file;
  if (/\.(sh|bash)$/.test(name)) return "shell";
  if (/^Dockerfile|\.Dockerfile$|^Containerfile/.test(name)) return "shell";
  if (/\.(ya?ml|tpl)$/.test(name)) return "shell";
  if (isS6Script(file)) return "shell";
  if (/\.py$/.test(name)) return "python";
  if (/\.rs$/.test(name)) return "rust";
  if (!name.includes(".") && /^#!.*\b(sh|bash|dash|ash|zsh)\b/.test(firstLine))
    return "shell";
  return undefined;
}

/** An s6 service's run or finish script: s6 runs it again after every exit, so the file is a loop. */
export function isS6Script(file: string): boolean {
  return /(^|\/)s6[^/]*\/.*\/(run|finish)$/.test(file);
}

/**
 * Not read: fixtures (copies of rendered charts and recorded files, not code we run), and Python and
 * Rust test code, which waits on its own fakes, as the TypeScript guard reads no test either. Shell
 * test scripts ARE read: they are the CI scripts that reach registries, clusters and clouds.
 */
export function isSkipped(file: string, language: Lang): boolean {
  if (/(^|\/)(fixtures|test-fixtures|vendor|node_modules)\//.test(file))
    return true;
  if (language === "shell") return false;
  return (
    /(^|\/)(tests?|__tests__)\//.test(file) ||
    /(^|\/)(test_[^/]*\.py|[^/]*_test\.py|conftest\.py|[^/]*_tests\.rs|tests\.rs)$/.test(
      file,
    )
  );
}

function reasonOk(reason: string): boolean {
  return reason.trim().split(/\s+/).filter(Boolean).length >= 4;
}

/** The marker on the line or the three before it: a reason, a reason too short, or none. */
function markerFor(
  lines: string[],
  index: number,
): "ok" | { line: number; text: string } | undefined {
  for (let at = index; at >= Math.max(0, index - 3); at--) {
    const match = MARKER.exec(lines[at] ?? "");
    if (!match) continue;
    if (reasonOk(match[1] ?? "")) return "ok";
    return { line: at + 1, text: (lines[at] ?? "").trim().slice(0, 100) };
  }
  return undefined;
}

function report(
  found: Finding[],
  file: string,
  lines: string[],
  index: number,
  kind: string,
): void {
  const marker = markerFor(lines, index);
  if (marker === "ok") return;
  if (marker) {
    found.push({
      file,
      line: marker.line,
      kind: "exact-wait-without-a-reason",
      text: marker.text,
    });
    return;
  }
  found.push({
    file,
    line: index + 1,
    kind,
    text: (lines[index] ?? "").trim().slice(0, 100),
  });
}

type Range = { from: number; to: number };

function anyRandom(code: string[], ranges: Range[], random: RegExp): boolean {
  return ranges.some(({ from, to }) =>
    random.test(code.slice(from, to + 1).join("\n")),
  );
}

// ---------------------------------------------------------------------------------------------
// Shell, and the shell inside Dockerfiles and YAML.

const SHELL_RANDOM = /\bRANDOM\b|\/dev\/u?random|\bshuf\b|\brand\(|jitter/i;
const WAIT_NAME =
  /wait|delay|backoff|sleep|pause|interval|ceiling|retry|cap\b|nap|every|poll/i;

/** A line with its comment taken off: `#` at the start or after a space, outside `${#...}`. */
function shellCode(line: string): string {
  return line.replace(/(^|\s)#.*$/, "$1");
}

export function scanShell(file: string, text: string): Finding[] {
  const lines = text.split("\n");
  const code = lines.map(shellCode);
  const found: Finding[] = [];
  const open: number[] = [];
  // Lines a loop keyword was seen on, waiting for their `do`. A keyword in prose (a YAML description's
  // "for") is forgotten after three lines, so a later line that starts "do not" opens nothing.
  let pending: number[] = [];
  const loops: Range[] = [];
  const sleeps: { index: number; enclosing: number[] }[] = [];
  const doublings: { index: number; enclosing: number[] }[] = [];
  const event =
    /(?:^|[\s;&|({`"'=:])(while|until|for)\s|(?:^|;|&&|\|\|)\s*(do)(?=\s|$|;)|(?:^|;|&&|\|\|)\s*(done)(?=\s|$|;|\||>|<|\)|&|`|"|')|(?:^|[\s;&|({`"'-])(sleep)\}?\s+(?=[0-9$"'.({])/g;
  for (let index = 0; index < code.length; index++) {
    const line = code[index] ?? "";
    pending = pending.filter((at) => index - at <= 3);
    event.lastIndex = 0;
    for (let match = event.exec(line); match; match = event.exec(line)) {
      if (match[1]) pending.push(index);
      else if (match[2] === "do" && pending.length > 0) {
        pending.pop();
        open.push(index);
      } else if (match[3] === "done" && open.length > 0)
        loops.push({ from: open.pop() as number, to: index });
      else if (match[4]) sleeps.push({ index, enclosing: [...open] });
      if (match[0].length === 0) event.lastIndex++;
    }
    if (isDoubling(line)) doublings.push({ index, enclosing: [...open] });
  }
  // Loops still open at the end of the text close there.
  while (open.length > 0)
    loops.push({ from: open.pop() as number, to: code.length - 1 });
  const rangeOf = (from: number): Range =>
    loops.find((loop) => loop.from === from) ?? { from, to: code.length - 1 };
  const wholeFile: Range = { from: 0, to: code.length - 1 };
  const fileIsLoop = isS6Script(file);

  for (const { index, enclosing } of sleeps) {
    if (enclosing.length === 0 && !fileIsLoop) continue;
    const scopes = enclosing.map(rangeOf);
    if (fileIsLoop) scopes.push(wholeFile);
    if (SHELL_RANDOM.test(code[index] ?? "")) continue;
    if (anyRandom(code, scopes, SHELL_RANDOM)) continue;
    report(found, file, lines, index, "sleep-in-loop");
  }
  for (const { index, enclosing } of doublings) {
    const scopes = enclosing.length > 0 ? enclosing.map(rangeOf) : [wholeFile];
    if (fileIsLoop) scopes.push(wholeFile);
    if (anyRandom(code, scopes, SHELL_RANDOM)) continue;
    report(found, file, lines, index, "doubling-wait");
  }
  return found.sort((a, b) => a.line - b.line);
}

/** A wait doubled or raised to a power in shell arithmetic. */
function isDoubling(line: string): boolean {
  // `name=$(( ... ))`, `(( name *= 2 ))`, `let name*=2`.
  const arithmetic = /(?:(\w+)=)?\$?\(\(([\s\S]*?)\)\)/g;
  for (
    let match = arithmetic.exec(line);
    match;
    match = arithmetic.exec(line)
  ) {
    const target = match[1] ?? "";
    const body = match[2] ?? "";
    const grows = /\*\s*2\b(?!\d)|\b2\s*\*\s*[$\w]|\*\*|<<|\*=\s*2\b/.test(
      body,
    );
    if (!grows) continue;
    if (WAIT_NAME.test(target) || WAIT_NAME.test(body)) return true;
  }
  return /\blet\s+\w*(wait|delay|backoff|sleep|pause|interval)\w*\s*\*=\s*2\b/i.test(
    line,
  );
}

// ---------------------------------------------------------------------------------------------
// Python.

const PYTHON_RANDOM = /\brandom\b|jitter|\buniform\(|\bsecrets\./i;

function pythonCode(line: string): string {
  return line.replace(/(^|\s)#.*$/, "$1");
}

function indentOf(line: string): number {
  return (/^\s*/.exec(line)?.[0] ?? "").replace(/\t/g, "    ").length;
}

export function scanPython(file: string, text: string): Finding[] {
  const lines = text.split("\n");
  const code = lines.map(pythonCode);
  const found: Finding[] = [];
  const blockEnd = (from: number): number => {
    const own = indentOf(code[from] ?? "");
    let last = from;
    for (let index = from + 1; index < code.length; index++) {
      const line = code[index] ?? "";
      if (line.trim() === "") continue;
      if (indentOf(line) <= own) break;
      last = index;
    }
    return last;
  };
  /** Loops around a line, and the function around it, innermost first. */
  const around = (index: number): { loops: Range[]; body: Range } => {
    const loops: Range[] = [];
    let indent = indentOf(code[index] ?? "");
    for (let at = index - 1; at >= 0; at--) {
      const line = code[at] ?? "";
      if (line.trim() === "" || indentOf(line) >= indent) continue;
      indent = indentOf(line);
      if (/^\s*(async\s+)?(for|while)\b/.test(line))
        loops.push({ from: at, to: blockEnd(at) });
      if (/^\s*(async\s+)?def\b/.test(line))
        return { loops, body: { from: at, to: blockEnd(at) } };
    }
    return { loops, body: { from: 0, to: code.length - 1 } };
  };
  for (let index = 0; index < code.length; index++) {
    const line = code[index] ?? "";
    if (/\bsleep\s*\(/.test(line) && !/\bdef\s+sleep\b/.test(line)) {
      const { loops } = around(index);
      if (
        loops.length > 0 &&
        !PYTHON_RANDOM.test(line) &&
        !anyRandom(code, loops, PYTHON_RANDOM)
      )
        report(found, file, lines, index, "sleep-in-loop");
    }
    const doubling =
      /\b(\w+)\s*\*=\s*2\b/.exec(line) ??
      /\b(\w+)\s*=.*\b\1\s*\*\s*2\b/.exec(line) ??
      /(?:\b2\s*\*\*\s*\w|\bpow\(\s*2\s*,)/.exec(line);
    if (doubling && WAIT_NAME.test(line)) {
      const { loops, body } = around(index);
      if (!anyRandom(code, loops.length > 0 ? loops : [body], PYTHON_RANDOM))
        report(found, file, lines, index, "doubling-wait");
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

// ---------------------------------------------------------------------------------------------
// Rust.

const RUST_RANDOM =
  /\brand(om)?\b|rand::|jitter|fastrand|getrandom|\bBackoff\b|next_wait/i;

/** Comments, strings and char literals blanked to spaces, newlines kept, so braces can be matched. */
function rustCode(text: string): string {
  let out = "";
  let at = 0;
  const blank = (piece: string) => piece.replace(/[^\n]/g, " ");
  while (at < text.length) {
    const rest = text.slice(at, at + 3);
    if (rest.startsWith("//")) {
      const end = text.indexOf("\n", at);
      const stop = end < 0 ? text.length : end;
      out += blank(text.slice(at, stop));
      at = stop;
    } else if (rest.startsWith("/*")) {
      const end = text.indexOf("*/", at + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += blank(text.slice(at, stop));
      at = stop;
    } else if (
      /^r#*"/.test(text.slice(at, at + 10)) &&
      !/\w/.test(text[at - 1] ?? "")
    ) {
      const hashes = /^r(#*)"/.exec(text.slice(at, at + 10))?.[1] ?? "";
      const close = `"${hashes}`;
      const end = text.indexOf(close, at + 2 + hashes.length);
      const stop = end < 0 ? text.length : end + close.length;
      out += blank(text.slice(at, stop));
      at = stop;
    } else if (text[at] === '"') {
      let end = at + 1;
      while (end < text.length && text[end] !== '"')
        end += text[end] === "\\" ? 2 : 1;
      out += blank(text.slice(at, end + 1));
      at = end + 1;
    } else if (
      /^'(\\.|[^'\\])'/.test(text.slice(at, at + 4)) ||
      /^'\\u\{/.test(rest)
    ) {
      const match = /^'(\\u\{[0-9a-fA-F]+\}|\\.|[^'\\])'/.exec(
        text.slice(at, at + 12),
      );
      const length = match ? match[0].length : 1;
      out += blank(text.slice(at, at + length));
      at += length;
    } else {
      // Plain code, copied up to the next character that can start a comment, a string or a char
      // literal: not one character at a time, with three slices and two patterns tried at each, as
      // it was (the repository-wide scanners read every file; scripts/real-clock-bounds.ts, 17 Dec
      // 2026).
      let next = at + 1;
      while (next < text.length && !`/r"'`.includes(text[next] as string))
        next++;
      out += text.slice(at, next);
      at = next;
    }
  }
  return out;
}

export function scanRust(file: string, text: string): Finding[] {
  const code = rustCode(text);
  const lines = text.split("\n");
  const codeLines = code.split("\n");
  const lineStarts: number[] = [0];
  for (let index = 0; index < code.length; index++)
    if (code[index] === "\n") lineStarts.push(index + 1);
  const lineAt = (offset: number): number => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((lineStarts[middle] ?? 0) <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  const matchBrace = (open: number): number => {
    let depth = 0;
    for (let index = open; index < code.length; index++) {
      if (code[index] === "{") depth++;
      else if (code[index] === "}") {
        depth--;
        if (depth === 0) return index;
      }
    }
    return code.length - 1;
  };
  // Test modules: `#[cfg(test)]` on an item skips that item's braces.
  const skipped: Range[] = [];
  for (const match of code.matchAll(/#\[cfg\(test\)\]/g)) {
    const open = code.indexOf("{", match.index);
    const semicolon = code.indexOf(";", match.index);
    if (open < 0 || (semicolon >= 0 && semicolon < open)) continue;
    skipped.push({ from: match.index ?? 0, to: matchBrace(open) });
  }
  const inSkipped = (offset: number) =>
    skipped.some(({ from, to }) => offset >= from && offset <= to);
  // Loops: `loop {`, `while ... {`, `for ... in ... {` in statement position (not `impl X for Y`).
  const loops: Range[] = [];
  for (const match of code.matchAll(
    /(?:^|[{};]|=>|:)\s*(?:'\w+\s*:\s*)?(loop|while|for)\b/gm,
  )) {
    const keyword = (match.index ?? 0) + match[0].lastIndexOf(match[1] ?? "");
    let depth = 0;
    let open = -1;
    for (let index = keyword; index < code.length; index++) {
      const char = code[index];
      if (char === "(" || char === "[") depth++;
      else if (char === ")" || char === "]") depth--;
      else if (char === ";" && depth === 0) break;
      else if (char === "{" && depth === 0) {
        open = index;
        break;
      }
    }
    if (open < 0) continue;
    if (match[1] === "for" && !/\bin\b/.test(code.slice(keyword, open)))
      continue;
    loops.push({ from: keyword, to: matchBrace(open) });
  }
  const found: Finding[] = [];
  const enclosingText = (offset: number): string[] =>
    loops
      .filter(({ from, to }) => offset > from && offset < to)
      .map(({ from, to }) => code.slice(from, to + 1));
  // The function a line is in, for a doubling outside any loop.
  const functionText = (offset: number): string => {
    let best: Range | undefined;
    for (const match of code.matchAll(/\bfn\s+\w+[^{;]*\{/g)) {
      const open = (match.index ?? 0) + match[0].length - 1;
      const close = matchBrace(open);
      if (offset > open && offset < close && (!best || open > best.from))
        best = { from: open, to: close };
    }
    return best ? code.slice(best.from, best.to + 1) : code;
  };
  for (const match of code.matchAll(/\bsleep\s*\(/g)) {
    const offset = match.index ?? 0;
    if (
      inSkipped(offset) ||
      /\bfn\s+$/.test(code.slice(Math.max(0, offset - 8), offset))
    )
      continue;
    const enclosing = enclosingText(offset);
    if (enclosing.length === 0) continue;
    const index = lineAt(offset);
    // Sleeping for ever holds a thread open; it is not a wait between tries.
    if (/Duration::MAX/.test(codeLines[index] ?? "")) continue;
    if (RUST_RANDOM.test(codeLines[index] ?? "")) continue;
    if (enclosing.some((loop) => RUST_RANDOM.test(loop))) continue;
    report(found, file, lines, index, "sleep-in-loop");
  }
  const doubling =
    /\b(\w+)\s*\*=\s*2\b|\b(\w+)\s*=\s*\2\s*\*\s*2\b|\.(?:saturating|checked|wrapping)_mul\(\s*2\s*\)|\b2(?:_?u\d+|_?i\d+)?\s*\.\s*(?:saturating_|checked_|wrapping_)?pow\(|\b1(?:_?u\d+)?\s*<<\s*\w/g;
  for (const match of code.matchAll(doubling)) {
    const offset = match.index ?? 0;
    if (inSkipped(offset)) continue;
    const index = lineAt(offset);
    if (!WAIT_NAME.test(codeLines[index] ?? "")) continue;
    const enclosing = enclosingText(offset);
    const scopes = enclosing.length > 0 ? enclosing : [functionText(offset)];
    if (scopes.some((scope) => RUST_RANDOM.test(scope))) continue;
    report(found, file, lines, index, "doubling-wait");
  }
  return found.sort((a, b) => a.line - b.line);
}

/** Every finding in one file. */
export function scanFile(file: string, text: string): Finding[] {
  const language = languageOf(file, text.slice(0, text.indexOf("\n") >>> 0));
  if (!language || isSkipped(file, language)) return [];
  if (language === "shell") return scanShell(file, text);
  if (language === "python") return scanPython(file, text);
  return scanRust(file, text);
}

/** Every finding in a checkout: its tracked files, read as their language says. */
export function scanRepository(root: string): Finding[] {
  const listed = Bun.spawnSync(["git", "-C", root, "ls-files", "-z"]);
  if (listed.exitCode !== 0)
    throw new Error(`git ls-files failed in ${root}: ${listed.stderr}`);
  const found: Finding[] = [];
  for (const file of listed.stdout.toString().split("\0").filter(Boolean)) {
    const name = file.split("/").pop() ?? file;
    // Only files a reader could take: a known extension, or no extension (a script with a shebang).
    if (name.includes(".") && !languageOf(file)) continue;
    let text: string;
    try {
      text = readFileSync(`${root}/${file}`, "utf8");
    } catch {
      continue; // listed but not a file here: a deletion not yet committed, or a submodule
    }
    // A raw NUL in a source file (a test's tar header, say) does not make it binary to us: a file
    // skipped for one hid an unjittered download retry in Desktop's deployment.rs until 14 Dec 2026.
    found.push(...scanFile(file, text.replaceAll("\u0000", " ")));
  }
  return found;
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "..");
  const found = scanRepository(root);
  for (const { file, line, kind, text } of found)
    console.log(`${file}:${line} ${kind}: ${text}`);
  console.log(`${found.length} unjittered wait(s).`);
  process.exit(found.length > 0 ? 1 : 0);
}
