import { ranResult } from "./settings-tool-cards-bots.calls";

/**
 * The GitHub code tools' calls (`get_code_from_github`, `save_code_to_github`) that
 * settings-tool-cards-github.fixture.tsx draws in a conversation, with what the server answers for
 * each: a save waiting on the person (an approval request whose target carries the save's plan, cut
 * as the approval preview cuts it), calls still running, calls that ran (the tool's structured output,
 * as the server writes it for the model), and calls that were refused or failed. The shapes are the
 * engine's (`SavePlan`, `SaveResult`, `CheckoutResult` in the backend's
 * server/src/github-code/ports.ts).
 *
 * Two saves a person really makes: a branch rebased onto main, which replaces two commits on GitHub,
 * with its pull request moved from the release branch to main; and a new branch with a pull request
 * opened for it. And a pull request brought onto the Bot's computer to work on.
 *
 * Shared by the page, the component test and the browser test, so the three say the same thing.
 */

export type Scene = "save" | "get";

export type Call = {
  id: string;
  scene: Scene;
  ask: string;
  tool: "save_code_to_github" | "get_code_from_github";
  args: Record<string, unknown>;
  change?: Record<string, unknown>;
  state: "waiting" | "running" | "done" | "refused" | "failed";
  asks?: string;
  result?: string;
};

const REPO = "northwind/freight-web";
const REPO_URL = `https://github.com/${REPO}`;

/** A rebase of dana/route-planner onto main: three commits rebuilt, two old ones replaced. */
const ROUTE_DIFF = `diff --git a/src/routes/planner.ts b/src/routes/planner.ts
index 3b18e51..a1c9f02 100644
--- a/src/routes/planner.ts
+++ b/src/routes/planner.ts
@@ -12,10 +12,23 @@ import { haversine } from "../geo";
 export function planRoute(stops: Stop[], depot: Point): Route {
-  const ordered = [...stops].sort((a, b) => a.eta - b.eta);
+  const ordered = nearestNeighbour(stops, depot);
   let distance = 0;
   let at = depot;
   for (const stop of ordered) {
     distance += haversine(at, stop.point);
     at = stop.point;
   }
-  return { stops: ordered, distance };
+  return { stops: ordered, distance, minutes: driveMinutes(distance) };
 }
+
+function nearestNeighbour(stops: Stop[], from: Point): Stop[] {
+  const left = [...stops];
+  const ordered: Stop[] = [];
+  let at = from;
+  while (left.length > 0) {
+    left.sort((a, b) => haversine(at, a.point) - haversine(at, b.point));
+    const next = left.shift() as Stop;
+    ordered.push(next);
+    at = next.point;
+  }
+  return ordered;
+}
diff --git a/src/routes/eta.ts b/src/routes/eta.ts
index 77c2d10..5e0b9aa 100644
--- a/src/routes/eta.ts
+++ b/src/routes/eta.ts
@@ -1,5 +1,8 @@
 const AVERAGE_KMH = 48;
+const LOADING_MINUTES = 6;

 export function driveMinutes(km: number): number {
-  return Math.round((km / AVERAGE_KMH) * 60);
+  return Math.ceil((km / AVERAGE_KMH) * 60);
 }
+
+export const stopMinutes = (stops: number) => stops * LOADING_MINUTES;
diff --git a/tests/planner.test.ts b/tests/planner.test.ts
new file mode 100644
index 0000000..c4d8e21
--- /dev/null
+++ b/tests/planner.test.ts
@@ -0,0 +1,19 @@
+import { expect, test } from "bun:test";
+import { planRoute } from "../src/routes/planner";
+
+const depot = { lat: 51.5072, lng: -0.1276 };
+
+test("visits the nearest stop first", () => {
+  const route = planRoute(
+    [
+      { id: "far", point: { lat: 52.4862, lng: -1.8904 }, eta: 1 },
+      { id: "near", point: { lat: 51.752, lng: -1.2577 }, eta: 2 },
+    ],
+    depot,
+  );
+  expect(route.stops.map((stop) => stop.id)).toEqual(["near", "far"]);
+});
+
+test("rounds drive time up", () => {
+  expect(planRoute([], depot).minutes).toBe(0);
+});
diff --git a/docs/routes.md b/docs/routes.md
index 0a9d2f3..f31b7c6 100644
--- a/docs/routes.md
+++ b/docs/routes.md
@@ -4,2 +4,4 @@
 Routes are planned from the depot.
-Stops are visited in order of their ETA.
+Stops are visited nearest first, from the depot.
+Drive time is rounded up to the minute, and each stop adds six minutes
+for loading.`;

