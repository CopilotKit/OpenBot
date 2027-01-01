import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  type ApiPull,
  type CollectDeps,
  collectNotes,
  firstPrerelease,
  isReleaseSystemPull,
  liveCollectDeps,
  NOTES_MODULE,
  previousStableTag,
} from "./release-collect-notes";
import { combineNotes, parseGroups, renderGroups } from "./release-notes";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (4 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const REPOSITORY = "CopilotKit/OpenBot";

/**
 * The real 1.2.6 release: its commits and their pull requests as the API returns them, each
 * description given the note it would have carried (scripts/release-notes.fixture-1.2.6.json).
 */
const fixture = JSON.parse(
  readFileSync(
    join(import.meta.dir, "release-notes.fixture-1.2.6.json"),
    "utf8",
  ),
) as {
  version: string;
  head: string;
  previousTag: string;
  commits: string[];
  pulls: Record<string, ApiPull[]>;
};

const CHANGELOG = readFileSync(
  join(import.meta.dir, "..", "CHANGELOG.md"),
  "utf8",
);

/** A section of the real CHANGELOG.md, without its heading. */
function section(heading: string): string {
  const lines = CHANGELOG.split("\n");
  const start = lines.indexOf(heading);
  const end = lines.findIndex(
    (line, index) => index > start && line.startsWith("## "),
  );
  return lines
    .slice(start + 1, end)
    .join("\n")
    .trim();
}

function deps(overrides: Partial<CollectDeps> = {}): CollectDeps & {
  asked: string[];
} {
  const asked: string[] = [];
  return {
    asked,
    tags: () => ["v1.2.4", "v1.2.5", "v1.2.6", "v1.2.0-rc.1", "v1.10.0-rc.1"],
    mergeBase: (a) => {
      expect(a).toBe(fixture.previousTag);
      return "base";
    },
    commits: (base, head) => {
      expect(base).toBe("base");
      expect(head).toBe(fixture.head);
      return fixture.commits;
    },
    // 1.2.5 was cut from main, with nothing brought into a release branch.
    subjects: () => [],
    pullsOf: (sha) => {
      asked.push(sha);
      return structuredClone(fixture.pulls[sha] ?? []);
    },
    // Every commit sits on a tree that reads notes from descriptions.
    show: (_ref, path) => (path === NOTES_MODULE ? "" : undefined),
    ...overrides,
  };
}

describe("the real 1.2.6 release", () => {
  test("its notes, gathered from the descriptions, are the section 1.2.6 shipped", () => {
    const collected = collectNotes(
      fixture.version,
      fixture.head,
      REPOSITORY,
      deps(),
    );
    expect(collected.previousTag).toBe("v1.2.5");
    expect(collected.problems).toEqual([]);
    expect(collected.notes.map((note) => note.pull.number)).toEqual([
      2625, 2631, 2638,
    ]);
    expect(collected.none.map((pull) => pull.number)).toEqual([2637]);
    // The release PR and the PR that ran main's images again, both opened by the release.
    expect(collected.skipped.map((pull) => pull.number)).toEqual([2627, 2640]);

    const written = renderGroups(
      combineNotes(collected.notes.map((note) => note.groups)),
    );
    // Every line is the one 1.2.6 shipped. Only the order of the groups differs: the release puts
    // Before upgrading first and the rest in the order their pull requests first merged, where the
    // person who wrote 1.2.6 put the newest first.
    const shipped = parseGroups(section("## 1.2.6")).groups;
    const byHeading = (heading: string) => {
      const group = shipped.find((candidate) => candidate.heading === heading);
      if (!group) throw new Error(`1.2.6 has no ${heading}`);
      return group;
    };
    expect(shipped.map((group) => group.heading)).toEqual([
      "Before upgrading.",
      "Artifacts.",
      "Your account.",
      "Conversations.",
    ]);
    expect(written).toBe(
      renderGroups(
        [
          "Before upgrading.",
          "Conversations.",
          "Your account.",
          "Artifacts.",
        ].map(byHeading),
      ),
    );
  });

  test("each commit is matched to the pull request it merged, once", () => {
    const live = deps();
    collectNotes(fixture.version, fixture.head, REPOSITORY, live);
    expect(live.asked).toEqual(fixture.commits);
  });

  test("a pull request with no note is named, with what to do", () => {
    const pulls = structuredClone(fixture.pulls);
    const sha = fixture.commits.find((commit) =>
      pulls[commit].some((pull) => pull.number === 2637),
    ) as string;
    pulls[sha][0].body = "## What broke\n\nSomething.";
    const collected = collectNotes(
      fixture.version,
      fixture.head,
      REPOSITORY,
      deps({ pullsOf: (commit) => pulls[commit] ?? [] }),
    );
    expect(collected.problems).toEqual([
      {
        pull: expect.objectContaining({ number: 2637 }),
        problems: ["Its description has no note under ## Changelog."],
      },
    ]);
  });

  test("a pull request merged before notes moved into descriptions needs none there", () => {
    const pulls = structuredClone(fixture.pulls);
    const sha = fixture.commits.find((commit) =>
      pulls[commit].some((pull) => pull.number === 2637),
    ) as string;
    pulls[sha][0].body = "## What broke\n\nSomething.";
    const collected = collectNotes(
      fixture.version,
      fixture.head,
      REPOSITORY,
      deps({
        pullsOf: (commit) => pulls[commit] ?? [],
        // No commit's tree had the module yet, as on main before this flow.
        show: () => undefined,
      }),
    );
    expect(collected.problems).toEqual([]);
    expect(collected.before.map((pull) => pull.number)).toEqual([2637]);
    // A note in its description is still used.
    expect(collected.notes.map((note) => note.pull.number)).toEqual([
      2625, 2631, 2638,
    ]);
  });

  test("a pull request that only sits on a commit is not that commit's", () => {
    const pulls = structuredClone(fixture.pulls);
    const [first, second] = fixture.commits;
    // The API also lists open or unrelated pull requests that contain a commit.
    pulls[second].push({
      ...pulls[first][0],
      number: 9999,
      merge_commit_sha: "elsewhere",
    });
    const collected = collectNotes(
      fixture.version,
      fixture.head,
      REPOSITORY,
      deps({ pullsOf: (commit) => pulls[commit] ?? [] }),
    );
    expect(
      [...collected.notes.map((note) => note.pull), ...collected.none].map(
        (pull) => pull.number,
      ),
    ).not.toContain(9999);
  });
});

describe("where the notes start", () => {
  test("the highest stable tag below the version, by number, not by name", () => {
    const tags = [
      "v1.2.9",
      "v1.2.10",
      "v1.3.0-rc.1",
      "v1.2.11-rc.1",
      "1.2.8",
      "v1.3.0",
    ];
    expect(previousStableTag(tags, "1.2.11")).toBe("v1.2.10");
    expect(previousStableTag(tags, "1.2.11-rc.1")).toBe("v1.2.10");
    expect(previousStableTag(tags, "1.3.0")).toBe("v1.2.10");
    expect(previousStableTag(tags, "1.4.0")).toBe("v1.3.0");
    expect(previousStableTag(tags, "1.2.9")).toBeUndefined();
  });

  test("the first candidate or beta of a version, betas first", () => {
    const tags = ["v1.3.0-rc.2", "v1.3.0-rc.10", "v1.3.0-rc.1", "v1.2.0-rc.1"];
    expect(firstPrerelease(tags, "1.3.0")).toBe("v1.3.0-rc.1");
    expect(firstPrerelease(tags, "1.3.0-rc.3")).toBe("v1.3.0-rc.1");
    expect(firstPrerelease([...tags, "v1.3.0-beta.2"], "1.3.0")).toBe(
      "v1.3.0-beta.2",
    );
    expect(firstPrerelease(tags, "1.4.0")).toBeUndefined();
  });

  /**
   * The real release/1.3 branch at v1.3.1, newest first: 1.3.0 was cut from main at 4b74fddda, and
   * 1.3.1 brought main's tree at 246305893 into the branch as one commit, which is not a merge.
   */
  const RELEASE_1_3 = [
    { sha: "78ce2d022", subject: "Release v1.3.1 (#4378)" },
    {
      sha: "57daf1899",
      subject:
        "Bring main at 2463058933e265657db6262f4d6984cec7c3067e into release/1.3 for v1.3.1",
    },
    { sha: "7165e4020", subject: "Release v1.3.0 (#4354)" },
  ];
  const BROUGHT = "2463058933e265657db6262f4d6984cec7c3067e";

  test("the second patch on a release branch starts at the main commit the first one shipped, not at the cut", () => {
    let from: string | undefined;
    const collected = collectNotes(
      "1.3.2",
      "main-tip",
      REPOSITORY,
      deps({
        tags: () => ["v1.3.0", "v1.3.1"],
        // The tag and main part where release/1.3 was cut for 1.3.0.
        mergeBase: (a, b) => {
          expect(b).toBe("main-tip");
          return a === "v1.3.1" ? "4b74fddda" : a;
        },
        subjects: (base, head) => {
          expect([base, head]).toEqual(["4b74fddda", "v1.3.1"]);
          return RELEASE_1_3;
        },
        commits: (base) => {
          from = base;
          return [];
        },
      }),
    );
    expect(collected.previousTag).toBe("v1.3.1");
    // Before, it started at 4b74fddda and wrote 1.3.1's notes into 1.3.2 again.
    expect(from).toBe(BROUGHT);
  });

  test("a brought-from commit that is not in this release's history is not trusted", () => {
    let from: string | undefined;
    collectNotes(
      "1.3.2",
      "elsewhere",
      REPOSITORY,
      deps({
        tags: () => ["v1.3.0", "v1.3.1"],
        // The named commit and `head` part somewhere else: it is not an ancestor of head.
        mergeBase: (a) => (a === "v1.3.1" ? "4b74fddda" : "somewhere-else"),
        subjects: () => RELEASE_1_3,
        commits: (base) => {
          from = base;
          return [];
        },
      }),
    );
    expect(from).toBe("4b74fddda");
  });

  test("a later candidate or the final reads the changelog the first candidate was cut from", () => {
    const shown: string[] = [];
    const collected = collectNotes(
      "1.3.0",
      "HEAD",
      REPOSITORY,
      deps({
        tags: () => ["v1.2.6", "v1.3.0-rc.1", "v1.3.0-rc.2"],
        mergeBase: () => "base",
        commits: () => [],
        show: (ref, path) => {
          shown.push(`${ref}:${path}`);
          return "## Unreleased\n";
        },
      }),
    );
    expect(shown).toEqual(["v1.3.0-rc.1^:CHANGELOG.md"]);
    expect(collected.startedFrom).toEqual({
      tag: "v1.3.0-rc.1",
      changelog: "## Unreleased\n",
    });
  });
});

/**
 * Merge commits only (24 Dec 2026: squash merging is off on every repository). A release PR lands on
 * release/X.Y as a merge commit, and the merge back lands on main as one, so the previous tag is now
 * in main's history, and so are the release branch's commits and every pull request's own commits.
 * The notes must still be exactly what main took since the previous release: nothing twice, and
 * nothing from a pull request's branch. Built in a real git repository, with the pull requests
 * GitHub would associate with each commit.
 */
describe("with merge commits", () => {
  const BOT = "copilotkit-ci[bot]";

  function history(bring: "one parent" | "main as second parent") {
    const dir = mkdtempSync(join(tmpdir(), "notes-merge-"));
    const git = (...args: string[]) => {
      const result = spawnSync(
        "git",
        [
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@example.com",
          "-c",
          "commit.gpgsign=false",
          "-c",
          "tag.gpgsign=false",
          ...args,
        ],
        { cwd: dir, encoding: "utf8" },
      );
      if (result.status !== 0)
        throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
      return result.stdout.trim();
    };
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    };
    const commit = (path: string, text: string, message: string) => {
      write(path, text);
      git("add", "-A");
      git("commit", "-q", "-m", message);
      return git("rev-parse", "HEAD");
    };
    const pulls: Record<string, ApiPull[]> = {};
    const pull = (
      number: number,
      ref: string,
      merge: string,
      login = "someone",
    ): ApiPull => ({
      number,
      title: `#${number}`,
      html_url: `https://github.com/${REPOSITORY}/pull/${number}`,
      body: "## Changelog\n\nnone",
      user: { login },
      head: { ref, repo: { full_name: REPOSITORY } },
      merged_at: `2026-12-${String(number % 28).padStart(2, "0")}T00:00:00Z`,
      merge_commit_sha: merge,
    });
    // A pull request merged into `base` as a merge commit, its own commit `path` on its branch.
    // GitHub associates the pull request with both commits, as its API does.
    const merged = (
      number: number,
      base: string,
      branch: string,
      path: string,
      login?: string,
    ) => {
      git("checkout", "-q", "-b", branch, base);
      const own = commit(path, String(number), `change ${number}`);
      git("checkout", "-q", base);
      git(
        "merge",
        "-q",
        "--no-ff",
        "-m",
        `Merge pull request #${number}`,
        branch,
      );
      const sha = git("rev-parse", "HEAD");
      const record = pull(number, branch, sha, login);
      pulls[sha] = [record];
      pulls[own] = [record];
      return sha;
    };

    git("init", "-q", "-b", "main");
    commit(NOTES_MODULE, "", "start");
    merged(1, "main", "feature/1", "one.txt");
    // 1.3.0, cut from main and merged onto its release branch.
    git("branch", "release/1.3");
    merged(100, "release/1.3", "release/publish/v1.3.0", "CHANGELOG.md", BOT);
    git("tag", "v1.3.0");
    // main takes #2; 1.3.1 brings main's tree at #2 into the branch as one commit.
    git("checkout", "-q", "main");
    const two = merged(2, "main", "feature/2", "two.txt");
    const tip = git("rev-parse", "release/1.3");
    const parents =
      bring === "one parent" ? ["-p", tip] : ["-p", tip, "-p", two];
    const brought = git(
      "commit-tree",
      `${two}^{tree}`,
      ...parents,
      "-m",
      `Bring main at ${two} into release/1.3 for v1.3.1`,
    );
    git("update-ref", "refs/heads/release/1.3", brought, tip);
    git("checkout", "-q", "release/1.3");
    merged(101, "release/1.3", "release/publish/v1.3.1", "CHANGELOG.md", BOT);
    git("tag", "v1.3.1");
    // main takes #4, then the merge back of 1.3.1 lands as a merge commit, then main takes #5.
    git("checkout", "-q", "main");
    merged(4, "main", "feature/4", "four.txt");
    git("branch", "merge-back/v1.3.1", "v1.3.1");
    git(
      "merge",
      "-q",
      "--no-ff",
      "-m",
      "Merge pull request #102",
      "merge-back/v1.3.1",
    );
    const back = git("rev-parse", "HEAD");
    pulls[back] = [pull(102, "merge-back/v1.3.1", back, BOT)];
    const head = merged(5, "main", "feature/5", "five.txt");
    return { dir, head, pulls };
  }

  for (const bring of ["one parent", "main as second parent"] as const) {
    test(`a patch after a merged-back release ships only what main took since, its Bring commit with ${bring}`, () => {
      const { dir, head, pulls } = history(bring);
      try {
        const collected = collectNotes("1.3.2", head, REPOSITORY, {
          ...liveCollectDeps(dir, REPOSITORY),
          pullsOf: (sha) => structuredClone(pulls[sha] ?? []),
        });
        expect(collected.previousTag).toBe("v1.3.1");
        // #2 shipped in 1.3.1; #4 and #5 are new. The merge back is the release's own.
        expect(collected.none.map((pull) => pull.number)).toEqual([4, 5]);
        expect(collected.notes).toEqual([]);
        expect(collected.problems).toEqual([]);
        expect(collected.skipped.map((pull) => pull.number)).toEqual([102]);
        // A pull request's own commits are not commits main took without one.
        expect(collected.withoutPull).toEqual([]);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

describe("the release system's own pull requests", () => {
  const pull = (login: string, ref: string, repo = REPOSITORY): ApiPull => ({
    number: 1,
    title: "t",
    html_url: "u",
    body: null,
    user: { login },
    head: { ref, repo: { full_name: repo } },
    merged_at: "2026-12-01T00:00:00Z",
    merge_commit_sha: "s",
  });

  test("are told by their author and their branch together", () => {
    for (const ref of [
      "release/publish/v1.2.8",
      "release/publish/v1.3.0-rc.2",
      "merge-back/v1.3.0",
      "main-images/v1.2.7",
    ]) {
      expect(
        isReleaseSystemPull(pull("github-actions[bot]", ref), REPOSITORY),
      ).toBe(true);
    }
    // A person on a release branch name, the bot on any other branch, or a fork's branch.
    expect(
      isReleaseSystemPull(
        pull("davidmckayv", "release/publish/v1.2.8"),
        REPOSITORY,
      ),
    ).toBe(false);
    expect(
      isReleaseSystemPull(pull("github-actions[bot]", "fix/thing"), REPOSITORY),
    ).toBe(false);
    expect(
      isReleaseSystemPull(
        pull(
          "github-actions[bot]",
          "release/publish/v1.2.8",
          "someone/OpenBot",
        ),
        REPOSITORY,
      ),
    ).toBe(false);
  });

  test("opened by the CI App are the release's own too, as v1.2.19's release PR was", () => {
    for (const ref of [
      "release/publish/v1.2.19",
      "merge-back/v1.3.0",
      "main-images/v1.2.19",
    ]) {
      expect(
        isReleaseSystemPull(pull("copilotkit-ci[bot]", ref), REPOSITORY),
      ).toBe(true);
    }
    // The CI App on any other branch is not the release.
    expect(
      isReleaseSystemPull(pull("copilotkit-ci[bot]", "fix/thing"), REPOSITORY),
    ).toBe(false);
  });
});
