import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, type QueryKey } from "@tanstack/react-query";
import { dismissPersonQuestionMutationOptions } from "@/lib/approvals";
import { moveHereMutationOptions } from "@/lib/moves/mutations";
import { invalidateAppConnection } from "@/lib/plugins/mutations";
import { settleReactWork } from "./settle-react-work";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * A SMALL WRITE READS AGAIN WHAT IT MOVED, NOT EVERYTHING ON SCREEN. Putting a question down,
 * connecting an app, turning one on or giving it to a Bot each ended in `invalidateQueries()` with no
 * filter, which marks every read in the cache as stale and reads every one on screen again at once:
 * the Bots, the conversations, the inbox, the routines, the computer, for one press.
 *
 * Each is run against a cache holding every root key the app reads under (the shape of a long
 * session that has visited every screen), and only what the write moved may be read again.
 */

/** A read under every root key the app's key factories use, as a session that saw every screen. */
const EVERY_ROOT: QueryKey[] = [
  ["agents", "list", { hidden: false }],
  ["agents", "detail", "researcher"],
  ["channels", "list"],
  ["channels", "detail", "conversation-1"],
  ["approvals"],
  ["approvals", "shared-use"],
  ["approvals", "conversation", "thread-1"],
  ["approval-thread", "thread-1"],
  ["approval-rules", "list"],
  ["tasks", "list"],
  ["bot-lifecycle", "attention"],
  ["bot-lifecycle", "researcher"],
  ["routines", "list"],
  ["routines", "runs", "routine-1"],
  ["memory", "researcher"],
  ["computers", "control", "researcher"],
  ["browser", "state"],
  ["bot-browser", "researcher"],
  ["artifacts", "list"],
  ["artifact-comments", "artifact-1"],
  ["plugins", "connections"],
  ["plugins", "for-agent", "researcher"],
  ["plugins", "app-access", "researcher"],
  ["plugins", "apps"],
  ["plugins", "skills"],
  ["app-grants", "researcher"],
  ["team-grants", "slack"],
  ["enterprise", "overview"],
  ["credentials", "list"],
  ["settings", "preferences", "alice"],
  ["models", "catalogue"],
  ["deployment", "capabilities"],
  ["organizations", "list"],
  ["account-deletion"],
  ["people", "list"],
  ["teams", "list"],
  ["proactive", "settings"],
  ["proactive", "suggestions"],
  ["moves", "list"],
  ["desktop", "status", { memory: true }],
  ["subagents", "steps", "call-1"],
  ["learning", "overview", "researcher"],
  ["identity"],
  ["audit-events", "list"],
];

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010" }));
afterEach(async () => {
  await settleReactWork();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** A client holding a read under every root, none of them stale. */
function seeded(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  for (const queryKey of EVERY_ROOT) client.setQueryData(queryKey, { read: 1 });
  return client;
}

/** The roots of the reads the write marked to be read again. */
function readAgain(client: QueryClient): string[] {
  return client
    .getQueryCache()
    .findAll()
    .filter((query) => query.state.isInvalidated)
    .map((query) => JSON.stringify(query.queryKey))
    .sort();
}

const keys = (...wanted: QueryKey[]) =>
  wanted.map((key) => JSON.stringify(key)).sort();

test("putting a question down reads again the inbox, the badge and the tasks, and nothing else", async () => {
  const client = seeded();
  const options = dismissPersonQuestionMutationOptions(client);
  await (options.onSuccess as (...args: unknown[]) => Promise<unknown>)(
    undefined,
    { id: "question-1" },
    undefined,
    undefined,
  );
  expect(readAgain(client)).toEqual(
    keys(
      ["approvals"],
      ["approvals", "shared-use"],
      ["approvals", "conversation", "thread-1"],
      ["bot-lifecycle", "attention"],
      ["tasks", "list"],
    ),
  );
});

test("an app connected, turned on or given reads again the app's reads and what Bots hold, and nothing else", async () => {
  const client = seeded();
  await invalidateAppConnection(client);
  expect(readAgain(client)).toEqual(
    keys(
      ["plugins", "connections"],
      ["plugins", "for-agent", "researcher"],
      ["plugins", "app-access", "researcher"],
      ["plugins", "apps"],
      ["plugins", "skills"],
      ["app-grants", "researcher"],
      ["team-grants", "slack"],
      ["enterprise", "overview"],
      ["approvals", "shared-use"],
    ),
  );
});

test("a move reads again everything of the organization's, and not what is the same in every organization", async () => {
  const client = seeded();
  const options = moveHereMutationOptions(client);
  await (options.onSettled as (...args: unknown[]) => Promise<unknown>)(
    undefined,
    null,
    { fromOrganizationId: "org-before" },
    undefined,
    undefined,
  );
  const again = readAgain(client);
  expect(again).not.toContain(JSON.stringify(["organizations", "list"]));
  expect(again).not.toContain(JSON.stringify(["deployment", "capabilities"]));
  expect(again).not.toContain(JSON.stringify(["account-deletion"]));
  expect(again).toHaveLength(EVERY_ROOT.length - 3);
});

/** Every source file of the app, as its path and its text. */
function sources(dir: string): { path: string; text: string }[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name === "generated" ? [] : sources(path);
    return /\.(ts|tsx)$/.test(name)
      ? [{ path, text: readFileSync(path, "utf8") }]
      : [];
  });
}

/*
 * And none comes back. Signing in again is the one write that changes what every read may answer
 * (`lib/auth/renewal-replay.ts`), so it is the one that reads everything again.
 */
test("nothing in the app reads everything again but signing in again", () => {
  const root = join(import.meta.dir, "..", "src");
  const blanket = sources(root)
    .filter(({ text }) => /invalidateQueries\(\s*\)/.test(text))
    .map(({ path }) => relative(root, path));
  expect(blanket).toEqual(["lib/auth/renewal-replay.ts"]);
});
