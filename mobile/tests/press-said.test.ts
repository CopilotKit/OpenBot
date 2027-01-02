import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
  NOT_DONE,
  pressSentence,
  UNREACHED_NOT_DONE,
} from "../src/shared-copy/unsent-words";

// It reads every file under the phone's source.
setDefaultTimeout(15_000);

/**
 * EVERY PRESS AND SCREEN ON THE PHONE SAYS A FAILURE THROUGH THE ONE RULE (`pressSaid`, src/unsent.ts, the web app's
 * `pressSentence`). A screen that said `failure instanceof Error ? failure.message : "..."` said a server error's own
 * text (a 500's words about its internals) as the failure. This finds any screen that still picks its words from
 * the error itself.
 */
const SRC = join(import.meta.dir, "..", "src");
const RULE = join(SRC, "unsent.ts");

/** `failure instanceof Error ? failure.message : ...`, `query.error instanceof ApiError && ... ? query.error.message`. */
const OWN_TEXT =
  /([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\s+instanceof\s+(?:Error|ApiError)(?:\s*&&\s*[\w$.]+\.message)?\s*\?\s*[\w$.]+\.message\b/;
/** `error: save.error?.message`: a write's failure handed on in its own words. */
const HANDED_ON = /\.error\??\.message\b/;
/** `if (error instanceof ApiError) return error.message;` */
const RETURNED =
  /instanceof\s+ApiError[^;{]*\)\s*return\s+[\w$.]+\.message\s*;/;

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory())
      return entry.name === "shared-copy" ? [] : files(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)
      ? [path]
      : [];
  });
}

function around(text: string): string[] {
  const found: string[] = [];
  if (OWN_TEXT.test(text)) found.push("says the error's own text");
  if (HANDED_ON.test(text)) found.push("hands on an error's own text");
  if (RETURNED.test(text)) found.push("returns a refusal's own text");
  return found;
}

test("every phone screen says a failure through pressSaid, never the error's own text", () => {
  const astray: string[] = [];
  for (const file of files(SRC)) {
    if (file === RULE) continue;
    for (const way of around(readFileSync(file, "utf8")))
      astray.push(`${relative(SRC, file)}: ${way}`);
  }
  expect(astray).toEqual([]);
});

test("the scan finds the shapes it is meant to, and lets the rule through", () => {
  expect(
    around(
      'setError(\n  failure instanceof Error\n    ? failure.message\n    : "Could not complete this action.",\n);',
    ),
  ).toEqual(["says the error's own text"]);
  expect(around("error: save.error?.message,")).toEqual([
    "hands on an error's own text",
  ]);
  expect(
    around("if (error instanceof ApiError) return error.message;"),
  ).toEqual(["returns a refusal's own text"]);
  expect(
    around('setError(pressSaid(failure, "Could not complete this action."));'),
  ).toEqual([]);
  // Reading a message to tell what it is, not to say it.
  expect(
    around(
      "if (error instanceof Error && error.message === IN_NO_ORGANIZATION) return [];",
    ),
  ).toEqual([]);
});

test("a press OpenBot failed says the press's own words; a refusal says the server's sentence", () => {
  const own = "Couldn't connect. Try again.";
  for (const status of [500, 504, 401])
    expect(
      pressSentence(
        { reached: true, status, said: "insert failed: pool exhausted" },
        "phone",
        own,
      ),
    ).toBe(own);
  expect(
    pressSentence({ reached: true, status: 500, said: "boom" }, "phone"),
  ).toBe(NOT_DONE);
  expect(
    pressSentence(
      { reached: true, status: 409, said: "Gmail is ready to use." },
      "phone",
      own,
    ),
  ).toBe("Gmail is ready to use.");
  // An outside service's refusal OpenBot passes on: its sentence, the person's to act on.
  expect(
    pressSentence(
      {
        reached: true,
        status: 502,
        said: "Composio would not take this deployment's key.",
      },
      "phone",
      own,
    ),
  ).toBe("Composio would not take this deployment's key.");
  expect(pressSentence({ reached: false }, "phone", own)).toBe(
    UNREACHED_NOT_DONE,
  );
});
