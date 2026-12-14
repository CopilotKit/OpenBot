/**
 * Every request our workflows, actions and scripts send GitHub's API is one it takes: each workflow
 * dispatch, sent for real, and each REST call's method and path.
 *
 * For 1.2.17, Create release PR's "Freeze main for the release" dispatched Release freeze with
 * `action=on`, and GitHub answered HTTP 422 "Provided value 'on' for input 'action' not in the list
 * of allowed values": the workflow's `options: [on, off, ...]` read, to GitHub, as true and false
 * (scripts/github-yaml.ts). The freeze never started on its own. Its test read the workflow with
 * YAML 1.2, where `on` is "on", and matched the step's command text: it pinned our own request,
 * never GitHub's answer to it.
 *
 * So here each dispatch is sent by the real `gh`, through scripts/gh.sh as CI sends it, to a
 * stand-in that answers the way GitHub's API does from the workflow files in this tree, read the
 * way GitHub reads them (scripts/github-api-stand-in.ts): the release's own step, run as its job
 * runs it, and every other dispatch found in .github/ and scripts/. And every workflow's triggers
 * must read the same to GitHub as they do to us.
 */
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { type StandIn, startGitHubStandIn } from "./github-api-stand-in";
import { misreadByGitHub, triggersAsGitHub } from "./github-yaml";

// Each test starts gh processes (scripts/test-timeouts.test.ts): a loaded runner's spawns take
// longer than bun's 5 s.
setDefaultTimeout(60_000);

const ROOT = join(import.meta.dir, "..");
const REPOSITORY = "CopilotKit/OpenBot";
const WORKFLOWS = join(ROOT, ".github/workflows");

type Step = { name?: string; run?: string };
type Job = { steps?: Step[] };
type Workflow = { jobs?: Record<string, Job>; runs?: { steps?: Step[] } };

let scratch: string;
let standIn: StandIn;

beforeAll(() => {
  // The real gh is what is under test: without it, fail by name rather than pass on nothing.
  if (!Bun.which("gh"))
    throw new Error("gh is not installed: these tests send each call with it");
  scratch = mkdtempSync(join(tmpdir(), "github-requests-"));
  mkdirSync(join(scratch, "gh"));
  standIn = startGitHubStandIn(ROOT, REPOSITORY, join(scratch, "gh"));
});

afterAll(() => {
  standIn.stop();
  rmSync(scratch, { recursive: true, force: true });
});

/** Runs bash in the repository, the stand-in's gh environment added; async, so it can answer. */
async function bash(
  args: string[],
  env: Record<string, string>,
  stand: StandIn = standIn,
): Promise<{ code: number; out: string; err: string }> {
  const proc = Bun.spawn(["bash", ...args], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: scratch,
      // One try: a refusal is what is under test, and gh.sh never retries a 4xx anyway.
      GH_ATTEMPTS: "1",
      ...stand.env,
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, out, err };
}

function workflow(file: string): Workflow {
  return Bun.YAML.parse(
    readFileSync(join(WORKFLOWS, file), "utf8"),
  ) as Workflow;
}

/** Create release PR's step that starts the freeze, as its job runs it: `bash -e` on the text. */
function freezeStep(): string {
  const step = (workflow("release.yml").jobs?.create?.steps ?? []).find(
    (s) => s.name === "Freeze main for the release",
  );
  if (!step?.run)
    throw new Error("release.yml has no step 'Freeze main for the release'");
  const file = join(scratch, "freeze-step.sh");
  writeFileSync(file, step.run);
  return file;
}

