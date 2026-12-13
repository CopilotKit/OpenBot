/**
 * A build reuses a Bot image only when the image would come out the same: its Dockerfile's inputs
 * unchanged since a build whose provenance is main's or a release branch's, recent, both
 * architectures. Anything else builds. scripts/image-reuse.ts explains why.
 *
 * The rules run against the real Dockerfiles, a real git repository and the fields of a real
 * attestation (agent-crewai v1.2.16, as `gh attestation verify --format json` gave them); the
 * workflow's wiring is evaluated with GitHub's own expression evaluator.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { data, Evaluator, Lexer, Parser } from "@actions/expressions";
import {
  ALWAYS_INPUTS,
  candidates,
  dockerfileInputs,
  git,
  provenanceProblem,
  sameInputs,
  type Verified,
} from "./image-reuse";

// It runs git (a real repository): 5x its slowest test, at least 15 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const IMAGES = JSON.parse(
  readFileSync(join(ROOT, ".github/published-images.json"), "utf8"),
) as string[];

describe("what each Bot image is made of", () => {
  test("every published Dockerfile is read, and every path it names is in the tree", () => {
    const run = git(ROOT);
    for (const image of IMAGES) {
      const dockerfile = `${image}/Dockerfile`;
      const inputs = dockerfileInputs(
        readFileSync(join(ROOT, dockerfile), "utf8"),
        dockerfile,
      );
      expect(inputs, image).not.toBeNull();
      expect(inputs).toEqual(
        expect.arrayContaining([dockerfile, ...ALWAYS_INPUTS, `${image}/src`]),
      );
      for (const path of inputs ?? [])
        expect(run("ls-files", "--", path).out, `${image}: ${path}`).not.toBe(
          "",
        );
    }
  });

  test("a COPY that continues over lines is read to its end", () => {
    const inputs = dockerfileInputs(
      readFileSync(join(ROOT, "agent-strands/Dockerfile"), "utf8"),
      "agent-strands/Dockerfile",
    );
    expect(inputs).toEqual(
      expect.arrayContaining([
        "shared/empty_turns.py",
        "shared/gemini_signatures.py",
      ]),
    );
  });

  test("what cannot be listed always builds", () => {
    const read = (text: string) => dockerfileInputs(text, "x/Dockerfile");
    expect(read("FROM a\nCOPY . .\n")).toBeNull();
    expect(read("FROM a\nCOPY ./ /app\n")).toBeNull();
    expect(read("FROM a\nCOPY <<EOF /x\nhi\nEOF\n")).toBeNull();
    expect(read("FROM a\nADD https://example.com/x.tgz /x\n")).toBeNull();
    expect(
      read("FROM a\nRUN --mount=type=bind,source=shared,target=/s make\n"),
    ).toBeNull();
    expect(read("FROM a\nARG D=x\nCOPY $D /x\n")).toBeNull();
    expect(read("# escape=`\nFROM a\nCOPY x /x\n")).toBeNull();
    expect(read("FROM a\nCOPY ../x /x\n")).toBeNull();
  });

  test("a stage's own files are not the context's, and the JSON form is read", () => {
    expect(
      dockerfileInputs(
        'FROM a AS b\nCOPY --chown=1:1 ["x/a b.txt", "x/c", "/d/"]\nFROM c\nCOPY --from=b /d /d\nRUN --mount=type=cache,target=/r true\n',
        "x/Dockerfile",
      ),
    ).toEqual(["x/Dockerfile", ...ALWAYS_INPUTS, "x/a b.txt", "x/c"]);
  });
});

describe("whether an earlier build has the same inputs", () => {
  const dir = mkdtempSync(join(tmpdir(), "image-reuse-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const run = git(dir);
  const commit = (message: string, files: Record<string, string>) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    run("add", "-A");
    expect(
      run(
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "-q",
        "-m",
        message,
      ).ok,
    ).toBe(true);
    return run("rev-parse", "HEAD").out;
  };
  run("init", "-q", "-b", "main");
  const inputs = ["bot/Dockerfile", ...ALWAYS_INPUTS, "bot/src", "shared/a.py"];
  const built = commit("bot", {
    "bot/Dockerfile": "FROM a\nCOPY bot/src /src\nCOPY shared/a.py /s/\n",
    "bot/src/main.py": "1",
    "shared/a.py": "1",
    "shared/b.py": "1",
    "app/x.ts": "1",
  });
  const app = commit("app only", {
    "app/x.ts": "2",
    "shared/b.py": "2",
    "bot/README.md": "x",
  });
  const release = commit("release", { "release.json": "{}" });

  test("commits that changed nothing the image reads are candidates, back to the build", () => {
    expect(candidates(run, release, inputs)).toEqual([release, app, built]);
    expect(sameInputs(run, built, release, inputs)).toBe(true);
  });

  test("a change to a file the image copies ends the line, and that build is not reused", () => {
    const changed = commit("shared a", { "shared/a.py": "2" });
    const later = commit("later", { "app/x.ts": "3" });
    expect(candidates(run, later, inputs)).toEqual([later, changed]);
    expect(sameInputs(run, built, later, inputs)).toBe(false);
  });

  test("a build of a commit that is not an ancestor is never reused", () => {
    run("checkout", "-q", "-b", "side", built);
    const side = commit("side", { "app/x.ts": "side" });
    run("checkout", "-q", "main");
    expect(sameInputs(run, side, release, inputs)).toBe(false);
    expect(sameInputs(run, "not-a-commit", release, inputs)).toBe(false);
  });
});

describe("whose build is reused", () => {
  // agent-crewai v1.2.16's provenance, as verified.
  const real = (): Verified => ({
    verificationResult: {
      statement: { predicateType: "https://slsa.dev/provenance/v1" },
      signature: {
        certificate: {
          sourceRepositoryRef: "refs/heads/main",
          sourceRepositoryDigest: "c1c2776f1f919b26354aa0c8d7794d012fb945b0",
          buildSignerURI:
            "https://github.com/CopilotKit/OpenBot/.github/workflows/images.yml@refs/heads/main",
        },
      },
      verifiedTimestamps: [{ timestamp: "2026-12-10T20:46:22-08:00" }],
    },
  });
  const day = new Date("2026-12-12T00:00:00Z");
  const check = (result: Verified, now = day) =>
    provenanceProblem(result, "CopilotKit/OpenBot", now, 7);
  const withCert = (
    cert: Partial<Verified["verificationResult"]["signature"]["certificate"]>,
  ) => {
    const result = real();
    Object.assign(result.verificationResult.signature.certificate, cert);
    return result;
  };

  test("main's images.yml build, a day old, is reused", () => {
    expect(check(real())).toBeNull();
    expect(
      check(withCert({ sourceRepositoryRef: "refs/heads/release/1.3" })),
    ).toBeNull();
  });

  test("a pull request's, a feature branch's or another workflow's build is not", () => {
    expect(
      check(withCert({ sourceRepositoryRef: "refs/heads/feature" })),
    ).toContain("refs/heads/feature");
    expect(
      check(
        withCert({ sourceRepositoryRef: "refs/heads/release/publish/1.3.0" }),
      ),
    ).not.toBeNull();
    expect(
      check(withCert({ sourceRepositoryRef: "refs/pull/1/merge" })),
    ).not.toBeNull();
    expect(
      check(
        withCert({
          buildSignerURI:
            "https://github.com/CopilotKit/OpenBot/.github/workflows/other.yml@refs/heads/main",
        }),
      ),
    ).not.toBeNull();
    expect(
      check(
        withCert({
          buildSignerURI:
            "https://github.com/someone/OpenBot/.github/workflows/images.yml@refs/heads/main",
        }),
      ),
    ).not.toBeNull();
  });

  test("a build past the age limit is built again, for its base image and packages", () => {
    expect(check(real(), new Date("2026-12-19T00:00:00Z"))).toContain(
      "past the 7-day limit",
    );
    const untimed = real();
    untimed.verificationResult.verifiedTimestamps = [];
    expect(check(untimed)).not.toBeNull();
  });
});

describe("the images workflow builds only what it cannot reuse", () => {
  type Job = {
    if?: string;
    needs?: string[];
    strategy?: { matrix: { image: string } };
  };
  const jobs = (
    Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/images.yml"), "utf8"),
    ) as { jobs: Record<string, Job> }
  ).jobs;
  // A job's `if:` as GitHub evaluates it: without a status function it is `success() && (...)`.
  const runs = (
    job: Job,
    needs: Record<string, { result: string; outputs?: Record<string, string> }>,
  ) => {
    let body = (job.if ?? "success()").trim();
    if (!/\b(success|failure|always|cancelled)\(\)/.test(body))
      body = `success() && (${body})`;
    const all = Object.values(needs).map((need) => need.result);
    const values = {
      always: true,
      cancelled: false,
      success: all.every((result) => result === "success"),
      failure: all.some((result) => result === "failure"),
    };
    const functions = new Map(
      Object.entries(values).map(([name, value]) => [
        name,
        {
          name,
          minArgs: 0,
          maxArgs: 0,
          call: () => new data.BooleanData(value),
        },
      ]),
    );
    const tree = new Parser(
      new Lexer(body).lex().tokens,
      ["needs", "inputs"],
      [...functions.values()],
    ).parse();
    const context = JSON.parse(
      JSON.stringify({
        needs: Object.fromEntries(
          Object.entries(needs).map(([id, need]) => [
            id,
            { outputs: {}, ...need },
          ]),
        ),
        inputs: {},
      }),
      data.reviver,
    ) as data.Dictionary;
    const value = new Evaluator(tree, context, functions).evaluate();
    return value.kind === data.Kind.Boolean
      ? (value as data.BooleanData).value
      : value.coerceString() !== "";
  };
  const ok = { result: "success" };
  const plan = (build: string) => ({ result: "success", outputs: { build } });

  test("the builds take their list from the plan, and are skipped when it is empty", () => {
    for (const name of ["component-images", "component-manifests"]) {
      expect(jobs[name].needs).toContain("reuse");
      expect(jobs[name].strategy?.matrix.image).toBe(
        `\${{ fromJSON(needs.reuse.outputs.build) }}`,
      );
      expect(
        runs(jobs[name], {
          components: ok,
          reuse: plan('["agent-mastra"]'),
          "component-images": ok,
        }),
      ).toBe(true);
      expect(
        runs(jobs[name], {
          components: ok,
          reuse: plan("[]"),
          "component-images": ok,
        }),
      ).toBe(false);
    }
  });

  test("the manifest is written when every image was reused or built, and never over a failed or missing build", () => {
    const base = { components: ok, "backend-images": ok };
    const skipped = { result: "skipped" };
    expect(
      runs(jobs.manifest, {
        ...base,
        reuse: plan("[]"),
        "component-images": skipped,
        "component-manifests": skipped,
      }),
    ).toBe(true);
    expect(
      runs(jobs.manifest, {
        ...base,
        reuse: plan('["a"]'),
        "component-images": ok,
        "component-manifests": ok,
      }),
    ).toBe(true);
    expect(
      runs(jobs.manifest, {
        ...base,
        reuse: plan('["a"]'),
        "component-images": skipped,
        "component-manifests": skipped,
      }),
    ).toBe(false);
    expect(
      runs(jobs.manifest, {
        ...base,
        reuse: plan('["a"]'),
        "component-images": { result: "failure" },
        "component-manifests": skipped,
      }),
    ).toBe(false);
    expect(
      runs(jobs.manifest, {
        ...base,
        reuse: { result: "failure" },
        "component-images": skipped,
        "component-manifests": skipped,
      }),
    ).toBe(false);
  });

  test("main builds its commit's images on every push, so a release finds them", () => {
    const commit = Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/commit-images.yml"), "utf8"),
    ) as {
      on: { push: { branches: string[] } };
      jobs: { images: { uses: string; with: Record<string, unknown> } };
    };
    expect(commit.on.push.branches).toEqual(["main"]);
    expect(commit.jobs.images.uses).toBe("$/.github/workflows/images.yml");
    expect(commit.jobs.images.with.tags).toBe("");
    expect(commit.jobs.images.with.latest).toBe(false);
  });
});
