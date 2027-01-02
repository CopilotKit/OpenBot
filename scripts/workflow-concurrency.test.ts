/**
 * A pull request's newer push cancels the run of the push before it, in every workflow a pull
 * request starts. A label can also start a complete replacement CI run.
 *
 * CI waits on the 16-core runners. A pull request pushed again while its run is in progress leaves
 * that run spending minutes on a commit nobody will merge, so each workflow's `concurrency` cancels
 * it. What must never be cancelled: a push to main or to a release branch (each commit on main
 * keeps its own run, for the badge and for the release), a tag, a scheduled or manual run, the
 * release's own call of a workflow, and another contributor's run.
 *
 * Each workflow's `concurrency` is evaluated here with GitHub's own expression evaluator
 * (@actions/expressions) against the contexts GitHub gives each kind of run.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");
const directory = join(root, ".github/workflows");
const REPOSITORY = "CopilotKit/OpenBot";

type Trigger = {
  branches?: string[];
  tags?: string[];
  types?: string[];
};
type Workflow = {
  name?: string;
  on?: string | string[] | Record<string, Trigger | null>;
  concurrency?:
    | string
    | { group?: string; "cancel-in-progress"?: boolean | string };
  jobs?: Record<string, { uses?: string; if?: string }>;
};

const files = readdirSync(directory)
  .filter((file) => /\.ya?ml$/.test(file))
  .sort();
const workflows = new Map(
  files.map((file) => [
    file,
    Bun.YAML.parse(readFileSync(join(directory, file), "utf8")) as Workflow,
  ]),
);
const workflow = (file: string) => {
  const found = workflows.get(file);
  if (!found) throw new Error(`no workflow ${file}`);
  return found;
};

function triggers(file: string): Record<string, Trigger> {
  const on = workflow(file).on;
  if (typeof on === "string") return { [on]: {} };
  if (Array.isArray(on))
    return Object.fromEntries(on.map((event) => [event, {}]));
  return Object.fromEntries(
    Object.entries(on ?? {}).map(([event, trigger]) => [event, trigger ?? {}]),
  );
}

/** A run, as the `github` context describes it. */
type Run = {
  workflow: string;
  event_name: string;
  ref: string;
  sha: string;
  event?: Record<string, unknown>;
  /** "1" for a run's first attempt; a re-run keeps its event and counts up. */
  run_attempt?: string;
  inputs?: Record<string, string | boolean>;
};

