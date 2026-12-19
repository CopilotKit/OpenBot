import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  chartTagsToDate,
  type Hold,
  holdProblems,
  INTELLIGENCE_CHART,
  type Issue,
  isRed,
  judge,
  LABEL,
  npmReleases,
  planIssue,
  type Release,
  type Report,
  readState,
  type RenovateConfig,
  renovateManagerOf,
  renovateProposes,
  renovatePullFor,
  TITLE,
  upstreamKey,
  upstreamOf,
} from "./behind-upstream";
import { type Pin, shippedPins } from "./check-stable-pins";

setDefaultTimeout(15_000);

/**
 * The rule against what the registries really said (recorded in scripts/behind-upstream.fixtures by
 * asking them), and the pins OpenBot and the back end really carried: the bundle on Intelligence
 * 0.17.22 while 0.18.0 (10 December) and 0.18.1 (11 December) were out, nothing saying so; 0.17.24,
 * withdrawn the day it came out (its GitHub release still stands, its chart tag is deleted); the
 * Intelligence CLI OpenBot Desktop bundles, a preview build held by a dated exception.
 */

const ROOT = join(import.meta.dir, "..");
const fixture = <T>(name: string) =>
  JSON.parse(
    readFileSync(
      join(import.meta.dir, "behind-upstream.fixtures", name),
      "utf8",
    ),
  ) as T;

const chart = fixture<{ tags: string[]; created: Record<string, string> }>(
  "intelligence-chart.json",
);
const chartReleases = (pins: string[]): Release[] =>
  chartTagsToDate(chart.tags, pins).map((version) => ({
    version,
    published: chart.created[version] as string,
  }));
const runtime = npmReleases(fixture("npm-copilotkit-runtime.json"));
const cli = npmReleases(fixture("npm-copilotkit-cli.json"));

const bundle: Pin = {
  // The back end's bundle chart; any Chart.yaml's `intelligence` dependency is watched.
  file: "charts/bundle/Chart.yaml",
  name: "intelligence",
  version: "0.17.22",
};
const intelligence = upstreamKey({
  kind: "chart",
  reference: INTELLIGENCE_CHART,
});
const at = (iso: string) => new Date(iso);

test("each upstream pin is read from its registry; anything else is not watched", () => {
  expect(upstreamOf(bundle)).toEqual({
    kind: "chart",
    reference: INTELLIGENCE_CHART,
  });
  expect(
    upstreamOf({
      file: "server/package.json",
      name: "@copilotkit/runtime",
      version: "1.92.0",
    }),
  ).toEqual({ kind: "npm", name: "@copilotkit/runtime" });
  expect(
    upstreamOf({
      file: "server/package.json",
      name: "@ag-ui/mastra",
      version: "2.1.0",
    }),
  ).toEqual({ kind: "npm", name: "@ag-ui/mastra" });
  expect(
    upstreamOf({
      file: "desktop/intelligence-cli.json",
      name: "copilotkit (Intelligence CLI)",
      version: "5.0.1",
    }),
  ).toEqual({ kind: "npm", name: "copilotkit" });
  expect(
    upstreamOf({ file: "package.json", name: "ai", version: "6.0.0" }),
  ).toBeUndefined();
  // A chart named intelligence somewhere else is not the bundle's dependency.
  expect(upstreamOf({ ...bundle, file: "package.json" })).toBeUndefined();
});

test("0.17.22 with 0.18.0 out on 10 December: inside the window on the 11th, behind once 7 days pass", () => {
  const releases = chartReleases([bundle.version]);
  const day1 = judge(
    bundle,
    intelligence,
    releases,
    [],
    at("2026-12-11T18:00:00Z"),
  );
  expect(day1.status).toBe("inside-window");
  expect(day1.firstNewer?.version).toBe("0.18.0");
  expect(day1.latest?.version).toBe("0.18.1");
  expect(day1.redOn).toBe("2026-12-17");

  const week = judge(
    bundle,
    intelligence,
    releases,
    [],
    at("2026-12-18T00:00:00Z"),
  );
  expect(week.status).toBe("behind");
  expect(week.firstNewer?.version).toBe("0.18.0");
  expect(week.latest?.version).toBe("0.18.1");
});