describe("Create release PR starts the release freeze", () => {
  test("its step's dispatch is one GitHub takes, with the version", async () => {
    const before = standIn.requests.length;
    const run = await bash(["-e", freezeStep()], {
      GITHUB_REPOSITORY: REPOSITORY,
      VERSION: "v1.2.17",
    });
    expect(run.err).toBe("");
    expect(run.code).toBe(0);
    const sent = standIn.requests
      .slice(before)
      .filter((r) => r.method === "POST" && r.path.endsWith("/dispatches"));
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({
      ref: "main",
      inputs: { action: "on", version: "v1.2.17" },
    });
    expect(sent[0]?.status).toBe(200);
    expect(sent[0]?.authorization).toBe("token stand-in-token");
  });

  test("the stand-in refuses it as GitHub did for 1.2.17, against that release's workflow", async () => {
    // The tree as 1.2.17 had it: Release freeze's options unquoted.
    const old = join(scratch, "v1.2.17");
    cpSync(WORKFLOWS, join(old, ".github/workflows"), { recursive: true });
    const file = join(old, ".github/workflows/release-freeze.yml");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(
        /options: \["on", "off", sync, sweep, status\]/,
        "options: [on, off, sync, sweep, status]",
      ),
    );
    expect(readFileSync(file, "utf8")).toContain(
      "options: [on, off, sync, sweep, status]",
    );
    const then = startGitHubStandIn(old, REPOSITORY, join(scratch, "gh"));
    try {
      const run = await bash(
        ["-e", freezeStep()],
        { GITHUB_REPOSITORY: REPOSITORY, VERSION: "v1.2.17" },
        then,
      );
      expect(run.code).not.toBe(0);
      // The line 1.2.17's run logged, but for the host.
      expect(run.err).toContain(
        "could not create workflow dispatch event: HTTP 422: Provided value 'on' for input 'action' not in the list of allowed values",
      );
    } finally {
      then.stop();
    }
  });
});

// ---- Every dispatch in .github/ and scripts/ ----

type Word = { text: string; dynamic: boolean };

/** A shell command line split into words as bash would, quotes removed; `$` marks a word dynamic. */
function words(line: string): Word[] {
  const out: Word[] = [];
  let text = "";
  let dynamic = false;
  let started = false;
  let quote: "'" | '"' | undefined;
  for (let i = 0; i < line.length; i++) {
    const c = line[i] as string;
    if (quote) {
      if (c === quote) quote = undefined;
      else {
        if (c === "$" && quote === '"') dynamic = true;
        text += c;
      }
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      started = true;
    } else if (/\s/.test(c)) {
      if (started) out.push({ text, dynamic });
      text = "";
      dynamic = false;
      started = false;
    } else {
      if (c === "$") dynamic = true;
      text += c;
      started = true;
    }
  }
  if (started) out.push({ text, dynamic });
  return out;
}

type Dispatch = {
  where: string;
  file: string;
  ref?: Word;
  fields: { name: string; value: string; dynamic: boolean }[];
};

/** The dispatch a `gh workflow run` command line makes: its workflow, ref and -f fields. */
function fromCommand(where: string, line: string): Dispatch | undefined {
  const all = words(line);
  const at = all.findIndex(
    (w, i) => w.text === "workflow" && all[i + 1]?.text === "run",
  );
  const file = all[at + 2];
  if (at < 0 || !file) return undefined;
  const dispatch: Dispatch = { where, file: file.text, fields: [] };
  const rest = all.slice(at + 3);
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i] as Word;
    if ([";", "&&", "||", "|", "then"].includes(w.text)) break;
    const next = rest[i + 1];
    if (w.text === "--ref" && next) dispatch.ref = next;
    if (["-f", "-F", "--field", "--raw-field"].includes(w.text) && next) {
      const eq = next.text.indexOf("=");
      dispatch.fields.push({
        name: next.text.slice(0, eq),
        value: next.text.slice(eq + 1),
        dynamic: next.dynamic,
      });
    }
  }
  return dispatch;
}

function filesUnder(dir: string, pattern: RegExp): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "fixtures") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path, pattern));
    else if (pattern.test(name)) out.push(path);
  }
  return out;
}

/**
 * The rest of a TypeScript array literal from `start` to its closing `]`, one source text per
 * item: strings and templates kept whole (a `]` inside one does not end the array), spreads left
 * out, since what they add is worked out at run time.
 */
function arrayItems(text: string, start: number): string[] {
  const items: string[] = [];
  let item = "";
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i] as string;
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      let braces = 0;
      for (; j < text.length; j++) {
        const d = text[j];
        if (d === "\\") j++;
        else if (c === "`" && d === "$" && text[j + 1] === "{") braces++;
        else if (c === "`" && d === "}" && braces > 0) braces--;
        else if (d === c && braces === 0) break;
      }
      item += text.slice(i, j + 1);
      i = j;
    } else if (c === "[" || c === "(" || c === "{") {
      depth++;
      item += c;
    } else if ((c === "]" || c === ")" || c === "}") && depth > 0) {
      depth--;
      item += c;
    } else if (c === "]" || (c === "," && depth === 0)) {
      if (item.trim() && !item.trim().startsWith("..."))
        items.push(item.trim());
      item = "";
      if (c === "]") break;
    } else item += c;
  }
  return items;
}