const ROUTE_FILES = [
  {
    path: "src/routes/planner.ts",
    status: "modified",
    additions: 15,
    deletions: 2,
  },
  { path: "src/routes/eta.ts", status: "modified", additions: 4, deletions: 1 },
  {
    path: "tests/planner.test.ts",
    status: "added",
    additions: 19,
    deletions: 0,
  },
  { path: "docs/routes.md", status: "modified", additions: 3, deletions: 1 },
  {
    path: "public/maps/depot-london.png",
    status: "added",
    additions: 0,
    deletions: 0,
    binary: true,
  },
  {
    path: "src/routes/legacy-order.ts",
    status: "deleted",
    additions: 0,
    deletions: 41,
  },
  {
    path: "src/geo/index.ts",
    status: "renamed",
    previousPath: "src/geo.ts",
    additions: 0,
    deletions: 0,
  },
  {
    path: "src/routes/types.ts",
    status: "modified",
    additions: 2,
    deletions: 0,
  },
];

const ROUTE_COMMITS = [
  "Plan routes nearest stop first",
  "Round drive time up and add loading time",
  "Test the route planner and say how routes are ordered",
];

const ROUTE_LOCAL = ["9e4c1a7f3b", "2d7b0e5a19", "f03a6c8d42"];
const ROUTE_SAVED = [
  "c81f2e94a07b5d3c6e1f8a2b9d0c4e7f6a5b3c21",
  "4a2d9c7e1b0f8a6d3c5e2b9f7a1d0c8e6b4f2a13",
  "e7b3a1f9c2d8e0b6a4f1c7d3e9b2a0f8c6d4e517",
];

/** What the approval preview keeps of a string: the first 2,000 characters, ended "…". */
const previewed = (value: string) =>
  value.length > 2000 ? `${value.slice(0, 2000)}…` : value;

const REBASE_PLAN = {
  repository: REPO,
  repositoryUrl: REPO_URL,
  folder: "freight-web",
  branch: "dana/route-planner",
  branchUrl: `${REPO_URL}/tree/dana/route-planner`,
  remoteHead: "b6e0d4c2a8f1e3b5d7c9a0f2e4b6d8c0a1f3e5b7",
  base: "0d2f4b6a8c1e3a5c7e9b1d3f5a7c9e1b3d5f7a90",
  localHead: "f03a6c8d42",
  commits: ROUTE_COMMITS.map((title, index) => ({
    local: ROUTE_LOCAL[index],
    title,
  })),
  replaces: {
    commits: 2,
    titles: ["WIP route planner", "Fix planner after release branch merge"],
  },
  files: ROUTE_FILES,
  diff: previewed(ROUTE_DIFF),
  diffTruncated: false,
  pullRequest: {
    action: "change_base",
    number: 214,
    title: "Plan routes nearest stop first",
    base: "main",
    previousBase: "release/1.4",
    url: `${REPO_URL}/pull/214`,
  },
};

const REBASE_CHANGE = {
  summary:
    "Save 3 commits to dana/route-planner on northwind/freight-web, replacing 2 commits on it, and change pull request #214's target from release/1.4 to main.",
  changes: [
    { label: "Branch", before: null, after: "dana/route-planner" },
    { label: "Commits", before: null, after: "3 commits" },
    {
      label: "Replaces",
      before: "2 commits on GitHub",
      after: "The Bot's 3 commits",
    },
    {
      label: "Pull request #214 target",
      before: "release/1.4",
      after: "main",
    },
  ],
  before: { remoteHead: REBASE_PLAN.remoteHead },
  after: REBASE_PLAN,
};

const REBASE_SAVED = {
  repository: REPO,
  repositoryUrl: REPO_URL,
  branch: "dana/route-planner",
  branchUrl: `${REPO_URL}/tree/dana/route-planner`,
  created: false,
  replaced: { commits: 2, previousCommit: REBASE_PLAN.remoteHead },
  commits: ROUTE_COMMITS.map((title, index) => ({
    sha: ROUTE_SAVED[index],
    title,
    url: `${REPO_URL}/commit/${ROUTE_SAVED[index]}`,
  })),
  files: ROUTE_FILES,
  diff: ROUTE_DIFF,
  diffTruncated: false,
  pullRequest: {
    number: 214,
    url: `${REPO_URL}/pull/214`,
    title: "Plan routes nearest stop first",
    base: "main",
    action: "retargeted",
    previousBase: "release/1.4",
  },
};

