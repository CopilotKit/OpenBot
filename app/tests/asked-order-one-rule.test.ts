import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { askedOrder, rankedOrder } from "@openbot/shared/asked-order";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { inboxLists } from "@/lib/inbox/model";

// It reads every file under the surfaces' folders: slower than bun's default on a loaded machine.
setDefaultTimeout(15_000);

/**
 * EVERY SURFACE LISTS WHAT A PERSON'S BOTS ASK THEM BY ONE RULE (shared/asked-order.ts).
 *
 * A Bot that asked two things in one step had them shown reversed on some surfaces and not others: the web dock
 * opened on question 2 reading "1 / 2" in one browser, and Needs you listed the pair reversed (staging, 2 Jan 2027).
 * Each surface that ordered requests itself could order them its own way. So every sort in the code that lists
 * requests (the dock and its pager, Needs you, the Inbox, the phone's dock and Inbox) either goes through
 * `askedOrder` or `rankedOrder`, or is listed here with what it sorts that isn't a person's requests.
 */

const ROOT = join(import.meta.dir, "..", "..");

/** Where requests are listed: every file under these, on the web and the phone. */
const SURFACES = [
  "shared/dock-order.ts",
  "app/src/components/channels/requests",
  "app/src/lib/requests",
  "app/src/lib/inbox",
  "app/src/lib/tasks-list",
  "app/src/components/needs-you",
  "app/src/components/inbox",
  "mobile/src/dock",
  "mobile/src/inbox",
  "mobile/src/task-list.ts",
];

/** A sort that orders something other than the requests waiting on a person, by file, with what it sorts. */
const NOT_REQUESTS: Readonly<Record<string, readonly string[]>> = {
  "app/src/components/channels/requests/request-dock.tsx": [
    "closed requests' receipts, by when each was closed",
  ],
  "app/src/components/needs-you/board.tsx": [
    "the Bots a blocked group names, by name",
  ],
  "app/src/components/inbox/inbox-rows.tsx": ["row numbers drawn"],
  "mobile/src/inbox/inbox-source.ts": [
    "the history of finished work, newest first",
    "the history of finished work, newest first",
  ],
};

const SORT = /\.(sort|toSorted)\(/g;

async function filesUnder(path: string): Promise<string[]> {
  if (/\.(ts|tsx)$/.test(path)) return [path];
  const found: string[] = [];
  for await (const one of new Bun.Glob("**/*.{ts,tsx}").scan(join(ROOT, path)))
    if (!/\.test\.tsx?$/.test(one)) found.push(`${path}/${one}`);
  return found;
}

test("every surface that lists a person's requests orders them by the one rule", async () => {
  const strays: string[] = [];
  for (const surface of SURFACES) {
    for (const file of await filesUnder(surface)) {
      const code = (await Bun.file(join(ROOT, file)).text())
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      let others = 0;
      for (const match of code.matchAll(SORT)) {
        // The sort's own call: what it is handed, up to its closing bracket's line.
        const call = code.slice(match.index, match.index + 400);
        const argument =
          call.slice(call.indexOf("(") + 1).split("\n)")[0] ?? "";
        if (
          /askedOrder|rankedOrder/.test(argument) ||
          // The phone's Tasks list sorts by `order`, whose last word is `askedOrder` (checked below).
          (file === "mobile/src/task-list.ts" &&
            /^order\)/.test(argument) &&
            /askedOrder\(/.test(code))
        )
          continue;
        others += 1;
      }
      if (others > (NOT_REQUESTS[file]?.length ?? 0))
        strays.push(`${file}: ${others} sort(s) not by the shared rule`);
    }
  }
  expect(strays).toEqual([]);
});

test("a step's two questions, raised at one moment with ids reversed, list in the order the Bot asked them", () => {
  const at = Date.parse("2027-01-02T10:00:00.000Z");
  // The server lists q1 then q2; their ids sort the other way, as a random id does half the time.
  const listed = [
    { id: "rq_00zz-first", at, place: 0 },
    { id: "rq_00aa-second", at, place: 1 },
  ];
  expect(
    [...listed]
      .reverse()
      .sort(askedOrder)
      .map((one) => one.id),
  ).toEqual(["rq_00zz-first", "rq_00aa-second"]);
  // Something asked later still comes first.
  const later = { id: "rq_00mm-later", at: at + 60_000, place: 2 };
  expect([...listed, later].sort(askedOrder)[0]?.id).toBe("rq_00mm-later");
  // A ranked list keeps the server's rank, never its ids.
  const ranked = [
    { id: "question:ffff", rank: 1, index: 0 },
    { id: "question:0000", rank: 2, index: 1 },
  ];
  expect(
    [...ranked]
      .reverse()
      .sort(rankedOrder)
      .map((one) => one.id),
  ).toEqual(["question:ffff", "question:0000"]);
});

test("Needs you and the Inbox list a step's two questions in the server's order, question 1 first, whatever their ids", () => {
  const at = "2027-01-02T10:00:00.000Z";
  const question = (id: string, rank: number): TaskListEntry => ({
    id,
    kind: "question",
    sourceId: id.slice("question:".length),
    state: "needs_you",
    speed: "today",
    rank,
    title: id,
    detail: null,
    ask: "question",
    bots: [],
    taskId: null,
    conversationId: "conv_step",
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: at,
    updatedAt: at,
    doneAt: null,
    pausedRun: null,
    feedback: null,
  });
  // As the server lists them: question 1 ranked first, its hashed id sorting after question 2's.
  const listed = [question("question:ffff", 1), question("question:0000", 2)];
  expect(inboxLists(listed).today.map((one) => one.id)).toEqual([
    "question:ffff",
    "question:0000",
  ]);
});