let runs = 0;
const context = ({ inputs, ...run }: Run) => {
  const pull = (run.event?.pull_request ?? undefined) as
    | { head?: { ref?: string }; base?: { ref?: string } }
    | undefined;
  return {
    github: {
      run_attempt: "1",
      ...run,
      repository: REPOSITORY,
      ref_name: run.ref.replace(/^refs\/(heads|tags)\//, ""),
      // GitHub sets these on a pull request's run only, and leaves them empty on any other.
      head_ref:
        run.event_name === "pull_request" ? (pull?.head?.ref ?? "") : "",
      base_ref:
        run.event_name === "pull_request" ? (pull?.base?.ref ?? "") : "",
      run_id: String(1_000_000 + ++runs),
      event: run.event ?? {},
    },
    inputs: inputs ?? {},
    vars: {},
  };
};

/** A push to a pull request: from a branch of this repository, or from someone's fork. */
const pullRequest = (
  file: string,
  number: number,
  sha: string,
  options: { from?: string; action?: string; label?: string } = {},
): Run => ({
  workflow: workflow(file).name ?? `.github/workflows/${file}`,
  event_name: "pull_request",
  ref: `refs/pull/${number}/merge`,
  sha: `merge-${sha}`,
  event: {
    action: options.action ?? "synchronize",
    number,
    ...(options.label ? { label: { name: options.label } } : {}),
    pull_request: {
      number,
      head: {
        sha,
        ref: "a-branch",
        repo: { full_name: options.from ?? REPOSITORY },
      },
      base: { ref: "main", repo: { full_name: REPOSITORY } },
    },
  },
});

const run = (
  file: string,
  event_name: string,
  ref: string,
  sha: string,
): Run => ({
  workflow: workflow(file).name ?? `.github/workflows/${file}`,
  event_name,
  ref,
  sha,
});

/** One `${{ }}` expression, evaluated as GitHub does. */
function expression(body: string, run: Run): data.ExpressionData {
  const lexed = new Lexer(body).lex();
  const tree = new Parser(
    lexed.tokens,
    ["github", "inputs", "vars"],
    [],
  ).parse();
  const values = JSON.parse(
    JSON.stringify(context(run)),
    data.reviver,
  ) as data.Dictionary;
  return new Evaluator(tree, values).evaluate();
}

/**
 * A workflow value: a value that is one expression keeps its type (so `cancel-in-progress` can be a
 * boolean), and a string with expressions inside it is that string with each one in its place.
 */
function evaluate(value: unknown, run: Run): unknown {
  if (typeof value !== "string") return value;
  const whole = /^\s*\$\{\{([\s\S]*)\}\}\s*$/.exec(value);
  if (whole?.[1] !== undefined && !whole[1].includes("}}")) {
    const result = expression(whole[1], run);
    return result.kind === data.Kind.Boolean
      ? (result as data.BooleanData).value
      : result.coerceString();
  }
  return value.replace(/\$\{\{([\s\S]*?)\}\}/g, (_, body: string) =>
    expression(body, run).coerceString(),
  );
}

/** The group a run joins and whether it cancels the run in progress there, or none. */
function concurrency(file: string, run: Run) {
  const declared = workflow(file).concurrency;
  if (declared === undefined) return undefined;
  const { group, "cancel-in-progress": cancel = false } =
    typeof declared === "string" ? { group: declared } : declared;
  return { group: evaluate(group, run), cancel: evaluate(cancel, run) };
}

const pullRequestWorkflows = files.filter(
  (file) => "pull_request" in triggers(file),
);

/** The runs of a workflow that are never cancelled: main, release branches, tags, schedules, by hand. */
function protectedRuns(file: string): Run[] {
  const on = triggers(file);
  const found: Run[] = [];
  const push = on.push;
  if (push) {
    const branches = push.branches ?? (push.tags ? [] : ["**"]);
    if (branches.some((branch) => branch === "main" || branch === "**")) {
      found.push(run(file, "push", "refs/heads/main", "main-commit"));
    }
    if (
      branches.some(
        (branch) => branch.startsWith("release/") || branch === "**",
      )
    ) {
      found.push(run(file, "push", "refs/heads/release/1.2", "release-commit"));
    }
    if (push.tags)
      found.push(run(file, "push", "refs/tags/v1.2.3", "tag-commit"));
  }
  if (on.schedule)
    found.push(run(file, "schedule", "refs/heads/main", "main-commit"));
  if (on.workflow_dispatch) {
    found.push(
      run(file, "workflow_dispatch", "refs/heads/main", "main-commit"),
    );
  }
  return found;
}

/** The runs that start a workflow, one of each kind it has. */
function startingRuns(file: string): Run[] {
  return [
    ...("pull_request" in triggers(file)
      ? [pullRequest(file, 101, "head-commit")]
      : []),
    ...protectedRuns(file),
  ];
}

/** Where a job calls a workflow of this repository, the file it calls. */
function called(uses: string | undefined) {
  return /^(?:\$|\.)\/\.github\/workflows\/([^@]+)$/.exec(uses ?? "")?.[1];
}

describe("a pull request's newer push cancels the run before it", () => {
  test.each(pullRequestWorkflows)("%s", (file) => {
    const older = concurrency(file, pullRequest(file, 101, "first-push"));
    const newer = concurrency(file, pullRequest(file, 101, "second-push"));
    if (!newer)
      throw new Error(
        `${file} starts on a pull request and has no concurrency`,
      );
    expect(newer.group).toBe(older?.group);
    expect(newer.cancel).toBe(true);
    // Another pull request's run is in a group of its own.
    expect(
      concurrency(file, pullRequest(file, 102, "other-push"))?.group,
    ).not.toBe(newer.group);
  });
});

describe("a push from a fork never cancels another contributor's run, nor one of CopilotKit's", () => {
  test.each(pullRequestWorkflows)("%s", (file) => {
    const alice = concurrency(
      file,
      pullRequest(file, 201, "alice", { from: "alice/OpenBot" }),
    );
    const bob = concurrency(
      file,
      pullRequest(file, 202, "bob", { from: "bob/OpenBot" }),
    );
    const ours = concurrency(file, pullRequest(file, 101, "ours"));
    // Forks that share one group (CI's and Desktop's, one run at a time) wait their turn there.
    expect(bob?.group !== alice?.group || bob?.cancel === false).toBe(true);
    expect(bob?.group).not.toBe(ours?.group);
  });
});

describe("main, a release branch, a tag, a schedule and a manual run are never cancelled", () => {
  test.each(pullRequestWorkflows)("%s", (file) => {
    for (const protectedRun of protectedRuns(file)) {
      expect({
        ...protectedRun,
        cancel: concurrency(file, protectedRun)?.cancel,
      }).toEqual({
        ...protectedRun,
        cancel: false,
      });
    }
    // Each commit on main keeps its own run: one group would hold one pending run, and the next
    // push to main would replace it, leaving that commit with no result.
    if (
      protectedRuns(file).some(
        (run) => run.event_name === "push" && run.ref === "refs/heads/main",
      )
    ) {
      const first = concurrency(
        file,
        run(file, "push", "refs/heads/main", "main-one"),
      );
      const second = concurrency(
        file,
        run(file, "push", "refs/heads/main", "main-two"),
      );
      expect(second?.group).not.toBe(first?.group);
    }
  });
});

describe("only full-ci starts a CI replacement; any other label preserves the active run", () => {
  const labelled = pullRequestWorkflows.filter((file) =>
    triggers(file).pull_request?.types?.includes("labeled"),
  );
  test.each(labelled)("%s", (file) => {
    const label = pullRequest(file, 101, "same-push", {
      action: "labeled",
      label: "full-ci",
    });
    if (file === "ci.yml") {
      // CI runs its normal decision/check graph for every label, including the full-ci override.
      // Replacing the active run is safe because the new run supplies every required obligation.
      expect(triggers(file).pull_request?.types).toContain("labeled");
      expect(workflow(file).jobs?.changes?.if).toContain("action == 'edited'");
      expect(workflow(file).jobs?.verify?.if).toBe("always()");
      expect(concurrency(file, label)?.group).toBe(
        concurrency(file, pullRequest(file, 101, "same-push"))?.group,
      );
      expect(concurrency(file, label)?.cancel).toBe(true);
      // release-blocker replaces the run too, so the blocking run starts over at once.
      const blocker = pullRequest(file, 101, "same-push", {
        action: "labeled",
        label: "release-blocker",
      });
      expect(concurrency(file, blocker)?.cancel).toBe(true);
      // Any other label (a reviewer's `windows-signing`, a release PR's `release`) waits for the
      // run in progress in the same group instead of cancelling it, then finds its checks passed.
      const other = pullRequest(file, 101, "same-push", {
        action: "labeled",
        label: "windows-signing",
      });
      expect(concurrency(file, other)?.group).toBe(
        concurrency(file, pullRequest(file, 101, "same-push"))?.group,
      );
      expect(concurrency(file, other)?.cancel).toBe(false);
    } else {
      expect(concurrency(file, label)?.cancel).toBe(false);
    }
  });
});

/**
 * FOUND ON CI (11 Dec 2026): marking a draft ready started a run that joined the same group and
 * cancelled the run in progress on the same head, so its checks went red as cancelled and every one
 * started over (15 such cancels in CI over a day, about 310 runner-minutes). Marking ready changes no
 * code: the new run waits for the one in progress (one pending run per group, GitHub's default
 * without cancel-in-progress), then `changes` skips what that run passed on this commit, and the
 * jobs a draft leaves out read the pull request's draft state as it is now (scripts/ci-changes.ts,
 * liveDraft). A newer push still cancels it (above).
 */
describe("marking a draft ready keeps the run in progress on the same head", () => {
  const readied = pullRequestWorkflows.filter((file) =>
    triggers(file).pull_request?.types?.includes("ready_for_review"),
  );
  test("CI is among them", () => expect(readied).toContain("ci.yml"));
  test.each(readied)("%s", (file) => {
    const opened = concurrency(
      file,
      pullRequest(file, 101, "same-head", { action: "opened" }),
    );
    const ready = concurrency(
      file,
      pullRequest(file, 101, "same-head", { action: "ready_for_review" }),
    );
    expect({
      same: ready?.group === opened?.group,
      cancel: ready?.cancel,
    }).toEqual({
      same: true,
      cancel: false,
    });
  });
});

describe("a called workflow never cancels its caller's run, nor waits on its caller's group", () => {
  const calls = files.flatMap((caller) =>
    Object.values(workflow(caller).jobs ?? {}).flatMap((job) => {
      const callee = called(job.uses);
      return callee ? [[caller, callee] as const] : [];
    }),
  );

  test("the calls are found", () => {
    expect(calls).toContainEqual(["publish-release.yml", "ci.yml"]);
  });

  test.each(calls)("%s calls %s", (caller, callee) => {
    for (const callerRun of startingRuns(caller)) {
      // A called workflow sees its caller's context.
      const call = concurrency(callee, callerRun);
      if (!call) continue;
      const own = concurrency(caller, callerRun);
      // In its caller's group the call would wait for the run that is waiting for it.
      expect(call.group).not.toBe(own?.group);
      if (callerRun.event_name !== "pull_request")
        expect(call.cancel).toBe(false);
      // Out of the group of the callee's own run of the same commit, so neither replaces the other.
      const alone = { ...callerRun, workflow: workflow(callee).name ?? callee };
      if (callerRun.event_name === "push" && "push" in triggers(callee)) {
        expect(call.group).not.toBe(concurrency(callee, alone)?.group);
      }
    }
  });

  // Release signing's native run and Publish release's fallback signing of the Regular Desktop
  // both call the signing workflows on the release's tag. In one group, the native run waiting for
  // its approval would hold up Regular's signing, and GitHub keeps only one waiting run per group.
  test.each(["desktop-macos-signing.yml", "desktop-signing.yml"])(
    "a native run of %s on the tag never shares Regular's group",
    (file) => {
      const tag = run(file, "workflow_dispatch", "refs/tags/v1.2.3", "tag");
      const regular = concurrency(file, {
        ...tag,
        workflow: "Publish release",
        inputs: { native: false },
      });
      const native = concurrency(file, {
        ...tag,
        workflow: "Release signing",
        inputs: { native: true },
      });
      expect(native?.group).toBeDefined();
      expect(native?.group).not.toBe(regular?.group);
      expect(native?.cancel).toBe(false);
    },
  );

  // A workflow that can be called but is not called yet: the release that calls it one day must
  // not have its run cancelled.
  test.each(files.filter((file) => "workflow_call" in triggers(file)))(
    "%s",
    (file) => {
      for (const ref of [
        "refs/heads/main",
        "refs/heads/release/1.2",
        "refs/tags/v1.2.3",
      ]) {
        const call = {
          ...run(file, "push", ref, "release-commit"),
          workflow: "Publish release",
        };
        expect(concurrency(file, call)?.cancel ?? false).toBe(false);
      }
    },
  );
});

/*
 * FOUND 15 Dec 2026: harness-cc ran CI only by hand, so the reds a pull request landed there went
 * unseen and no pull request into it had its base's own run to be compared with.
 */
test("a push to harness-cc runs CI whole, a newer push replaces the run in progress, and main's runs never do", () => {
  expect(triggers("ci.yml").push?.branches).toContain("harness-cc");
  const first = concurrency(
    "ci.yml",
    run("ci.yml", "push", "refs/heads/harness-cc", "hc-one"),
  );
  const second = concurrency(
    "ci.yml",
    run("ci.yml", "push", "refs/heads/harness-cc", "hc-two"),
  );
  expect(second?.group).toBe(first?.group);
  expect(second?.cancel).toBe(true);
  // Never in a group with main's runs, nor with a pull request's; main's push is never cancelled.
  const main = concurrency(
    "ci.yml",
    run("ci.yml", "push", "refs/heads/main", "m"),
  );
  expect(main?.group).not.toBe(second?.group);
  expect(main?.cancel).toBe(false);
  expect(
    concurrency("ci.yml", pullRequest("ci.yml", 101, "pr"))?.group,
  ).not.toBe(second?.group);
  // Off a pull request the plan runs everything (scripts/ci-changes.ts).
  expect(readFileSync(join(root, "scripts/ci-changes.ts"), "utf8")).toContain(
    'if (!pr) return everything(rules, "Not a pull request: everything runs.");',
  );
});

/**
 * FOUND ON CI (16 Dec 2026, #4185): the guards sweep's dispatch on a pull request's branch joined
 * the group of the pull request's own "guards on main's tip" run on the same commit and cancelled it,
 * three times in an hour; a hand re-run of that run then cancelled the next dispatch. The group was
 * keyed by branch (`github.head_ref || github.ref_name`) and cancelled on every run but ready.
 *
 * The rule, for every workflow a pull request starts: only a run that proves its head moved (a
 * `synchronize` push, on its first attempt) may cancel the run in progress in its group, and a
 * dispatch never shares a group with the pull request's own runs, since it can land on the same
 * commit as the push that follows it. Everything else on the same commit, a label, an edit, a
 * reopen, marking ready, a re-run (which keeps its first event), a dispatch, waits for the run in
 * progress and never ends it. The one replacement allowed is a person's `full-ci` or
 * `release-blocker` label on CI, which asks for a whole new run at once.
 */
describe("nothing on a pull request's commit cancels that commit's own run", () => {
  const DEFAULT_TYPES = ["opened", "synchronize", "reopened"];
  const LABELS = ["full-ci", "release-blocker", "windows-signing", "release"];
  const REPLACES: Record<string, string[]> = {
    "ci.yml": ["full-ci", "release-blocker"],
  };

  type Kind = { name: string; run: Run; action?: string; label?: string };

  /** Every run a workflow can have on one pull request at one commit. */
  function sameHead(file: string, from?: string): Kind[] {
    const on = triggers(file);
    const found: Kind[] = [];
    for (const action of on.pull_request?.types ?? DEFAULT_TYPES) {
      const labels =
        action === "labeled" || action === "unlabeled" ? LABELS : [undefined];
      for (const label of labels)
        for (const attempt of ["1", "2"])
          found.push({
            name: `pull_request ${action}${label ? ` ${label}` : ""}${attempt === "1" ? "" : ", re-run"}`,
            action,
            label,
            run: {
              ...pullRequest(file, 101, "same-head", { action, label, from }),
              run_attempt: attempt,
            },
          });
    }
    // A fork's branch cannot be dispatched on; this repository's can, by the sweeps or by hand.
    if (on.workflow_dispatch && !from)
      for (const attempt of ["1", "2"])
        found.push({
          name: `workflow_dispatch on the branch${attempt === "1" ? "" : ", re-run"}`,
          run: {
            ...run(
              file,
              "workflow_dispatch",
              "refs/heads/a-branch",
              "same-head",
            ),
            run_attempt: attempt,
            inputs: { pull_request: "101", pull: "101" },
          },
        });
    return found;
  }

  /** The concurrency of the workflow and of each of its jobs, for one run. */
  function groups(file: string, one: Run) {
    const found = [concurrency(file, one)];
    for (const job of Object.values(workflow(file).jobs ?? {})) {
      const declared = (job as { concurrency?: Workflow["concurrency"] })
        .concurrency;
      if (declared === undefined) continue;
      const { group, "cancel-in-progress": cancel = false } =
        typeof declared === "string" ? { group: declared } : declared;
      found.push({
        group: evaluate(group, one),
        cancel: evaluate(cancel, one),
      });
    }
    return found.filter((each) => each !== undefined);
  }

  function cancels(file: string, from?: string): string[] {
    const kinds = sameHead(file, from);
    const found: string[] = [];
    for (const later of kinds) {
      // A push proves the head moved: every run already in its group is of an older commit.
      if (later.action === "synchronize" && later.run.run_attempt === "1")
        continue;
      if (
        later.action === "labeled" &&
        later.run.run_attempt === "1" &&
        later.label &&
        REPLACES[file]?.includes(later.label)
      )
        continue;
      for (const { group, cancel } of groups(file, later.run)) {
        if (cancel !== true) continue;
        for (const earlier of kinds)
          if (groups(file, earlier.run).some((each) => each.group === group))
            found.push(`${later.name} cancels ${earlier.name}`);
      }
    }
    // Nor may a push end a dispatch: the dispatch can be on the commit the push brought.
    for (const push of kinds.filter((k) => k.action === "synchronize"))
      for (const { group, cancel } of groups(file, push.run))
        if (cancel === true)
          for (const dispatch of kinds.filter(
            (k) => k.run.event_name === "workflow_dispatch",
          ))
            if (groups(file, dispatch.run).some((each) => each.group === group))
              found.push(`${push.name} cancels ${dispatch.name}`);
    return [...new Set(found)];
  }

  test("guards, the check #4185 lost, is among them", () =>
    expect(pullRequestWorkflows).toContain("guards.yml"));

  test.each(pullRequestWorkflows)(
    "%s, from a branch of this repository",
    (file) => {
      expect(cancels(file)).toEqual([]);
    },
  );

  test.each(pullRequestWorkflows)("%s, from a fork", (file) => {
    expect(cancels(file, "alice/OpenBot")).toEqual([]);
  });

  // The push that moves the head still ends the older head's run, so a superseded commit never
  // holds a runner (above, "a pull request's newer push cancels the run before it").
  test.each(pullRequestWorkflows)(
    "%s: a re-run of an old push cancels nothing",
    (file) => {
      const rerun = {
        ...pullRequest(file, 101, "old-head"),
        run_attempt: "2",
      };
      expect(groups(file, rerun).map((each) => each.cancel)).not.toContain(
        true,
      );
    },
  );
});

test("a metadata edit joins no active or pending validation group, including a fork", () => {
  for (const file of [
    "ci.yml",
    "guards.yml",
    "desktop.yml",
    "desktop-upgrade.yml",
    "desktop-macos-signing.yml",
    "desktop-signing.yml",
    "model-lock.yml",
    "release-note.yml",
    "release-freeze-check.yml",
  ]) {
    const original = pullRequest(file, 101, "same-head");
    const edit: Run = {
      ...original,
      event: {
        ...original.event,
        action: "edited",
        changes: { body: { from: "old" } },
      },
    };
    const retarget: Run = {
      ...edit,
      event: {
        ...edit.event,
        changes: { body: { from: "old" }, base: { ref: { from: "other" } } },
      },
    };
    expect(concurrency(file, edit)?.cancel).toBe(false);
    expect(concurrency(file, edit)?.group).not.toBe(
      concurrency(file, original)?.group,
    );
    expect(concurrency(file, retarget)?.group).toBe(
      concurrency(file, original)?.group,
    );
  }
});