/** A script's text as bash reads it: comments out, continuations joined. */
function shellLines(text: string): string[] {
  return text
    .replace(/\\\n\s*/g, " ")
    .split("\n")
    .filter((line) => !/^\s*#/.test(line));
}

/** Every `gh workflow run` in a workflow's or action's steps, a shell script, or a TS script. */
function dispatches(): Dispatch[] {
  const out: Dispatch[] = [];
  const add = (where: string, line: string) => {
    // The same dispatch made as one REST request ("Create a workflow dispatch event", what
    // `gh workflow run` sends after looking the workflow up): read as the `gh workflow run` it
    // equals, so the test below sends it too.
    // To this repository only: another repository's workflow (the server's) is not ours to send.
    const rest =
      /repos\/\$\{?REPOSITORY\}?\/actions\/workflows\/([\w.-]+\.ya?ml)\/dispatches/.test(
        line,
      ) && /-f\s+"?ref=/.test(line);
    if (rest) {
      const file = /actions\/workflows\/([\w.-]+\.ya?ml)\/dispatches/.exec(
        line,
      )?.[1];
      const ref = /-f\s+"?ref=("[^"]*"|[^"\s]+)"?/.exec(line)?.[1] ?? "main";
      const inputs = [
        ...line.matchAll(/-f\s+"?inputs\[([\w-]+)\]=([^"\s]*)"?/g),
      ].map((m) => `-f ${m[1]}="${m[2]}"`);
      line = `gh workflow run ${file} --ref ${ref} ${inputs.join(" ")}`;
    }
    if (!/\bworkflow run \S/.test(line)) return;
    const d = fromCommand(where, line);
    if (d) out.push(d);
  };
  for (const path of filesUnder(join(ROOT, ".github"), /\.ya?ml$/)) {
    const doc = Bun.YAML.parse(readFileSync(path, "utf8")) as Workflow | null;
    const steps = [
      ...Object.values(doc?.jobs ?? {}).flatMap((job) => job.steps ?? []),
      ...(doc?.runs?.steps ?? []),
    ];
    for (const step of steps)
      for (const line of shellLines(step.run ?? ""))
        add(relative(ROOT, path), line);
  }
  for (const path of filesUnder(join(ROOT, "scripts"), /\.sh$/))
    for (const line of shellLines(readFileSync(path, "utf8")))
      add(relative(ROOT, path), line);
  // TypeScript passes gh an argument list: ["workflow", "run", "guards.yml", "--ref", x, "-f", ...].
  for (const path of filesUnder(join(ROOT, "scripts"), /\.ts$/)) {
    if (/\.test\.ts$/.test(path)) continue;
    const text = readFileSync(path, "utf8");
    for (const match of text.matchAll(
      /"workflow",\s*"run",\s*"([\w.-]+\.ya?ml)"/g,
    )) {
      const items = arrayItems(text, (match.index ?? 0) + match[0].length).map(
        (item) =>
          /^"[^"]*"$/.test(item)
            ? `'${item.slice(1, -1)}'`
            : /^`[\s\S]*`$/.test(item)
              ? // A template's interpolation is worked out at run time: what precedes it stays.
                `"${(item.slice(1, -1).split("${")[0] ?? "") + (item.includes("${") ? "$x" : "")}"`
              : `"$${item.replace(/\W/g, "_")}"`,
      );
      add(
        relative(ROOT, path),
        `gh workflow run ${match[1]} ${items.join(" ")}`,
      );
    }
  }
  return out;
}

/** A value GitHub would take for an input whose value the call works out at run time. */
function sample(
  input: { type?: string; options?: unknown[] } | undefined,
): string {
  if (input?.type === "choice") return String(input.options?.[0] ?? "");
  if (input?.type === "boolean") return "true";
  return "sample";
}

describe("every dispatch in .github/ and scripts/ is one GitHub takes", () => {
  const found = dispatches();

  test("finds each workflow the release and CI dispatch", () => {
    // The list grows with the code; this only proves the search still finds what it must.
    // A new dispatch joins the test below by itself, so only those known today are named here.
    const files = new Set(found.map((d) => d.file));
    for (const file of [
      "release-freeze.yml",
      "desktop-macos-signing.yml",
      "desktop-signing.yml",
      "downloads-sync.yml",
      "stop-run.yml",
      "guards.yml",
    ])
      expect(files).toContain(file);
    expect(found.length).toBeGreaterThanOrEqual(9);
  });

  test("each one, sent by the real gh, is accepted", async () => {
    const refused: string[] = [];
    for (const d of found) {
      const declared = (
        triggersAsGitHub(readFileSync(join(WORKFLOWS, d.file), "utf8"))
          .workflow_dispatch as {
          inputs?: Record<string, { type?: string; options?: unknown[] }>;
        } | null
      )?.inputs;
      const fields = d.fields.flatMap((f) => [
        "-f",
        `${f.name}=${f.dynamic ? sample(declared?.[f.name]) : f.value}`,
      ]);
      const ref = d.ref && !d.ref.dynamic ? d.ref.text : "main";
      const run = await bash(
        [
          "scripts/gh.sh",
          "workflow",
          "run",
          d.file,
          "-R",
          REPOSITORY,
          "--ref",
          ref,
          ...fields,
        ],
        {},
      );
      if (run.code !== 0)
        refused.push(
          `${d.where}: gh workflow run ${d.file} ${fields.join(" ")}: ${run.err.trim()}`,
        );
    }
    expect(refused).toEqual([]);
  });

  test("a dispatch made through the REST API by hand goes to another repository's workflow, or is one the test above sends", () => {
    // Only what dispatches() finds is sent above. A raw `.../dispatches` call to this repository it
    // cannot read would be sent by nothing here, so it has to become a `gh workflow run`, or be
    // written the way dispatches() reads it (`-f ref=...` and `-f "inputs[name]=..."` on its line).
    const sent = new Set(found.map((d) => `${d.where}: ${d.file}`));
    const raw: string[] = [];
    for (const path of [
      ...filesUnder(join(ROOT, ".github"), /\.ya?ml$/),
      ...filesUnder(join(ROOT, "scripts"), /\.(sh|ts)$/).filter(
        (p) => !/\.test\.ts$/.test(p),
      ),
    ]) {
      for (const m of readFileSync(path, "utf8").matchAll(
        /repos\/([^/\s"']+\/[^/\s"']+|\$\{?\w+\}?)\/actions\/workflows\/[^/\s"']+\/dispatches/g,
      ))
        if (
          !/^\$\{?SERVER_REPOSITORY\}?$/.test(m[1] ?? "") &&
          !sent.has(
            `${relative(ROOT, path)}: ${/workflows\/([^/]+)\/dispatches/.exec(m[0])?.[1]}`,
          )
        )
          raw.push(`${relative(ROOT, path)}: ${m[0]}`);
    }
    expect(raw).toEqual([]);
  });
});

describe("GitHub reads every workflow's triggers as we wrote them", () => {
  test("no unquoted value in an `on:` block that GitHub reads as something else", () => {
    const misread = filesUnder(WORKFLOWS, /\.ya?ml$/).flatMap((path) =>
      misreadByGitHub(readFileSync(path, "utf8")).map(
        (m) =>
          `${relative(ROOT, path)}:${m.line}: ${m.written} reads as ${JSON.stringify(m.github)} to GitHub; quote it`,
      ),
    );
    expect(misread).toEqual([]);
  });

  test("the rule, on the values GitHub was seen to misread", () => {
    const on = (options: string) =>
      `on:\n  workflow_dispatch:\n    inputs:\n      a:\n        type: choice\n        options: ${options}\njobs: {}\n`;
    // The line 1.2.17 shipped, and what GitHub made of it.
    expect(
      misreadByGitHub(on("[on, off, sync]")).map((m) => [m.written, m.github]),
    ).toEqual([
      ["on", "true"],
      ["off", "false"],
    ]);
    expect(triggersAsGitHub(on("[on, off, sync]"))).toEqual({
      workflow_dispatch: {
        inputs: { a: { type: "choice", options: [true, false, "sync"] } },
      },
    });
    expect(misreadByGitHub(on('["on", "off", sync]'))).toEqual([]);
    // Probed: GitHub refused yes, On, 1_000 and 010, and took y. It refused 0x1F too, and took
    // 31, but YAML 1.2 reads 0x1F as 31 as well, so our own reading already agrees with it.
    expect(
      misreadByGitHub(on("[yes, On, 0x1F, 1_000, 010, y, n]")).map((m) => [
        m.written,
        m.github,
      ]),
    ).toEqual([
      ["yes", "true"],
      ["On", "true"],
      ["1_000", "1000"],
      ["010", "8"],
    ]);
    // The trigger key itself, and the jobs below it, are read as written.
    expect(
      misreadByGitHub("on: push\njobs:\n  a:\n    steps:\n      - id: on\n"),
    ).toEqual([]);
  });
});

// ---- Every REST call names a route GitHub has ----

/**
 * GitHub's REST routes, from Octokit's list (@octokit/plugin-rest-endpoint-methods, generated from
 * GitHub's own OpenAPI description, github/rest-api-description): "POST /repos/{owner}/{repo}/...".
 * Read as text: the package exports only its plugin.
 */
function routes(): { method: string; parts: string[] }[] {
  const file = join(
    ROOT,
    "node_modules/@octokit/plugin-rest-endpoint-methods/dist-src/generated/endpoints.js",
  );
  return [
    ...readFileSync(file, "utf8").matchAll(
      /"(GET|POST|PUT|PATCH|DELETE) (\/[^"]+)"/g,
    ),
  ].map((m) => ({
    method: m[1] as string,
    parts: (m[2] as string).split("/").filter(Boolean),
  }));
}

