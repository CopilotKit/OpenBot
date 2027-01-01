import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

setDefaultTimeout(15_000);

/**
 * EVERY READ ON A TIMER IS PINNED HERE, SO A NEW ONE IS A DECISION, NOT AN ACCIDENT.
 *
 * A list a screen shows that has to stay fresh is read again on the server's word (`dataChanged` on
 * the conversation events socket, lib/live/hinted.ts), not polled: an idle conversation tab once
 * made about 120 requests a minute, all day in OpenBot Desktop. The server's own end-to-end run holds
 * an idle conversation tab to a budget, but it runs on this app only once the server moves to it, so
 * a poll added here was found later and blamed on whatever had landed since. This finds it on the
 * pull request that adds it.
 *
 * Counted: each `refetchInterval:` under app/src that is not `false`, outside the hint mechanism
 * itself. A file with more than it is pinned to fails; read again on a hint instead (spread
 * `hinted(kind)` into the query's options, and have the server send the kind if it sends none that
 * fits). If it must poll, because something is moving (a run's steps, a sign-in being waited on, a
 * computer starting) and stops once it is not, pin it here, with the count. A file with fewer than
 * pinned fails too, so the pins stay what the app does.
 */

const SRC = join(import.meta.dir, "..", "src");

/** Not polls: the hint mechanism, and the client's wrapper that lengthens any poll while refused. */
const MECHANISM = new Set(["lib/live/hinted.ts", "query-client.ts"]);

/**
 * The files that read on a timer, and how many such reads each has. Nearly all poll only while
 * something moves and stop (`false`) once it doesn't, or fall back to a slow poll only where the
 * server sends no hint of their kind.
 */