test("0.17.24, withdrawn and its chart tag deleted, never counts, though its GitHub release stands", () => {
  expect(chart.tags).not.toContain("0.17.24");
  const releases = chartReleases([bundle.version]);
  expect(releases.map((release) => release.version)).not.toContain("0.17.24");
  // Release candidates are never stable releases either.
  expect(
    releases.every((release) => /^\d+\.\d+\.\d+$/.test(release.version)),
  ).toBe(true);
  // Only what can make the pin behind is dated: newer than it, and the newest.
  expect(
    releases.map((release) => release.version).sort(Bun.semver.order),
  ).toEqual(["0.18.0", "0.18.1"]);
});

test("a deprecated npm release never counts: the next one that stands does", () => {
  // copilotkit 3.0.4 was deprecated ("Broken hosted scaffold"); 4.0.0 followed on 18 June.
  expect(cli.map((release) => release.version)).not.toContain("3.0.4");
  const pin: Pin = {
    file: "desktop/intelligence-cli.json",
    name: "copilotkit (Intelligence CLI)",
    version: "3.0.3",
  };
  const verdict = judge(
    pin,
    "npm:copilotkit",
    cli,
    [],
    at("2026-06-23T00:00:00Z"),
  );
  // Counting 3.0.4 (15 June) would have made it behind on the 22nd.
  expect(verdict.status).toBe("inside-window");
  expect(verdict.firstNewer?.version).toBe("4.0.0");
});

test("the first newer release's age counts, not the latest's, so frequent releases can't hide a pin", () => {
  // @copilotkit/runtime 1.91.0 (1 December) and 1.92.0 (9 December): a pin on 1.90.2 is behind on
  // the 10th, though the latest is a day old.
  const pin: Pin = {
    file: "server/package.json",
    name: "@copilotkit/runtime",
    version: "1.90.2",
  };
  const verdict = judge(
    pin,
    "npm:@copilotkit/runtime",
    runtime,
    [],
    at("2026-12-10T12:00:00Z"),
  );
  expect(verdict.status).toBe("behind");
  expect(verdict.firstNewer?.version).toBe("1.91.0");
  expect(verdict.latest?.version).toBe("1.92.0");
});

test("CopilotKit current is green", () => {
  const pin: Pin = {
    file: "app/package.json",
    name: "@copilotkit/react-core",
    version: "1.92.0",
  };
  expect(
    judge(
      pin,
      "npm:@copilotkit/runtime",
      runtime,
      [],
      at("2026-12-20T00:00:00Z"),
    ).status,
  ).toBe("current");
});

test("a pin held by a dated exception is held with its day, not red; a hold that ran out is", () => {
  const preview: Pin = {
    file: "desktop/intelligence-cli.json",
    name: "copilotkit (Intelligence CLI)",
    version: "https://pkg.pr.new/CopilotKit/Intelligence/copilotkit@c18d337",
  };
  const exception: Hold = {
    name: preview.name,
    version: preview.version,
    why: "a preview build, moved in its own change",
    until: "2027-01-08",
    source: "prerelease-pins.json",
  };
  const now = at("2026-12-20T00:00:00Z");
  const held = judge(preview, "npm:copilotkit", cli, [exception], now);
  expect(held.status).toBe("held");
  expect(held.hold?.until).toBe("2027-01-08");

  // A stable pin held back on purpose, in held-pins.json.
  const hold: Hold = {
    name: "intelligence",
    version: "0.17.22",
    why: "0.18 needs the new required values",
    until: "2026-12-31",
    source: "held-pins.json",
  };
  const releases = chartReleases([bundle.version]);
  expect(judge(bundle, intelligence, releases, [hold], now).status).toBe(
    "held",
  );
  expect(holdProblems([hold], [bundle], now)).toEqual([]);

  // Ran out: judged again, and the hold itself is named.
  const later = at("2027-01-02T00:00:00Z");
  expect(judge(bundle, intelligence, releases, [hold], later).status).toBe(
    "behind",
  );
  expect(holdProblems([hold], [bundle], later)).toHaveLength(1);

  // Too far ahead, with no why, or for a pin nobody has any more.
  expect(
    holdProblems(
      [
        { ...hold, until: "2027-03-01", why: "" },
        { ...hold, version: "0.16.0" },
      ],
      [bundle],
      now,
    ),
  ).toHaveLength(3);
});