type Call = { where: string; method: string; path: string; line: string };

/**
 * A `gh api` command line's request: its method (gh's own default, GET, or POST once it sends a
 * field or a body, https://cli.github.com/manual/gh_api) and its path, with what the shell works
 * out at run time left as `$`.
 */
function apiCall(where: string, line: string): Call | undefined {
  const all = words(line);
  const at = all.findIndex((w) => w.text === "api");
  if (at < 0) return undefined;
  let method: string | undefined;
  let body = false;
  let path: Word | undefined;
  const takesValue = new Set([
    "-H",
    "--header",
    "-q",
    "--jq",
    "-t",
    "--template",
    "--cache",
    "--hostname",
    "-p",
    "--preview",
  ]);
  for (let i = at + 1; i < all.length; i++) {
    const w = all[i] as Word;
    if ([";", "&&", "||", "|", ")", "then", ">", "2>&1"].includes(w.text))
      break;
    if (w.text === "-X" || w.text === "--method") method = all[++i]?.text;
    else if (/^-X[A-Z]+$/.test(w.text)) method = w.text.slice(2);
    else if (
      ["-f", "-F", "--field", "--raw-field", "--input"].includes(w.text)
    ) {
      body = true;
      i++;
    } else if (takesValue.has(w.text)) i++;
    else if (w.text.startsWith("-")) continue;
    else if (!path) path = w;
  }
  if (!path) return undefined;
  return {
    where,
    method: (method ?? (body ? "POST" : "GET")).toUpperCase(),
    path: path.text,
    line: line.trim(),
  };
}

