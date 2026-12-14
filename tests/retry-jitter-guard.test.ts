import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { resolve } from "node:path";
import {
  type Finding,
  scanFile,
  scanRepository,
} from "../scripts/retry-jitter-scan";
import {
  scanTypeScript,
  scanTypeScriptRepository,
} from "../scripts/retry-jitter-scan-ts";

// It runs git and reads every shell script, workflow, Dockerfile, Python and Rust file in the tree.
setDefaultTimeout(30_000);

/**
 * EVERY RETRY AND RESTART WAIT IS JITTERED, IN EVERY LANGUAGE (scripts/retry-jitter-scan.ts says
 * what it reads and why). Found 14 Dec 2026: backend #1334's s6 finish script doubled a restart wait
 * 1, 2, 4 ... 60 s on every container alike, and OpenBot's own Compose restart wrapper did the same;
 * the only guard read TypeScript.
 */

const ROOT = resolve(import.meta.dir, "..");

/** Kinds and lines, not wording. */
const flagged = (file: string, lines: string[]) =>
  scanFile(file, lines.join("\n")).map(({ line, kind }) => ({ line, kind }));

describe("every retry and restart wait is jittered, in every language", () => {
  test("a fixed-backoff shell loop fails and a jittered one passes", () => {
    // #1334's shape: an s6 finish script (s6 runs it after every exit, so the file is the loop)
    // doubling the wait, then counting it down a second at a time.
    const fixed = [
      "#!/bin/sh",
      'waited=$(cat "$STATE/backoff" 2>/dev/null || echo 0)',
      'if [ "$waited" -lt 1 ]; then wait=1; else wait=$((waited * 2)); fi',
      "left=$wait",
      'while [ "$left" -gt 0 ]; do',
      // Timed on purpose: shell text the jitter scanner reads, never run.
      "  sleep 1",
      "  left=$((left - 1))",
      "done",
    ];
    expect(flagged("docker/s6/s6-rc.d/api/finish", fixed)).toEqual([
      { line: 3, kind: "doubling-wait" },
      { line: 6, kind: "sleep-in-loop" },
    ]);
    // The same, the wait drawn at random from the doubled ceiling (POSIX sh: no $RANDOM).
    const jittered = [
      "#!/bin/sh",
      'waited=$(cat "$STATE/backoff" 2>/dev/null || echo 0)',
      'if [ "$waited" -lt 1 ]; then ceiling=1; else ceiling=$((waited * 2)); fi',
      "roll=$(od -An -N2 -tu2 /dev/urandom | tr -d ' ')",
      "left=$((roll % (ceiling + 1)))",
      'while [ "$left" -gt 0 ]; do',
      // Timed on purpose: shell text the jitter scanner reads, never run.
      "  sleep 1",
      "  left=$((left - 1))",
      "done",
    ];
    expect(flagged("docker/s6/s6-rc.d/api/finish", jittered)).toEqual([]);

    // A CI script's retry; a comment that says "jitter" is not one.
    const retry = [
      "#!/usr/bin/env bash",
      "delay=2",
      "for ((attempt = 1; attempt <= 5; attempt++)); do",
      '  "$@" && exit 0',
      "  # no jitter here",
      // Timed on purpose: shell text the jitter scanner reads, never run.
      '  sleep "$delay"',
      "  delay=$((delay * 2))",
      "done",
    ];
    expect(flagged("scripts/retry.sh", retry)).toEqual([
      { line: 6, kind: "sleep-in-loop" },
      { line: 7, kind: "doubling-wait" },
    ]);
    expect(
      flagged("scripts/retry.sh", [
        "#!/usr/bin/env bash",
        "ceiling=2",
        "for ((attempt = 1; attempt <= 5; attempt++)); do",
        '  "$@" && exit 0',
        '  sleep "$((RANDOM % (ceiling + 1)))"',
        "  ceiling=$((ceiling * 2))",
        "done",
      ]),
    ).toEqual([]);
  });

  test("a poll is flagged until it is jittered or says why it is exact", () => {
    expect(
      flagged("scripts/polls.sh", [
        "until curl -fsS https://registry.example/v2/; do sleep 2; done",
        "# exact-wait: polls this runner's own Postgres container",
        "until pg_isready -h 127.0.0.1; do sleep 1; done",
        "# exact-wait: local",
        'while kill -0 "$pid"; do sleep 0.1; done',
        "# jittered: the caller draws DELAY from a random range",
        'while ! ready; do sleep "$DELAY"; done',
        // Timed on purpose: shell text the jitter scanner reads, never run.
        "sleep 5",
      ]),
    ).toEqual([
      { line: 1, kind: "sleep-in-loop" },
      { line: 4, kind: "exact-wait-without-a-reason" },
    ]);
  });

  test("the shell inside workflows, Dockerfiles and Compose is read too", () => {
    expect(
      flagged(".github/workflows/wait.yml", [
        "jobs:",
        "  wait:",
        "    steps:",
        "      - name: Wait for the release, for as long as it takes",
        "        run: |",
        "          for _ in $(seq 1 30); do",
        '            gh release view "$TAG" && break',
        // Timed on purpose: shell text the jitter scanner reads, never run.
        "            sleep 10",
        "          done",
        "      - name: Then do nothing",
        "        run: echo done",
      ]),
    ).toEqual([{ line: 8, kind: "sleep-in-loop" }]);
    expect(
      flagged("desktop/Dockerfile", [
        "FROM alpine:3.22",
        "RUN for i in 1 2 3; do \\",
        "      apk add --no-cache curl && break; \\",
        // Timed on purpose: shell text the jitter scanner reads, never run.
        "      sleep 5; \\",
        "    done",
      ]),
    ).toEqual([{ line: 4, kind: "sleep-in-loop" }]);
    // Compose's `restart:` runs the entrypoint again: a doubling there is a restart backoff.
    expect(
      flagged("docker-compose.yml", [
        "services:",
        "  server:",
        "    entrypoint:",
        "      - /bin/sh",
        "      - -c",
        "      - |",
        '        if [ "$$waited" -lt 1 ]; then delay=1; else delay=$$((waited * 2)); fi',
        '        sleep "$$delay"',
      ]),
    ).toEqual([{ line: 7, kind: "doubling-wait" }]);
  });

  test("Python and Rust retries are read", () => {
    expect(
      flagged("agent-x/src/fetch.py", [
        "import random, time",
        "def fetch():",
        "    delay = 1",
        "    for attempt in range(5):",
        "        try_once()",
        "        time.sleep(delay)",
        "        delay *= 2",
        "def fetch_jittered():",
        "    for attempt in range(5):",
        "        try_once()",
        "        time.sleep(random.uniform(0, 2 ** attempt))",
      ]),
    ).toEqual([
      { line: 6, kind: "sleep-in-loop" },
      { line: 7, kind: "doubling-wait" },
    ]);
    expect(
      flagged("desktop/src-tauri/src/fetch.rs", [
        "use std::time::Duration;",
        "fn fixed() {",
        "    loop {",
        "        if try_once().is_ok() { break; }",
        "        std::thread::sleep(Duration::from_secs(2));",
        "    }",
        "}",
        "fn jittered(backoff: &mut Backoff) {",
        "    loop {",
        "        if try_once().is_ok() { break; }",
        "        std::thread::sleep(backoff.next_wait());",
        "    }",
        "}",
        "fn doubled(mut wait_ms: u64) -> u64 {",
        "    wait_ms *= 2;",
        "    wait_ms",
        "}",
        // `impl ... for` is not a loop; test modules wait on their own fakes.
        "impl Drop for Holder {",
        "    fn drop(&mut self) { std::thread::sleep(Duration::from_millis(5)); }",
        "}",
        "#[cfg(test)]",
        "mod tests {",
        "    fn waits() { loop { std::thread::sleep(Duration::from_millis(1)); } }",
        "}",
      ]),
    ).toEqual([
      { line: 5, kind: "sleep-in-loop" },
      { line: 15, kind: "doubling-wait" },
    ]);
  });

  test("no wait in OpenBot's shell, workflows, Dockerfiles, Compose, Python or Rust is unjittered", () => {
    const found: Finding[] = scanRepository(ROOT);
    expect(found).toEqual([]);
  });
});