test("a range or a build is not judged here", () => {
  const pin: Pin = {
    file: "package.json",
    name: "@copilotkit/runtime",
    version: "^1.90.0",
  };
  expect(
    judge(
      pin,
      "npm:@copilotkit/runtime",
      runtime,
      [],
      at("2026-12-20T00:00:00Z"),
    ).status,
  ).toBe("not-judged");
});

test("Renovate's open pull request is found by the package it moves", () => {
  const pulls = [
    {
      number: 1044,
      title: "Update CopilotKit runtime and AI SDK",
      body: "| [@copilotkit/runtime](https://redirect.github.com/CopilotKit/CopilotKit) | `1.88.0` → `1.91.0` |",
      html_url: "https://example.test/pull/1044",
      user: { login: "renovate[bot]" },
    },
    {
      number: 7,
      title: "Move intelligence by hand",
      body: "",
      html_url: "https://example.test/pull/7",
      user: { login: "someone" },
    },
  ];
  expect(renovatePullFor(pulls, "@copilotkit/runtime")?.number).toBe(1044);
  expect(renovatePullFor(pulls, "intelligence")).toBeUndefined();
});

const run = { id: 101, url: "https://example.test/runs/101" };
function report(now: string): Report {
  const releases = chartReleases([bundle.version]);
  return {
    verdicts: [judge(bundle, intelligence, releases, [], at(now))],
    problems: [],
    pulls: {},
    now,
    windowDays: 7,
  };
}

test("the one issue: opened when behind, left alone inside the window, closed when current", () => {
  const behind = report("2026-12-18T04:00:00Z");
  expect(isRed(behind)).toBe(true);
  const opened = planIssue(undefined, behind, run);
  expect(opened.kind).toBe("open");
  if (opened.kind !== "open") throw new Error("not opened");
  expect(opened.title).toBe(TITLE);
  expect(readState(opened.body)?.red).toEqual(["intelligence@0.17.22"]);

  const issue: Issue = {
    number: 5,
    title: TITLE,
    state: "open",
    body: opened.body,
  };
  // The same run twice changes nothing.
  expect(planIssue({ ...issue }, behind, run).kind).toBe("none");
  // The next day, still behind and nothing changed: the body is brought up to date, no comment.
  const next = planIssue(issue, report("2026-12-19T04:00:00Z"), {
    ...run,
    id: 102,
  });
  expect(next).toMatchObject({ kind: "update", number: 5 });
  if (next.kind === "update") expect(next.comment).toBeUndefined();

  // Inside the window is not red: no issue is opened for it.
  const waiting = report("2026-12-12T04:00:00Z");
  expect(isRed(waiting)).toBe(false);
  expect(planIssue(undefined, waiting, run).kind).toBe("none");

  // Moved: the open issue closes.
  const current: Report = {
    ...behind,
    verdicts: [
      judge(
        { ...bundle, version: "0.18.1" },
        intelligence,
        chartReleases(["0.18.1"]),
        [],
        at(behind.now),
      ),
    ],
  };
  expect(planIssue(issue, current, { ...run, id: 103 })).toMatchObject({
    kind: "update",
    state: "closed",
  });

  // Behind again after it closed: reopened, with a comment.
  const reopened = planIssue({ ...issue, state: "closed" }, behind, {
    ...run,
    id: 104,
  });
  expect(reopened).toMatchObject({ kind: "update", state: "open" });
  expect(LABEL).toBe("behind-upstream");
});

