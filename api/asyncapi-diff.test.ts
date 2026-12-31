import { expect, test, setDefaultTimeout } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { acceptedChanges, check } from "./asyncapi-diff";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (0 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/**
 * The breaking-change check, held to real changes to the real file: each test edits a copy of
 * api/asyncapi.yaml the way a pull request would, runs the AsyncAPI CLI's diff on the two, and says
 * whether the check must fail. Needs the CLI (bun install --cwd api/asyncapi-tools); without it the
 * tests are skipped, and CI's API job, which installs it, runs them.
 */

const SPEC = join(import.meta.dir, "asyncapi.yaml");
const installed = existsSync(
  join(import.meta.dir, "asyncapi-tools/node_modules/.bin/asyncapi"),
);

/** The changes that fail, after one edit to the file. */
function failuresAfter(from: string, to: string, accepted = ""): string[] {
  const original = readFileSync(SPEC, "utf8");
  expect(original).toContain(from);
  const head = join(mkdtempSync(join(tmpdir(), "asyncapi-diff-")), "head.yaml");
  writeFileSync(head, original.replace(from, to));
  return check(SPEC, head, acceptedChanges(accepted)).map(
    (change) => `${change.action} ${change.path}`,
  );
}

/**
 * The changes that fail between two edits of the file, for something the file doesn't have yet:
 * the base is the file with `base` put in place of `at`, the head with `head`.
 */
function failuresBetween(at: string, base: string, head: string): string[] {
  const original = readFileSync(SPEC, "utf8");
  expect(original.split(at)).toHaveLength(2);
  const folder = mkdtempSync(join(tmpdir(), "asyncapi-diff-"));
  const files = [base, head].map((text, index) => {
    const file = join(folder, `${index === 0 ? "base" : "head"}.yaml`);
    writeFileSync(file, original.replace(at, text));
    return file;
  });
  return check(files[0] as string, files[1] as string).map(
    (change) => `${change.action} ${change.path}`,
  );
}

const slow = { timeout: 120_000 };

/** The kinds dataChanged names, in the file's order. */
function dataChangedKinds(): string[] {
  const spec = parse(readFileSync(SPEC, "utf8")) as {
    components: {
      schemas: {
        DataChanged: {
          properties: { changed: { items: { "x-extensible-enum": string[] } } };
        };
      };
    };
  };
  return spec.components.schemas.DataChanged.properties.changed.items[
    "x-extensible-enum"
  ];
}

/** What the diff says when `bots` is taken out of the kinds: the last place goes, every place from bots's on changes. */
function afterBots(kinds: string[]): string[] {
  const at =
    "/components/schemas/DataChanged/properties/changed/items/x-extensible-enum";
  const from = kinds.indexOf("bots");
  expect(from).toBeGreaterThan(0);
  const last = kinds.length - 1;
  const edits: string[] = [];
  for (let index = last - 1; index >= from; index--)
    edits.push(`edit ${at}/${index}`);
  return [`remove ${at}/${last}`, ...edits];
}

test.skipIf(!installed)(
  "the file against itself breaks nothing",
  () => {
    expect(failuresAfter("asyncapi: 3.1.0", "asyncapi: 3.1.0")).toEqual([]);
  },
  slow,
);

test.skipIf(!installed)(
  "moving a socket's address fails",
  () => {
    expect(
      failuresAfter(
        "address: /api/v2/organizations/{organizationId}/conversation-events",
        "address: /api/v2/organizations/{organizationId}/conversation-happenings",
      ),
    ).toEqual(["edit /channels/conversationEvents/address"]);
  },
  slow,
);

test.skipIf(!installed)(
  "taking a message off a channel fails",
  () => {
    const original = readFileSync(SPEC, "utf8");
    const inChannel =
      '      threadError:\n        $ref: "#/components/messages/ThreadError"\n';
    const inOperation =
      '      - $ref: "#/channels/threadStream/messages/threadError"\n';
    expect(original).toContain(inChannel);
    expect(original).toContain(inOperation);
    const head = join(
      mkdtempSync(join(tmpdir(), "asyncapi-diff-")),
      "head.yaml",
    );
    writeFileSync(
      head,
      original.replace(inChannel, "").replace(inOperation, ""),
    );
    const failed = check(SPEC, head).map(
      (change) => `${change.action} ${change.path}`,
    );
    expect(failed).toContain(
      "remove /channels/threadStream/messages/threadError",
    );
  },
  slow,
);

test.skipIf(!installed)(
  "making a payload member required fails",
  () => {
    expect(
      failuresAfter(
        "        - lastMessageAgentId\n      properties:",
        "        - lastMessageAgentId\n        - summary\n      properties:",
      ),
    ).toEqual(["add /components/schemas/ConversationActivity/required/5"]);
  },
  slow,
);

test.skipIf(!installed)(
  "changing a payload member's type fails",
  () => {
    expect(
      failuresAfter(
        "        confirmFrames:\n          type: boolean",
        "        confirmFrames:\n          type: string",
      ),
    ).toEqual([
      "edit /components/schemas/ScreenHello/properties/confirmFrames/type",
    ]);
  },
  slow,
);

test.skipIf(!installed)(
  "removing a payload member fails",
  () => {
    expect(
      failuresAfter(
        "        fatal:\n          type: boolean\n          description: True when connecting again will not help.\n",
        "",
      ),
    ).toEqual(["remove /components/schemas/TerminalError/properties/fatal"]);
  },
  slow,
);

test.skipIf(!installed)(
  "a new optional payload member passes",
  () => {
    expect(
      failuresAfter(
        "        fatal:\n          type: boolean\n",
        "        code:\n          type: string\n        fatal:\n          type: boolean\n",
      ),
    ).toEqual([]);
  },
  slow,
);

test.skipIf(!installed)(
  "a new value of an open enum passes",
  () => {
    expect(
      failuresAfter(
        "              - routines\n              - computers\n",
        "              - routines\n              - computers\n              - teams\n",
      ),
    ).toEqual([]);
  },
  slow,
);

test.skipIf(!installed)(
  "a new value in the middle of an open enum passes",
  () => {
    expect(
      failuresAfter(
        "              - approvals\n              - needsYou\n",
        "              - approvals\n              - apps\n              - needsYou\n",
      ),
    ).toEqual([]);
  },
  slow,
);

test.skipIf(!installed)(
  "taking a value out of an open enum fails",
  () => {
    expect(
      failuresAfter(
        "              - needsYou\n              - bots\n",
        "              - needsYou\n",
      ),
    ).toEqual(
      // Every value after it moves up one, and the last place goes: read from the file, so a new
      // kind added at the end of the list doesn't change what this test asks.
      afterBots(dataChangedKinds()),
    );
  },
  slow,
);

/** In the conversation events socket's query, which is not under the components. */
const QUERY_AT = "          properties:\n            capabilities:\n";
const queryEnum = (values: string[]) =>
  `          properties:\n            shape:\n              type: string\n              x-extensible-enum:\n${values.map((value) => `                - ${value}\n`).join("")}            capabilities:\n`;

test.skipIf(!installed)(
  "an open enum outside the components gains a value anywhere, and loses none",
  () => {
    expect(
      failuresBetween(
        QUERY_AT,
        queryEnum(["one", "two"]),
        queryEnum(["one", "three", "two"]),
      ),
    ).toEqual([]);
    expect(
      failuresBetween(QUERY_AT, queryEnum(["one", "two"]), queryEnum(["two"])),
    ).toEqual([
      "remove /channels/conversationEvents/bindings/ws/query/properties/shape/x-extensible-enum/1",
      "edit /channels/conversationEvents/bindings/ws/query/properties/shape/x-extensible-enum/0",
    ]);
  },
  slow,
);

test.skipIf(!installed)(
  "a new value of a closed enum the server sends fails",
  () => {
    expect(
      failuresAfter(
        "          enum:\n            - GET\n            - POST\n            - PUT\n",
        "          enum:\n            - GET\n            - POST\n            - PUT\n            - DELETE\n",
      ),
    ).toEqual(["add /components/schemas/LinkRequest/properties/method/enum/3"]);
  },
  slow,
);

test.skipIf(!installed)(
  "rewording a description passes",
  () => {
    expect(
      failuresAfter(
        "description: The conversation.",
        "description: The conversation it is about.",
      ),
    ).toEqual([]);
  },
  slow,
);

test.skipIf(!installed)(
  "an accepted change passes, and only that change",
  () => {
    const accepted =
      "- 2026-11-14 `edit /components/schemas/ScreenHello/properties/confirmFrames/type` for the test.";
    expect(
      failuresAfter(
        "        confirmFrames:\n          type: boolean",
        "        confirmFrames:\n          type: string",
        accepted,
      ),
    ).toEqual([]);
    expect(
      failuresAfter(
        "address: /api/v2/organizations/{organizationId}/conversation-events",
        "address: /api/v2/organizations/{organizationId}/conversation-happenings",
        accepted,
      ),
    ).toEqual(["edit /channels/conversationEvents/address"]);
  },
  slow,
);
