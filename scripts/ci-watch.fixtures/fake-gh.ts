/**
 * `gh api` for scripts/ci-watch-requests.test.ts: answers each request CI watch makes the way
 * GitHub's REST API does, from recorded runs and the issues the test gives it, and writes every
 * request to a log so the test can count them. With `fail` set it answers every request as a rate
 * limit does: a message on stderr and exit code 1.
 *
 * Env: FAKE_GH_WORLD (a JSON file: { runs: Recorded[], issues: Issue-with-labels[], fail?: true })
 * and FAKE_GH_LOG (the file each request is appended to, one JSON array of arguments per line).
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

type World = {
  runs: { run: { id: number }; jobs: unknown[] }[];
  issues: { number: number; title: string; state: string; labels: string[] }[];
  fail?: boolean;
  pulls?: { number: number }[];
};

const args = process.argv.slice(3); // bun, this file, "api", then gh api's own arguments
appendFileSync(process.env.FAKE_GH_LOG ?? "", `${JSON.stringify(args)}\n`);
const world = JSON.parse(
  readFileSync(process.env.FAKE_GH_WORLD ?? "", "utf8"),
) as World;
if (world.fail) {
  console.error(
    "gh: API rate limit exceeded for installation ID 1. (HTTP 403)",
  );
  process.exit(1);
}

// `gh api graphql --input -`: the query of a sweep's tick (scripts/ci-tick.ts), answered as GitHub's
// GraphQL API answers it: each check suite by its node id (a run's `check_suite_node_id`), its check
// runs with no `created_at` and no attempt of their own, conclusions upper-cased. An id GitHub cannot
// resolve is an error, which `gh` reports on stderr with exit 1.
if (args[0] === "graphql") {
  const { query, variables } = JSON.parse(await Bun.stdin.text()) as {
    query: string;
    variables: { ids: string[] };
  };
  type FakeJob = {
    id: number;
    name: string;
    conclusion: string | null;
    started_at: string | null;
    completed_at: string | null;
    annotations?: { title: string | null; message: string }[];
  };
  const nodes = variables.ids.map((id) => {
    const found = world.runs.find(
      (r) =>
        (r.run as { check_suite_node_id?: string }).check_suite_node_id === id,
    );
    if (!found) {
      console.error(
        `gh: Could not resolve to a node with the global id of '${id}'.`,
      );
      process.exit(1);
    }
    const jobs = found.jobs as FakeJob[];
    return {
      id,
      checkRuns: {
        totalCount: jobs.length,
        pageInfo: { hasNextPage: jobs.length > 100 },
        nodes: jobs.slice(0, 100).map((job) =>
          query.includes("annotations")
            ? {
                databaseId: job.id,
                name: job.name,
                annotations: { nodes: (job.annotations ?? []).slice(0, 50) },
              }
            : {
                databaseId: job.id,
                name: job.name,
                conclusion: job.conclusion
                  ? job.conclusion.toUpperCase()
                  : null,
                startedAt: job.started_at,
                completedAt: job.completed_at,
              },
        ),
      },
    };
  });
  console.log(JSON.stringify({ data: { nodes } }));
  process.exit(0);
}

const path = args.find((a) => a.startsWith("repos/")) ?? "";
const methodAt = args.indexOf("--method");
const method = methodAt >= 0 ? args[methodAt + 1] : "GET";
const url = new URL(`https://api.github.com/${path}`);
const answer = (value: unknown) => {
  console.log(JSON.stringify(value));
  process.exit(0);
};

if (method === "GET") {
  const run = /\/actions\/runs\/(\d+)(\/jobs)?$/.exec(url.pathname);
  if (run) {
    const found = world.runs.find((r) => r.run.id === Number(run[1]));
    if (!found) {
      console.error("gh: Not Found (HTTP 404)");
      process.exit(1);
    }
    if (!run[2]) answer(found.run);
    const page = Number(url.searchParams.get("page") ?? "1");
    answer({ jobs: page === 1 ? found.jobs : [] });
  }
  if (/\/actions\/workflows\/\d+\/runs$/.test(url.pathname)) {
    const sha = url.searchParams.get("head_sha");
    const status = url.searchParams.get("status");
    const listed = world.runs
      .map((r) => r.run as { head_sha?: string; conclusion?: string })
      .filter((r) => !sha || r.head_sha === sha)
      .filter(
        (r) => !status || status === "completed" || r.conclusion === status,
      );
    answer({ total_count: listed.length, workflow_runs: listed });
  }
  // The pull requests a commit is the head of, and a pull request's comments: none written yet.
  if (/\/commits\/[0-9a-f]+\/pulls$/.test(url.pathname))
    answer(world.pulls ?? []);
  if (/\/issues\/\d+\/comments$/.test(url.pathname))
    answer(args.includes("--slurp") ? [[]] : []);
  if (url.pathname.endsWith("/issues")) {
    const label = url.searchParams.get("labels");
    const state = url.searchParams.get("state") ?? "open";
    const issues = world.issues
      .filter((i) => !label || i.labels.includes(label))
      .filter((i) => state === "all" || i.state === state)
      .map(({ labels, ...issue }) => ({
        ...issue,
        labels: labels.map((name) => ({ name })),
      }));
    // --paginate --slurp: one array per page.
    answer(args.includes("--slurp") ? [issues] : issues);
  }
} else if (method === "PATCH" && /\/issues\/\d+$/.test(url.pathname)) {
  // As GitHub does: the issue keeps what it was given (its body, its state), for the next request.
  const number = Number(/(\d+)$/.exec(url.pathname)?.[1]);
  const issue = world.issues.find((i) => i.number === number) as
    | Record<string, unknown>
    | undefined;
  if (issue) {
    for (let i = 0; i < args.length; i++)
      if (args[i] === "-f" || args[i] === "--raw-field") {
        const [key, ...value] = (args[i + 1] ?? "").split("=");
        if (key) issue[key] = value.join("=");
      }
    writeFileSync(process.env.FAKE_GH_WORLD ?? "", JSON.stringify(world));
  }
  answer({});
} else if (method === "POST" && url.pathname.endsWith("/issues")) {
  // As GitHub does: a new number each time, and the issue is there for the next request.
  const fields: Record<string, string> = {};
  const labels: string[] = [];
  for (let i = 0; i < args.length; i++)
    if (args[i] === "-f" || args[i] === "--raw-field") {
      const [key, ...value] = (args[i + 1] ?? "").split("=");
      if (key === "labels[]") labels.push(value.join("="));
      else if (key) fields[key] = value.join("=");
    }
  const created = {
    number: 90_000 + world.issues.length,
    title: fields.title ?? "",
    state: "open",
    body: fields.body,
    labels,
  };
  world.issues.push(created);
  writeFileSync(process.env.FAKE_GH_WORLD ?? "", JSON.stringify(world));
  answer({
    number: created.number,
    title: created.title,
    state: created.state,
    body: created.body,
  });
} else {
  answer({});
}
console.error(`gh: no route for ${method} ${path} (HTTP 404)`);
process.exit(1);