/** A new branch for one fix, with a pull request opened for it. */
const ETA_DIFF = `diff --git a/src/routes/eta.ts b/src/routes/eta.ts
index 5e0b9aa..61d0c3e 100644
--- a/src/routes/eta.ts
+++ b/src/routes/eta.ts
@@ -3,4 +3,5 @@ const LOADING_MINUTES = 6;

 export function driveMinutes(km: number): number {
-  return Math.ceil((km / AVERAGE_KMH) * 60);
+  if (km <= 0) return 0;
+  return Math.ceil((km / AVERAGE_KMH) * 60);
 }`;

const ETA_FILES = [
  { path: "src/routes/eta.ts", status: "modified", additions: 2, deletions: 1 },
];

const ETA_PLAN = {
  repository: REPO,
  repositoryUrl: REPO_URL,
  folder: "freight-web",
  branch: "dana/fix-eta-rounding",
  branchUrl: `${REPO_URL}/tree/dana/fix-eta-rounding`,
  remoteHead: null,
  base: "0d2f4b6a8c1e3a5c7e9b1d3f5a7c9e1b3d5f7a90",
  localHead: "71c3e9a0d4",
  commits: [
    { local: "71c3e9a0d4", title: "Don't count drive time for an empty route" },
  ],
  files: ETA_FILES,
  diff: ETA_DIFF,
  diffTruncated: false,
  pullRequest: {
    action: "open",
    title: "Don't count drive time for an empty route",
    base: "main",
  },
};

const ETA_CHANGE = {
  summary:
    "Save 1 commit to a new branch, dana/fix-eta-rounding, on northwind/freight-web, and open a pull request into main.",
  changes: [
    { label: "Branch", before: null, after: "dana/fix-eta-rounding (new)" },
    { label: "Commits", before: null, after: "1 commit" },
    {
      label: "Pull request",
      before: null,
      after: "Don't count drive time for an empty route, into main",
    },
  ],
  before: { remoteHead: null },
  after: ETA_PLAN,
};

const ETA_SHA = "5f1b7d3e9a2c4f6b8d0e1a3c5e7f9b1d2a4c6e80";

const ETA_SAVED = {
  repository: REPO,
  repositoryUrl: REPO_URL,
  branch: "dana/fix-eta-rounding",
  branchUrl: `${REPO_URL}/tree/dana/fix-eta-rounding`,
  created: true,
  commits: [
    {
      sha: ETA_SHA,
      title: "Don't count drive time for an empty route",
      url: `${REPO_URL}/commit/${ETA_SHA}`,
    },
  ],
  files: ETA_FILES,
  diff: ETA_DIFF,
  diffTruncated: false,
  pullRequest: {
    number: 231,
    url: `${REPO_URL}/pull/231`,
    title: "Don't count drive time for an empty route",
    base: "main",
    action: "opened",
  },
};

/** Pull request #214 brought onto the Bot's computer to rebase. */
const PR_CHECKOUT = {
  repository: REPO,
  url: REPO_URL,
  folder: "freight-web",
  checkedOut: "dana/route-planner",
  branches: [
    {
      name: "dana/route-planner",
      commit: REBASE_PLAN.remoteHead,
      url: `${REPO_URL}/tree/dana/route-planner`,
    },
    {
      name: "release/1.4",
      commit: "a3c5e7f9b1d2a4c6e8f0b2d4a6c8e0f2b4d6a8c1",
      url: `${REPO_URL}/tree/release/1.4`,
    },
    {
      name: "main",
      commit: REBASE_PLAN.base,
      url: `${REPO_URL}/tree/main`,
    },
  ],
  pullRequest: {
    number: 214,
    url: `${REPO_URL}/pull/214`,
    title: "Plan routes nearest stop first",
    base: "release/1.4",
    head: "dana/route-planner",
    commits: 2,
  },
  verified: true,
};

/** A repository so large that GitHub's file list was cut, so not every file could be checked. */
const BIG_CHECKOUT = {
  repository: "northwind/monorepo",
  url: "https://github.com/northwind/monorepo",
  folder: "monorepo",
  checkedOut: "main",
  branches: [
    {
      name: "main",
      commit: "e1d3f5a7c9b0d2f4a6c8e0b1d3f5a7c9e0b2d4f6",
      url: "https://github.com/northwind/monorepo/tree/main",
    },
  ],
  verified: false,
};