describe("every retry in OpenBot's TypeScript waits a random time", () => {
  const tsFlagged = (file: string, lines: string[]) =>
    scanTypeScript(file, lines.join("\n")).map(({ line, kind }) => ({
      line,
      kind,
    }));

  test("a fixed backoff fails and a jittered one passes", () => {
    expect(
      tsFlagged("app/src/lib/reconnect.ts", [
        "const RETRY_MS = [1_000, 2_000, 5_000];",
        "export function reconnectDelay(failureCount: number) {",
        "  return Math.min(1000 * 2 ** failureCount, 30_000);",
        "}",
        "export function nextWait(wait: number) {",
        "  wait = Math.min(wait * 2, 30_000);",
        "  return wait;",
        "}",
        "export function again(tries: number, open: () => void) {",
        "  const ms = RETRY_MS[Math.min(tries, RETRY_MS.length - 1)];",
        "  setTimeout(open, ms);",
        "}",
        "export function jittered(failureCount: number, random = Math.random()) {",
        "  return random * Math.min(1000 * 2 ** failureCount, 30_000);",
        "}",
        "export function exact(open: () => void) {",
        "  // exact-wait: waits for this page's own repaint only",
        "  setTimeout(open, RETRY_MS[0]);",
        "}",
      ]),
    ).toEqual([
      { line: 3, kind: "exponential" },
      { line: 6, kind: "doubling-wait" },
      { line: 10, kind: "fixed-retry-wait" },
    ]);
  });

  test("no retry in OpenBot's TypeScript waits without jitter", () => {
    expect(scanTypeScriptRepository(ROOT)).toEqual([]);
  });
});