test("check-stable-pins --list gives this check OpenBot's real pins, the way the pre-release check reads them", async () => {
  const proc = Bun.spawn(["bun", "scripts/check-stable-pins.ts", "--list"], {
    cwd: ROOT,
    stdout: "pipe",
  });
  const pins = JSON.parse(await new Response(proc.stdout).text()) as Pin[];
  expect(await proc.exited).toBe(0);
  const watched = pins.filter((pin) => upstreamOf(pin));
  expect(watched.map((pin) => `${pin.file}:${pin.name}`)).toEqual(
    expect.arrayContaining([
      "app/package.json:@copilotkit/react-core",
      "desktop/intelligence-cli.json:copilotkit (Intelligence CLI)",
    ]),
  );
  // The example Bots stand in for other people's agents and pin old versions on purpose.
  expect(pins.some((pin) => pin.file.startsWith("examples/"))).toBe(false);
});

test("Renovate proposes every pin this check watches, so a pin that goes red always has its pull request", () => {
  // December 2026: the check went red on @ag-ui/mastra in agent-mastra/package.json with
  // "Renovate: none open". Renovate's CopilotKit and AG-UI group listed the workspaces only, so it
  // never proposed the agents' pins (agent-mastra, agent-langgraph-ts) or the aimock installer's.
  const renovate = JSON.parse(
    readFileSync(join(ROOT, "renovate.json"), "utf8"),
  ) as RenovateConfig;
  // The prefixes the workflow leaves out of the check (its `ignore:` input).
  const workflow = readFileSync(
    join(ROOT, ".github/workflows/behind-upstream.yml"),
    "utf8",
  );
  const ignored = [...workflow.matchAll(/^\s+ignore:\s*(\S+)\s*$/gm)].map(
    (match) => match[1] as string,
  );
  expect(ignored).toEqual(["extension/"]);
  const watched = shippedPins(ROOT).filter(
    (pin) =>
      upstreamOf(pin)?.kind === "npm" &&
      pin.file.endsWith("package.json") &&
      !ignored.some((prefix) => pin.file.startsWith(prefix)),
  );
  expect(watched.map((pin) => pin.file)).toEqual(
    expect.arrayContaining([
      "agent-mastra/package.json",
      "agent-langgraph-ts/package.json",
      "app/package.json",
      "package.json",
    ]),
  );
  const unproposed = watched
    .filter(
      (pin) =>
        !renovateProposes(renovate, pin, renovateManagerOf(ROOT, pin.file)),
    )
    .map((pin) => `${pin.file}: ${pin.name}`);
  expect(unproposed).toEqual([]);
});

test("the check runs once a month and by hand, never daily", () => {
  // December 2026: a daily run was noise, so it runs on the 1st of each month. Run it by hand to
  // check sooner.
  const workflow = readFileSync(
    join(ROOT, ".github/workflows/behind-upstream.yml"),
    "utf8",
  );
  const crons = [...workflow.matchAll(/^\s+- cron:\s*"([^"]+)"\s*$/gm)].map(
    (match) => match[1],
  );
  expect(crons).toEqual(["41 5 1 * *"]);
  expect(workflow).toMatch(/^\s+workflow_dispatch:/m);
});

test("Renovate's rules are read in order, as Renovate applies them", () => {
  const pin = {
    file: "agent-mastra/package.json",
    name: "@ag-ui/mastra",
    version: "2.1.0",
  };
  const config: RenovateConfig = {
    enabledManagers: ["bun"],
    packageRules: [
      { matchManagers: ["bun"], enabled: false },
      {
        matchManagers: ["bun"],
        matchFileNames: ["package.json", "agent-*/package.json"],
        matchPackageNames: ["@ag-ui/**"],
        enabled: true,
      },
      // A rule for some releases only (majors) says nothing about the pin itself.
      { matchManagers: ["bun"], matchUpdateTypes: ["major"], enabled: false },
    ],
  };
  expect(renovateProposes(config, pin, "bun")).toBe(true);
  // The manager is off: nothing is proposed.
  expect(renovateProposes(config, pin, "npm")).toBe(false);
  expect(renovateProposes(config, pin, undefined)).toBe(false);
  // The file is outside the group: the blanket off wins.
  expect(
    renovateProposes(config, { ...pin, file: "tools/package.json" }, "bun"),
  ).toBe(false);
});
