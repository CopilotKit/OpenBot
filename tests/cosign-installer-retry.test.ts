/**
 * sigstore/cosign-installer downloads cosign with `curl --retry 3 -fsSL`, and curl's plain --retry
 * counts only a few failures as transient. github.com's release downloads have answered HTTP 618,
 * which curl gives up on at once, and the job fails. Every installer step here is therefore given a
 * curl config file ($CURL_HOME/.curlrc), written by the step before it, that adds
 * --retry-all-errors. This holds each installer step to that, and runs the step's own script and
 * the installer's own curl command against a server that answers 618 before it succeeds.
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

// One retry waits the config's fixed 10 s delay.
setDefaultTimeout(60_000);

const ROOT = join(import.meta.dir, "..");
const WORKFLOWS = join(ROOT, ".github/workflows");
const STEP_NAME = "Retry the cosign installer's downloads on any error";
// biome-ignore lint/suspicious/noTemplateCurlyInString: the workflow's own expression, unexpanded.
const RUNNER_TEMP = "${{ runner.temp }}";
const CURL_HOME = `${RUNNER_TEMP}/cosign-curl`;

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
};
type Workflow = { jobs?: Record<string, { steps?: Step[] }> };

/** Every installer step in every workflow, with the step before it. */
function installerSteps() {
  const found: { where: string; step: Step; before?: Step }[] = [];
  // ci-reads: .github/workflows/**
  for (const file of readdirSync(WORKFLOWS).filter((name) =>
    /\.ya?ml$/.test(name),
  )) {
    const parsed = Bun.YAML.parse(
      readFileSync(join(WORKFLOWS, file), "utf8"),
    ) as Workflow;
    for (const [job, { steps = [] }] of Object.entries(parsed.jobs ?? {}))
      steps.forEach((step, index) => {
        if (step.uses?.startsWith("sigstore/cosign-installer@"))
          found.push({
            where: `${file} ${job}`,
            step,
            before: steps[index - 1],
          });
      });
  }
  return found;
}

describe("the cosign installer's downloads", () => {
  const steps = installerSteps();

  test("every installer step reads the .curlrc the step before it writes", () => {
    expect(steps.length).toBeGreaterThan(0);
    for (const { where, step, before } of steps) {
      expect({ where, name: before?.name }).toEqual({ where, name: STEP_NAME });
      expect({ where, home: step.env?.CURL_HOME }).toEqual({
        where,
        home: CURL_HOME,
      });
    }
  });

  const work = mkdtempSync(join(tmpdir(), "cosign-curlrc-"));
  let server: Server | undefined;
  afterAll(() => {
    server?.close();
    rmSync(work, { recursive: true, force: true });
  });

  /** Serves 618 for the first `failures` requests, then the file; counts the requests. */
  async function flaky(failures: number) {
    const state = { requests: 0 };
    server?.close();
    server = createServer((_request, response) => {
      state.requests += 1;
      if (state.requests <= failures) {
        response.writeHead(618);
        response.end();
        return;
      }
      response.writeHead(200);
      response.end("cosign\n");
    });
    await new Promise<void>((resolve) =>
      server!.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    return {
      state,
      url: `http://127.0.0.1:${address.port}/cosign-linux-amd64`,
    };
  }

  /**
   * The installer's own download command, as sigstore/cosign-installer v4.1.2 runs it. Its exit
   * code. Run without blocking: the server answering it is in this process.
   */
  async function installerCurl(url: string, curlHome?: string) {
    // An empty home, so no ~/.curlrc of whoever runs the test is read.
    const home = mkdtempSync(join(work, "home-"));
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "",
      HOME: home,
    };
    if (curlHome) env.CURL_HOME = curlHome;
    const curl = Bun.spawn(
      ["curl", "--retry", "3", "-fsSL", url, "-o", join(work, "cosign")],
      { env, stdout: "ignore", stderr: "ignore" },
    );
    return await curl.exited;
  }

  test("an HTTP 618 fails the installer's curl at once without the .curlrc", async () => {
    const { state, url } = await flaky(1);
    expect(await installerCurl(url)).toBe(22);
    expect(state.requests).toBe(1);
  });

  test("with the .curlrc the step writes, the same curl retries the 618 and succeeds", async () => {
    // Every step writes the same file (the test below), so the first one stands for them all.
    const [{ before, step }] = steps;
    const runnerTemp = join(work, "runner-temp");
    const written = spawnSync("bash", ["-eo", "pipefail", "-c", before!.run!], {
      env: { PATH: process.env.PATH ?? "", RUNNER_TEMP: runnerTemp },
    });
    expect(written.status).toBe(0);
    const curlHome = step.env!.CURL_HOME!.replace(RUNNER_TEMP, runnerTemp);
    const { state, url } = await flaky(1);
    const status = await installerCurl(url, curlHome);
    expect({ status, requests: state.requests }).toEqual({
      status: 0,
      requests: 2,
    });
    expect(readFileSync(join(work, "cosign"), "utf8")).toBe("cosign\n");
  });

  test("every step writes the same file", () => {
    expect(new Set(steps.map(({ before }) => before?.run)).size).toBe(1);
  });
});
