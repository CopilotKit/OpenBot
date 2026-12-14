/**
 * A stand-in for GitHub's REST API, on loopback, that the real `gh` CLI talks to: a step's own
 * command runs unchanged, and the stand-in answers it the way GitHub does, refusals included.
 *
 * `gh` sends a host called `github.localhost` to http://api.github.localhost/ (its local-development
 * host), and Go's HTTP client sends any http:// request through HTTP_PROXY. So `ghEnv()` points
 * GH_HOST at that host and HTTP_PROXY at this server, which receives every request gh makes with its
 * method, path, token and body, as GitHub would.
 *
 * What it answers, from the workflow files of the tree it is given:
 * - GET /repos/{owner}/{repo}/actions/workflows/{file}: "Get a workflow", or 404.
 * - POST /repos/{owner}/{repo}/actions/workflows/{id or file}/dispatches: "Create a workflow
 *   dispatch event" (https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event,
 *   read 11 December 2026): `ref` is required, `inputs` has at most 25 properties, and the inputs
 *   are checked against the workflow's `workflow_dispatch` inputs as GitHub reads them
 *   (scripts/github-yaml.ts). The refusals are GitHub's own, each seen from api.github.com on 11
 *   December 2026 (HTTP 422, `{"message", "documentation_url", "status": "422"}`):
 *     Unexpected inputs provided: ["nope", "other"]
 *     Required input 'action' not provided
 *     Provided value 'on' for input 'action' not in the list of allowed values
 *     Invalid request.\n\n"ref" wasn't supplied.
 *   and, quoted from a sweep's log (scripts/guards-sweep-calls.test.ts):
 *     Workflow does not have 'workflow_dispatch' trigger
 *   More than 25 inputs is refused with a wording of the stand-in's own (the docs give the limit,
 *   not the message). A dispatch it takes answers 200 with the run's id and URLs when gh asks for them
 *   (`return_run_details`, which gh 2.105 sends), and 204 otherwise.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { asGitHubString, triggersAsGitHub } from "./github-yaml";

export type Recorded = {
  method: string;
  path: string;
  authorization: string | null;
  body: unknown;
  status: number;
  answer: unknown;
};

type Input = {
  type?: string;
  required?: unknown;
  default?: unknown;
  options?: unknown[];
};

const DOCS =
  "https://docs.github.com/rest/actions/workflows#create-a-workflow-dispatch-event";

function refuse(message: string) {
  return {
    status: 422,
    answer: { message, documentation_url: DOCS, status: "422" },
  };
}

/** The workflow's id: any stable number, as GitHub gives each workflow one. */
function workflowId(file: string): number {
  let hash = 0;
  for (const char of file)
    hash = (hash * 31 + char.charCodeAt(0)) % 1_000_000_000;
  return 100_000_000 + hash;
}

/** GitHub's answer to a dispatch of `file` with `body`, from the workflow file in `root`. */
export function answerDispatch(
  root: string,
  repository: string,
  file: string,
  body: {
    ref?: unknown;
    inputs?: Record<string, unknown>;
    return_run_details?: unknown;
  },
): { status: number; answer: unknown } {
  if (typeof body.ref !== "string" || body.ref === "")
    return refuse('Invalid request.\n\n"ref" wasn\'t supplied.');
  const inputs = body.inputs ?? {};
  if (Object.keys(inputs).length > 25)
    return refuse("Invalid request.\n\nNo more than 25 inputs are allowed.");
  const triggers = triggersAsGitHub(
    readFileSync(join(root, ".github/workflows", file), "utf8"),
  );
  if (!("workflow_dispatch" in triggers))
    return refuse("Workflow does not have 'workflow_dispatch' trigger");
  const declared = ((
    triggers.workflow_dispatch as { inputs?: Record<string, Input> } | null
  )?.inputs ?? {}) as Record<string, Input>;
  const unexpected = Object.keys(inputs).filter((name) => !(name in declared));
  if (unexpected.length > 0)
    return refuse(
      `Unexpected inputs provided: [${unexpected.map((name) => JSON.stringify(name)).join(", ")}]`,
    );
  for (const [name, input] of Object.entries(declared)) {
    const given = inputs[name];
    if (given === undefined) {
      if (input.required === true && input.default === undefined)
        return refuse(`Required input '${name}' not provided`);
      continue;
    }
    const allowed =
      input.type === "choice"
        ? (input.options ?? []).map(asGitHubString)
        : input.type === "boolean"
          ? ["true", "false"]
          : undefined;
    if (allowed && !allowed.includes(String(given)))
      return refuse(
        `Provided value '${String(given)}' for input '${name}' not in the list of allowed values`,
      );
  }
  if (body.return_run_details !== true) return { status: 204, answer: null };
  const id = 40_000_000_000 + Math.floor(Math.random() * 1_000_000);
  return {
    status: 200,
    answer: {
      workflow_run_id: id,
      run_url: `https://api.github.com/repos/${repository}/actions/runs/${id}`,
      html_url: `https://github.com/${repository}/actions/runs/${id}`,
    },
  };
}

export type StandIn = {
  port: number;
  requests: Recorded[];
  /** The environment that sends the real gh here. */
  env: Record<string, string>;
  stop(): void;
};

/** Serves `root`'s workflows as `repository`'s, for the real gh, on 127.0.0.1. */
export function startGitHubStandIn(
  root: string,
  repository: string,
  configDir: string,
): StandIn {
  const requests: Recorded[] = [];
  /** The ids this stand-in has given out, so gh can dispatch by id as it does on GitHub. */
  const known = new Map<number, string>();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const text = await request.text();
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
      const prefix = `/repos/${repository}/actions/workflows/`;
      let result: { status: number; answer: unknown } = {
        status: 404,
        answer: {
          message: "Not Found",
          documentation_url: "https://docs.github.com/rest",
          status: "404",
        },
      };
      if (url.pathname.startsWith(prefix)) {
        const [target, action] = url.pathname.slice(prefix.length).split("/");
        const file =
          [target ?? ""].find((name) =>
            existsSync(join(root, ".github/workflows", name)),
          ) ??
          (target && /^\d+$/.test(target)
            ? known.get(Number(target))
            : undefined);
        if (file && request.method === "GET" && action === undefined) {
          known.set(workflowId(file), file);
          result = {
            status: 200,
            answer: {
              id: workflowId(file),
              name: file,
              path: `.github/workflows/${file}`,
              state: "active",
            },
          };
        } else if (
          file &&
          request.method === "POST" &&
          action === "dispatches"
        ) {
          result = answerDispatch(root, repository, file, body ?? {});
        }
      }
      requests.push({
        method: request.method,
        path: url.pathname,
        authorization: request.headers.get("authorization"),
        body,
        status: result.status,
        answer: result.answer,
      });
      return result.status === 204
        ? new Response(null, { status: 204 })
        : Response.json(result.answer, { status: result.status });
    },
  });
  const proxy = `http://127.0.0.1:${server.port}`;
  return {
    port: server.port ?? 0,
    requests,
    env: {
      GH_HOST: "github.localhost",
      GH_TOKEN: "stand-in-token",
      GH_CONFIG_DIR: configDir,
      GH_PROMPT_DISABLED: "1",
      GH_NO_UPDATE_NOTIFIER: "1",
      HTTP_PROXY: proxy,
      http_proxy: proxy,
      NO_PROXY: "",
      no_proxy: "",
    },
    stop: () => server.stop(true),
  };
}