const ran = (json: unknown) => ranResult(json);

export const SAVE_ASKS = "Saving to GitHub asks you every time.";
export const REPLACE_ASKS =
  "This replaces the branch's history on GitHub: 2 commits on it now won't be on the branch any more.";

export const CALLS: Call[] = [
  {
    id: "call-save-rebase-waiting",
    scene: "save",
    ask: "Rebase PR 214 onto main and point it at main.",
    tool: "save_code_to_github",
    args: {
      folder: "freight-web",
      replaceHistory: true,
      pullRequest: { number: 214, changeBaseTo: "main" },
    },
    change: REBASE_CHANGE,
    asks: REPLACE_ASKS,
    state: "waiting",
  },
  {
    id: "call-save-new-waiting",
    scene: "save",
    ask: "Put the empty-route fix on a new branch and open a PR.",
    tool: "save_code_to_github",
    args: {
      folder: "freight-web",
      branch: "dana/fix-eta-rounding",
      pullRequest: {
        open: {
          title: "Don't count drive time for an empty route",
          base: "main",
        },
      },
    },
    change: ETA_CHANGE,
    asks: SAVE_ASKS,
    state: "waiting",
  },
  {
    id: "call-save-running",
    scene: "save",
    ask: "Allowed.",
    tool: "save_code_to_github",
    args: { folder: "freight-web", branch: "dana/route-planner" },
    state: "running",
  },
  {
    id: "call-save-rebase-done",
    scene: "save",
    ask: "Allowed.",
    tool: "save_code_to_github",
    args: {
      folder: "freight-web",
      replaceHistory: true,
      pullRequest: { number: 214, changeBaseTo: "main" },
    },
    state: "done",
    result: ran({ ...REBASE_SAVED, ...REBASE_CHANGE }),
  },
  {
    id: "call-save-new-done",
    scene: "save",
    ask: "Allowed.",
    tool: "save_code_to_github",
    args: { folder: "freight-web", branch: "dana/fix-eta-rounding" },
    state: "done",
    result: ran({ ...ETA_SAVED, ...ETA_CHANGE }),
  },
  {
    id: "call-save-refused",
    scene: "save",
    ask: "Save it again.",
    tool: "save_code_to_github",
    args: { folder: "freight-web", branch: "dana/route-planner" },
    state: "refused",
    result:
      "Refused. dana/route-planner moved on GitHub after you approved, so nothing was saved. Get the branch again and save on top of it.",
  },
  {
    id: "call-get-pr-running",
    scene: "get",
    ask: "Get PR 214 from freight-web.",
    tool: "get_code_from_github",
    args: { repository: REPO, pullRequest: 214 },
    state: "running",
  },
  {
    id: "call-get-pr-done",
    scene: "get",
    ask: "Get PR 214 from freight-web.",
    tool: "get_code_from_github",
    args: {
      repository: REPO,
      pullRequest: 214,
      branches: ["main"],
    },
    state: "done",
    result: ran(PR_CHECKOUT),
  },
  {
    id: "call-get-big-done",
    scene: "get",
    ask: "Get the monorepo.",
    tool: "get_code_from_github",
    args: { repository: "northwind/monorepo" },
    state: "done",
    result: ran(BIG_CHECKOUT),
  },
  {
    id: "call-get-failed",
    scene: "get",
    ask: "Get northwind/billing.",
    tool: "get_code_from_github",
    args: { repository: "northwind/billing" },
    state: "failed",
    result: "Error: The vendor reported an error: Not Found",
  },
];

/** The approval requests the waiting calls opened, as the approvals API lists them. */
export function waitingRequests(): unknown[] {
  return CALLS.filter((call) => call.state === "waiting").map((call) => ({
    id: `approval-${call.id}`,
    status: "pending",
    createdAt: "2026-12-09T10:00:00.000Z",
    action: {
      botId: "bot_analyst",
      toolRef: `openbot-settings/${call.tool}`,
      effect: "write",
      scope: "openbot-settings",
      threadId: `thread-${call.scene}`,
      toolCallId: call.id,
      args: call.args,
      target: { change: call.change },
      policy: {
        behaviour: "ask",
        source: "safety",
        reason: call.asks,
        closed: true,
      },
    },
  }));
}