/**
 * A call's path with what the shell knows filled in: a variable the same script set to a plain
 * string (`repo="repos/$GITHUB_REPOSITORY"`), and a repository variable (`$GITHUB_REPOSITORY`,
 * `$REPOSITORY`, any `...REPOSITORY`) as the two parts, owner and name, it holds.
 */
function resolved(path: string, assigned: Map<string, string>): string {
  const start = /^\$\{?(\w+)\}?(?=\/)/.exec(path);
  const head = start ? assigned.get(start[1] as string) : undefined;
  const filled = head && start ? head + path.slice(start[0].length) : path;
  return filled.replace(/\$\{?\w*repository\w*\}?/gi, "$owner/$repo");
}

/** The plain `name="..."` assignments in a script, for `resolved`. */
function assignments(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.matchAll(/^\s*(\w+)="([^"`]*)"\s*$/gm))
    out.set(m[1] as string, m[2] as string);
  return out;
}

/** Whether a path, as the call writes it, is one of GitHub's routes for that method. */
function known(
  call: Call,
  table: { method: string; parts: string[] }[],
): boolean {
  const path =
    call.path.replace(/^https:\/\/api\.github\.com/, "").split("?")[0] ?? "";
  if (path === "graphql") return call.method === "POST";
  const parts = path.split("/").filter(Boolean);
  return table.some(
    (route) =>
      route.method === call.method &&
      route.parts.length === parts.length &&
      route.parts.every((part, i) => {
        const ours = parts[i] as string;
        // A placeholder takes anything; a part the shell works out may be any placeholder.
        if (/^\{\w+\}$/.test(part)) return true;
        return ours === part;
      }) &&
      // A part of ours worked out at run time must sit where GitHub has a placeholder, or be a
      // whole run-time path (a variable holding `owner/repo`, say) that the next check covers.
      parts.every(
        (ours, i) =>
          !ours.includes("$") || /^\{\w+\}$/.test(route.parts[i] ?? ""),
      ),
  );
}

describe("every REST call in .github/ and scripts/ names a route GitHub has", () => {
  const calls: Call[] = [];
  const add = (where: string, line: string, script: Map<string, string>) => {
    if (
      !/\bgh(?:\.sh"?|"?\s)?\s*api\s/.test(line) &&
      !/\$GH_SH"?\s+api\s/.test(line)
    )
      return;
    const call = apiCall(where, line);
    if (call) calls.push({ ...call, path: resolved(call.path, script) });
  };
  for (const path of filesUnder(join(ROOT, ".github"), /\.ya?ml$/)) {
    const doc = Bun.YAML.parse(readFileSync(path, "utf8")) as Workflow | null;
    const steps = [
      ...Object.values(doc?.jobs ?? {}).flatMap((job) => job.steps ?? []),
      ...(doc?.runs?.steps ?? []),
    ];
    for (const step of steps) {
      const script = assignments(step.run ?? "");
      for (const line of shellLines(step.run ?? ""))
        add(relative(ROOT, path), line, script);
    }
  }
  for (const path of filesUnder(join(ROOT, "scripts"), /\.sh$/)) {
    const text = readFileSync(path, "utf8");
    const script = assignments(text);
    for (const line of shellLines(text))
      add(relative(ROOT, path), line, script);
  }

  test("finds the calls the release makes", () => {
    const paths = calls.map((c) => `${c.method} ${c.path}`);
    // Create release PR cuts the release branch.
    expect(paths).toContain("POST repos/$owner/$repo/git/refs");
    expect(calls.length).toBeGreaterThanOrEqual(15);
  });

  test("a call to a route GitHub doesn't have is caught", () => {
    const table = routes();
    const call = (method: string, path: string) =>
      known(
        { where: "", line: "", method, path: resolved(path, new Map()) },
        table,
      );
    expect(call("POST", "repos/$GITHUB_REPOSITORY/git/refs")).toBe(true);
    expect(
      call(
        "POST",
        "repos/$GITHUB_REPOSITORY/actions/workflows/x.yml/dispatches",
      ),
    ).toBe(true);
    // A wrong method, a misspelt part, and a missing part are each refused.
    expect(
      call(
        "GET",
        "repos/$GITHUB_REPOSITORY/actions/workflows/x.yml/dispatches",
      ),
    ).toBe(false);
    expect(call("POST", "repos/$GITHUB_REPOSITORY/git/ref")).toBe(false);
    expect(call("POST", "repos/$GITHUB_REPOSITORY/actions/runs/cancel")).toBe(
      false,
    );
  });

  test("each one's method and path is a route in GitHub's REST API", () => {
    const table = routes();
    expect(table.length).toBeGreaterThan(1000);
    const unknown = calls
      // A path held whole in a variable is checked where the variable is built, not here.
      .filter((c) => !/^\$\{?\w+(\[@\])?\}?$/.test(c.path))
      .filter((c) => !known(c, table))
      .map((c) => `${c.where}: ${c.method} ${c.path}  (${c.line})`);
    expect(unknown).toEqual([]);
  });
});