const POLLS: Record<string, number> = {
  "components/artifacts/viewer/artifact-viewer.tsx": 1,
  "components/bot-profile/computer-state.tsx": 1,
  // Bot settings' Computer page: how the computer stands, read again only while it starts, as the Computer page does.
  "components/bot-settings/computer-settings.tsx": 1,
  "components/browser/learning-next.tsx": 1,
  "components/channels/connect-app-card.tsx": 1,
  "components/computer/computer-view.tsx": 1,
  // The Terminal tab's read of where the Bot's computer is: every couple of seconds only while it starts, so the
  // terminal opens once it is up. Off, up or unable to start, it is read again on the `computers` hint instead.
  "components/computer/computer-terminal.tsx": 1,
  // Onboarding's apps: an app's connections while its sign-in is open in another tab, stopped when
  // the tab is done with (connect-in-new-tab.ts). The sign-in happens at the provider, which sends no hint.
  "components/onboarding/apps-step.tsx": 1,
  "components/passwords/sign-in-form.tsx": 1,
  "components/plan/free-runs-heads-up-dialog.tsx": 1,
  "components/settings/this-computer-sections.tsx": 1,
  "lib/agent-sync/queries.ts": 1,
  "lib/app-access/queries.ts": 1,
  "lib/artifacts/queries.ts": 1,
  // The browser's state, and its console and network log while Developer tools are open: what a page does changes
  // on the computer every second, the server sends no hint for it, and the reads stop when the panel closes.
  "lib/bot-browser/queries.ts": 3,
  "lib/browser/queries.ts": 1,
  // Bot admin's routine test: only while the test runs or waits on the person in its conversation,
  // stopped once it ends. A run's steps are what it follows, and no hint names a test run.
  "lib/bot-routines/queries.ts": 1,
  // A conversation on screen asks when it was last spoken in, every two minutes or so while it is
  // seen, never hidden: one row, for news a socket that went quiet without closing never brought
  // (Friday's morning brief on Monday, dogfooding 14 Dec 2026). The socket is the hint, and this is
  // for when it is silent, so no hint can stand in for it.
  "lib/channels/catch-up.ts": 1,
  "lib/computers/host-access.ts": 1,
  "lib/computers/queries.ts": 1,
  "lib/copilot/sign-in-tool.tsx": 1,
  // Which build the OpenBot serves, for the new-version bar: every five minutes while the page is
  // shown, never hidden. A release replaces the server, so no hint of the old one's can say it.
  "lib/deployment/queries.ts": 1,
  // The third: the licence banner's read of OpenBot Desktop's own memory, every ten minutes, so a
  // renewal the setup window made shows. It reaches no server and the server has no hint for it.
  // The fourth: the earlier OpenBot kept on this computer, each second only while the desktop app is
  // stopping it, and never once it has. It asks the desktop app, not a server, so no hint can say it.
  "lib/desktop/queries.ts": 4,
  // A group's transcript, and a shared conversation's waits (the questions and approvals its Bots
  // wait on): each only while a reply streams, every 1.5 seconds, and never once it ends. A turn
  // moving is what they follow, and no hint names a turn.
  "lib/groups.ts": 2,
  "lib/import-sync/queries.ts": 2,
  "lib/imports/queries.ts": 2,
  "lib/learning/queries.ts": 1,
  // The license, for an admin where there is one to read: once an hour, as often as the server asks
  // CopilotKit for a renewed one, so the bar at the top drops the old end while the app stays open.
  // The billing state of a license that has one, which changes on a clock and at a payment: once an
  // hour, every five minutes behind on a payment, and once a minute while locked, when nothing else runs,
  // or while an admin is asked to connect a paid one.
  "lib/licence/billing.ts": 1,
  "lib/licence/queries.ts": 1,
  "lib/management/queries.ts": 1,
  // The sign-in's own tab, back from the provider: its connection until it is listed or has failed.
  "lib/plugins/confirm-returned.ts": 1,
  "lib/plugins/connect-return.ts": 1,
  "lib/recorder/queries.ts": 3,
  // An unanswered task choice follows request and approval hints. The fallback runs only when
  // the server cannot send those hints, and ends as soon as the question is closed.
  "lib/requests/which-job.ts": 1,
  "lib/subagents/queries.ts": 1,
  // Support access, both only while something runs on a clock no server event marks: an admin's page
  // while access is on (its grant runs out, a session can start under it), never while it is off; and
  // the support session's own tab, asked only in a tab the server's entry sent there, until it ends.
  "lib/support-access/queries.ts": 2,
  "lib/tasks-list/queries.ts": 1,
  "lib/tasks/queries.ts": 3,
  // The second: the Windows VMs OpenBot couldn't delete, every five minutes while Admin, Computers
  // shows at least one and says OpenBot keeps checking them; stopped (`false`) while it shows none,
  // and where nothing tries them again or that isn't known. Five minutes is the server's sweep
  // cadence, and the server sends no hint when the sweep takes one off.
  "lib/windows-computer/machines.ts": 2,
  "lib/windows-computer/queries.ts": 1,
  "routes/_authed/admin/learning.tsx": 1,
};

function timerReads(): Record<string, number> {
  const found: Record<string, number> = {};
  const glob = new Bun.Glob("**/*.{ts,tsx}");
  for (const file of glob.scanSync({ cwd: SRC })) {
    const path = relative(SRC, join(SRC, file)).split("\\").join("/");
    if (path.startsWith("lib/api/generated/") || path.endsWith(".gen.ts"))
      continue;
    if (MECHANISM.has(path)) continue;
    const source = readFileSync(join(SRC, file), "utf8");
    const reads = [...source.matchAll(/\brefetchInterval\s*:\s*([^\n]*)/g)]
      .map((match) => (match[1] ?? "").trim())
      // Never, and the hint-fed fallback (none while the server sends the kind), are not polls.
      .filter((value) => !/^(false\b|hintedInterval\()/.test(value));
    if (reads.length > 0) found[path] = reads.length;
  }
  return found;
}

test("every read on a timer under app/src is pinned; a list that must stay fresh reads again on the server's hint", () => {
  const found = timerReads();
  const added = Object.keys(found).filter(
    (path) => (found[path] ?? 0) > (POLLS[path] ?? 0),
  );
  expect(
    added,
    `A new read on a timer in ${added.join(", ")}. Read it again on the server's dataChanged hint instead (lib/live/hinted.ts). If it must poll while something moves, pin it in app/tests/polling-pinned.test.ts. Found: ${JSON.stringify(found, null, 2)}`,
  ).toEqual([]);
  // Gone or fewer: the pins follow, so a later poll can't take a removed one's place unseen.
  expect(found).toEqual(POLLS);
});
