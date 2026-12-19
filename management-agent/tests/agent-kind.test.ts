/**
 * The management agent end to end, on a real cluster: the `openbot-agent` chart installs the
 * agent image and Flux, the agent talks to a real HTTPS management service over mutual TLS (a test
 * CA, the contract's strict schemas, Ed25519-signed commands), and moves a real openbot-bundle
 * between two real release builds:
 *
 *  1. first install from an empty namespace, of a build whose image does not exist: Flux fails it,
 *     recovery-required; a person clears it and the desired version moves to the real first
 *     build; the agent waits for the window, then installs that build (no backup: nothing was ever
 *     accepted, so there is no data yet) and /release reports it;
 *     Every chart is signed with a test cosign key the agent's chart is given (product.verify), and
 *     Flux verifies each one before Helm reads it;
 *  2. a new desired version outside the maintenance window waits, with Flux left where it was;
 *     inside it, a copy of that release that is unsigned, then one signed with another key, is
 *     refused before anything is touched: no backup, no quiescing, Flux left on the accepted chart,
 *     and the heartbeat says why;
 *  2b. inside the window, the agent first moves its own release to the release's openbot-agent
 *     chart (signed, pulled and verified by Flux, upgraded by its Job with the person's values
 *     kept), from a "previous" chart whose collector strips token usage's labels; the new collector
 *     then sends a token point with every label the management service needs to keep it;
 *  3. inside the window: a backup Job (backup.kind=command, pg_dump of the bundle's real
 *     PostgreSQL, verified with pg_restore) that finishes before Flux is pinned to the new chart
 *     digest, then verification through /release. A release without downtime is never stopped:
 *     the server's Service has a ready endpoint at every moment of the upgrade, backup and
 *     migration included; one that declares downtime is quiesced first;
 *  4. a signed rollback is refused because the release's policy says restore-backup;
 *  5. a release whose image does not exist: backup, Flux fails the upgrade, recovery-required;
 *     then, as a person recovers (journal.json removed, the desired version set back to the
 *     accepted release), the agent pins Flux back to the accepted chart, restarts every workload
 *     of the release so none keeps the old database server's address, and verifies it.
 *
 * Opt-in, because it needs a cluster it may write to and the release builds. On a kind cluster
 * with a plain-HTTP registry on the kind network:
 *
 *   OPENBOT_AGENT_E2E_KUBECONFIG=~/.kube/config      cluster to use (namespaces openbot-system, openbot)
 *   OPENBOT_AGENT_E2E_CHART=/path/to/charts/openbot-agent
 *   OPENBOT_AGENT_E2E_IMAGE=openbot-management-agent:e2e   loaded into the cluster
 *   OPENBOT_AGENT_E2E_RELEASES=/path    with <version>/openbot-bundle-*.tgz and <version>.json manifests
 *   OPENBOT_AGENT_E2E_FROM=v1.1.0  OPENBOT_AGENT_E2E_TO=v1.1.1-rc.1
 *   OPENBOT_AGENT_E2E_PUSH=localhost:5001     registry as this machine reaches it
 *   OPENBOT_AGENT_E2E_PULL=kind-registry:5000 the same registry as the cluster reaches it
 *   OPENBOT_AGENT_E2E_HOST=172.18.0.1         this machine as the cluster reaches it
 *   OPENBOT_AGENT_E2E_VALUES=/path/values.yaml  the bundle's own values (licence etc.), never committed
 *   OPENBOT_AGENT_E2E_TEST_MS=900000    each test's deadline, below the limit of what runs this file
 *   OPENBOT_AGENT_E2E_OTLP_OUT=/path    optional: where the new collector's analytics exports go,
 *                                       unzipped, for the management service's own ingest check
 *
 * cosign must be on the PATH: the test signs the charts it pushes.
 */
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type DesiredState,
  releaseManifestDigest,
} from "../../shared/management-contract";
import { atTestEnd, waitUntil } from "../../tests/support/wait-until";
import {
  FakeManagementService,
  makePki,
  type TestPki,
} from "./fake-management-service";

const env = process.env;
const kubeconfig = env.OPENBOT_AGENT_E2E_KUBECONFIG;
/**
 * Each test's own deadline, which whoever runs this file sets below the limit of whatever runs it, so
 * a test that hangs fails under its own name rather than the whole run being stopped around it. On
 * CI on 2026-12-12 the last test waited out its 30-minute `until` past the CI step's 40 minutes, and
 * the log named no test. A file's setDefaultTimeout wins over `bun test --timeout`, so it is read
 * here; required when the test is switched on.
 *
 *   OPENBOT_AGENT_E2E_TEST_MS=900000
 */
const TEST_DEADLINE_MS = Number(env.OPENBOT_AGENT_E2E_TEST_MS);
if (kubeconfig && !(TEST_DEADLINE_MS > 0))
  throw new Error(
    "OPENBOT_AGENT_E2E_TEST_MS must be each test's deadline in milliseconds, below the limit of what runs this file",
  );
setDefaultTimeout(TEST_DEADLINE_MS > 0 ? TEST_DEADLINE_MS : 5_000);
const installId = "0b7f4f2e-3a49-4f61-9d2c-6c1d5a7e8f90";
const SYSTEM = "openbot-system";
const PRODUCT = "openbot";

function sh(command: string, args: string[], input?: string) {
  return execFileSync(command, args, {
    encoding: "utf8",
    input,
    env: { ...env, KUBECONFIG: kubeconfig },
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}
const kubectl = (...args: string[]) => sh("kubectl", args);
async function shAsync(command: string, args: string[]) {
  const child = Bun.spawn([command, ...args], {
    env: { ...env, KUBECONFIG: kubeconfig },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0)
    throw new Error(`${command} ${args.join(" ")} failed: ${stderr}`);
  return stdout;
}
const json = <T>(...args: string[]) =>
  JSON.parse(kubectl(...args, "-o", "json")) as T;

/** An outcome a wait can never turn into the one it waits for: `until` stops on it at once. */
class Settled extends Error {}

/**
 * Waits for `check` to hold, asked every 5 seconds. A check that throws (a read of the cluster that
 * failed, say) is asked again, unless it throws `Settled`: then the wait stops at once with why. A
 * wait that never holds gives up at nine tenths of the test's own deadline (TEST_DEADLINE_MS above:
 * a cluster's rollout is minutes, not the shared wait's one), and says what it waited for and the
 * check's last error.
 */
function until<T>(
  what: string,
  check: () => T | undefined | false | Promise<T | undefined | false>,
) {
  let last: unknown;
  return waitUntil(
    async () => {
      try {
        return await check();
      } catch (error) {
        if (error instanceof Settled)
          throw new Error(`stopped waiting for ${what}: ${error.message}`);
        last = error;
        return undefined;
      }
    },
    () => `${what}${last ? ` (the last check threw: ${last})` : ""}`,
    { every: 5_000, within: TEST_DEADLINE_MS * 0.9 },
  );
}

/**
 * For a wait on `version` being installed: throws `Settled` once the agent has journaled that
 * version as recovery-required, which only a person clears. Without it the wait ran on for its
 * whole limit (found on CI 2026-12-12: 22 minutes, past the step's own, so the run ended with no
 * test named and no reason given).
 */
function notFailed(version: string) {
  const entry = agentJournal();
  if (entry.toVersion === version && entry.phase === "recovery-required")
    throw new Settled(
      `the agent journaled ${version} as recovery-required: ${entry.error ?? "no reason given"}`,
    );
}

interface Build {
  version: string;
  manifest: string;
  digest: string;
}

/** The test's chart-signing keys, made in beforeAll: the one the agent trusts, and another. */
const keys = { directory: "", password: "openbot-agent-e2e" };
const keyFile = (name: "trusted" | "other", ext: "key" | "pub") =>
  join(keys.directory, `${name}.${ext}`);
/** Signs a pushed chart by its digest, as the release does: a cosign key, nothing in a public log. */
function sign(
  digest: string,
  key: "trusted" | "other",
  repository = "openbot-bundle",
) {
  execFileSync(
    "cosign",
    [
      "sign",
      "--yes",
      "--key",
      keyFile(key, "key"),
      "--tlog-upload=false",
      "--allow-http-registry=true",
      `${env.OPENBOT_AGENT_E2E_PUSH}/charts/${repository}@${digest}`,
    ],
    {
      env: { ...env, COSIGN_PASSWORD: keys.password },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
}

/** Pushes a build's bundle chart, signed with the trusted key unless `signedWith` says otherwise. */
function push(
  version: string,
  releases = env.OPENBOT_AGENT_E2E_RELEASES ?? "",
  signedWith: "trusted" | "other" | "nothing" = "trusted",
): Build {
  const directory = join(releases, version);
  const chart = readdirSync(directory).find(
    (file) => file.startsWith("openbot-bundle-") && file.endsWith(".tgz"),
  );
  if (!chart) throw new Error(`no bundle chart in ${directory}`);
  // helm push names the digest on stderr.
  const pushed = spawnSync(
    "helm",
    [
      "push",
      join(directory, chart),
      `oci://${env.OPENBOT_AGENT_E2E_PUSH}/charts`,
      "--plain-http",
    ],
    { encoding: "utf8" },
  );
  if (pushed.status !== 0)
    throw new Error(`helm push failed: ${pushed.stderr}`);
  const output = `${pushed.stdout}${pushed.stderr}`;
  const digest = output.match(/Digest:\s*(sha256:[0-9a-f]{64})/)?.[1];
  if (!digest) throw new Error(`helm push printed no digest: ${output}`);
  if (signedWith !== "nothing") sign(digest, signedWith);
  return {
    version,
    manifest: readFileSync(join(releases, `${version}.json`), "utf8"),
    digest,
  };
}

/** The image digest every broken build names, which no registry has. */
const MISSING_IMAGE = `sha256:${"0123456789abcdef".repeat(4)}`;

/**
 * A release whose image does not exist: `build`'s bundle under another chart version (so another
 * chart digest), and a manifest that names an image digest no registry has. `edit` adjusts the
 * manifest further (its upgrade path, say).
 */
function brokenBuild(
  build: Build,
  directory: string,
  edit: (manifest: {
    upgrade: { fromVersions: string[] };
    compatibility: { database: { from: string[]; to: string } };
  }) => void = () => {},
): Build {
  return repackaged(build, directory, "broken", true, edit);
}

/**
 * `build`'s bundle under another chart version (so another chart digest) and a manifest of that
 * version, its images left as they are: the same release, pushed unsigned or signed with a key the
 * agent does not trust.
 */
function unsignedBuild(
  build: Build,
  directory: string,
  signedWith: "other" | "nothing",
): Build {
  return repackaged(
    build,
    directory,
    signedWith === "nothing" ? "unsigned" : "otherkey",
    false,
    () => {},
    signedWith,
  );
}

/**
 * How long a broken build's server Deployment may go without progress before Kubernetes marks it
 * failed (`ProgressDeadlineExceeded`, https://kubernetes.io/docs/concepts/workloads/controllers/deployment/#failed-deployment).
 * Its image never pulls, so it never progresses; kstatus then reads the Deployment as Failed and
 * Helm stops waiting at once (Flux logs "failed early due to stalled resources"), as it does in a
 * real install, after Kubernetes' default 600 seconds there.
 */
const BROKEN_PROGRESS_DEADLINE_SECONDS = 30;

/** The server Deployment's template, inside a bundle chart. */
const SERVER_TEMPLATE =
  "openbot-bundle/charts/openbot/templates/server/deployment.yaml";
/** Its own deadline, when the chart declares one. */
const DECLARED_DEADLINE = /^ {2}progressDeadlineSeconds: .*$/m;

/**
 * Makes a broken build fail on its own, the way a real release whose image is missing fails, rather
 * than by a product timeout shortened for the test. A short timeout also bounded every legitimate
 * install that ran under it, and changing it back while Flux was still on the failed chart made
 * helm-controller try that chart again under the long one: on CI on 2026-12-12 that retry waited
 * 347 s for the Deployment's default deadline, and the failed first install took 240 s more.
 */
function failsOnItsOwn(source: string) {
  const file = join(source, SERVER_TEMPLATE);
  const template = readFileSync(file, "utf8");
  const deadline = `  progressDeadlineSeconds: ${BROKEN_PROGRESS_DEADLINE_SECONDS}`;
  if (DECLARED_DEADLINE.test(template))
    writeFileSync(file, template.replace(DECLARED_DEADLINE, deadline));
  else if (/^spec:$/m.test(template))
    writeFileSync(file, template.replace(/^spec:$/m, `spec:\n${deadline}`));
  else
    throw new Error(`${file} has no top-level "spec:" to add a deadline under`);
  // From 1.2.22 a first install runs the charts' generated-secrets hook on OpenBot's image before
  // anything else, so a broken build's first install stops there, at the hook Job's own deadline
  // (600 s in a real release). The same deadline as the server's, so the case stays inside its time:
  // at 600 s the first install alone ran the test past its 15 minutes (CI, 2026-12-14).
  for (const hook of GENERATED_SECRETS_HOOKS) {
    const path = join(source, hook);
    if (!existsSync(path)) continue;
    const job = readFileSync(path, "utf8");
    if (!HOOK_DEADLINE.test(job))
      throw new Error(`${path} declares no activeDeadlineSeconds to shorten`);
    writeFileSync(
      path,
      job.replace(
        HOOK_DEADLINE,
        `$1activeDeadlineSeconds: ${BROKEN_PROGRESS_DEADLINE_SECONDS}`,
      ),
    );
  }
}

/** The generated-secrets hook Jobs (from 1.2.22), inside a bundle chart. */
const GENERATED_SECRETS_HOOKS = [
  "openbot-bundle/templates/generated-secrets-job.yaml",
  "openbot-bundle/charts/openbot/templates/generated-secrets-job.yaml",
];
/** A hook Job's own deadline. */
const HOOK_DEADLINE = /^(\s+)activeDeadlineSeconds: \d+$/m;

/**
 * Whether `build`'s chart declares the server's progress deadline itself. An upgrade back to it from
 * a broken build then puts the chart's own back: Helm merges against the release last deployed, and
 * a field that release never declared is left as the cluster has it, so the broken build's 30
 * seconds would stay and could fail the return (https://github.com/helm/helm/blob/main/pkg/action/upgrade.go).
 */
function declaresDeadline(build: Build) {
  const directory = join(env.OPENBOT_AGENT_E2E_RELEASES ?? "", build.version);
  const chart = readdirSync(directory).find(
    (file) => file.startsWith("openbot-bundle-") && file.endsWith(".tgz"),
  );
  return DECLARED_DEADLINE.test(
    sh("tar", ["-xzOf", join(directory, chart ?? ""), SERVER_TEMPLATE]),
  );
}

function repackaged(
  build: Build,
  directory: string,
  suffix: string,
  missingImages: boolean,
  edit: Parameters<typeof brokenBuild>[2] = () => {},
  signedWith: "trusted" | "other" | "nothing" = "trusted",
): Build {
  const base = join(directory, `${suffix}-${build.version}`);
  const version = `${build.version}-${suffix}`;
  const source = join(base, "source");
  mkdirSync(source, { recursive: true });
  mkdirSync(join(base, version), { recursive: true });
  const buildDirectory = join(
    env.OPENBOT_AGENT_E2E_RELEASES ?? "",
    build.version,
  );
  const buildChart = readdirSync(buildDirectory).find(
    (file) => file.startsWith("openbot-bundle-") && file.endsWith(".tgz"),
  );
  sh("tar", ["-xzf", join(buildDirectory, buildChart ?? ""), "-C", source]);
  const chartYaml = join(source, "openbot-bundle", "Chart.yaml");
  writeFileSync(
    chartYaml,
    readFileSync(chartYaml, "utf8").replace(
      /^version:\s*"?([^"\s]+)"?\s*$/m,
      `version: $1-${suffix}`,
    ),
  );
  if (missingImages) failsOnItsOwn(source);
  sh("helm", [
    "package",
    join(source, "openbot-bundle"),
    "--destination",
    join(base, version),
  ]);
  const manifest = JSON.parse(build.manifest);
  manifest.version = version;
  if (missingImages)
    for (const image of Object.values(
      manifest.artifacts.images as Record<string, { reference: string }>,
    ))
      image.reference = image.reference.replace(
        /@sha256:[0-9a-f]{64}$/,
        `@${MISSING_IMAGE}`,
      );
  edit(manifest);
  writeFileSync(join(base, `${version}.json`), JSON.stringify(manifest));
  const copy = push(version, base, signedWith);
  expect(copy.digest).not.toBe(build.digest);
  return copy;
}

const run = kubeconfig ? describe : describe.skip;
let pki: TestPki;
let service: FakeManagementService;
let from: Build;
let to: Build;
let fullDatabaseUrl = "";

/**
 * THE AGENT'S OWN CHART. The agent is installed from a "previous" copy of this checkout's
 * openbot-agent chart: an older chart version, and an allowlist from before token usage's labels
 * (usage_kind, organization_id, provider, model, user_id, team_ids), as OpenBot Cloud's 1.2.9 agent
 * still had, whose collector strips them so the management service drops every token row. The
 * checkout's chart, at the release's version, is pushed and signed as a release publishes it, and
 * the release the agent moves to (`to`) names it. Only this checkout's agent moves itself, so the
 * "previous" chart is this checkout's own with those two changes.
 */
const TOKEN_LABELS = [
  "usage_kind",
  "organization_id",
  "provider",
  "model",
  "user_id",
  "team_ids",
];
const agentCharts = {
  /** What the agent runs now, for `helm upgrade openbot-agent` by a person (`productTimeout`). */
  current: "",
  previousVersion: "0.0.1-previous",
  /** The release's agent chart, as pushed: its version (the release's), digest and archive. */
  next: { version: "", digest: "", archive: "" },
};
function previousAgentChart(directory: string) {
  const chart = join(directory, "previous", "openbot-agent");
  mkdirSync(join(directory, "previous"), { recursive: true });
  sh("cp", ["-R", env.OPENBOT_AGENT_E2E_CHART ?? "", chart]);
  const chartYaml = join(chart, "Chart.yaml");
  writeFileSync(
    chartYaml,
    readFileSync(chartYaml, "utf8").replace(
      /^version:.*$/m,
      `version: ${agentCharts.previousVersion}`,
    ),
  );
  const allowlistFile = join(chart, "otel-allowlist.json");
  const allowlist = JSON.parse(readFileSync(allowlistFile, "utf8"));
  allowlist.analyticsLabels.keys = allowlist.analyticsLabels.keys.filter(
    (key: string) => !TOKEN_LABELS.includes(key),
  );
  writeFileSync(allowlistFile, JSON.stringify(allowlist, null, 2));
  return chart;
}
/**
 * The agent chart version a release publishes with `build`: the release's own version without its
 * `v`, or, for a build whose version is not one (a main build's `main-<date>-<n>`), a pre-release
 * above the "previous" chart's, as a test build's charts get a pre-release of their own.
 */
function agentChartVersion(build: Build) {
  const version = build.version.replace(/^v/, "");
  if (/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(version))
    return version;
  return `0.0.2-${version.replace(/[^0-9A-Za-z-]/g, "-")}`;
}
/** Packages this checkout's agent chart at `version`, pushes it and signs it with the trusted key. */
function pushAgentChart(directory: string, version: string) {
  const destination = join(directory, "next");
  mkdirSync(destination, { recursive: true });
  sh("helm", [
    "package",
    env.OPENBOT_AGENT_E2E_CHART ?? "",
    "--version",
    version,
    "--destination",
    destination,
  ]);
  const archive = join(destination, `openbot-agent-${version}.tgz`);
  const pushed = spawnSync(
    "helm",
    [
      "push",
      archive,
      `oci://${env.OPENBOT_AGENT_E2E_PUSH}/charts`,
      "--plain-http",
    ],
    { encoding: "utf8" },
  );
  if (pushed.status !== 0)
    throw new Error(`helm push failed: ${pushed.stderr}`);
  const digest = `${pushed.stdout}${pushed.stderr}`.match(
    /Digest:\s*(sha256:[0-9a-f]{64})/,
  )?.[1];
  if (!digest) throw new Error("helm push printed no digest");
  sign(digest, "trusted", "openbot-agent");
  return { version, digest, archive };
}

/**
 * A stand-in for the server's token usage on /metrics, scraped by the collector as it scrapes the
 * server (a `*-server-internal` Service, port `internal-status`): one `tokens` point of today's, with
 * every label the management service needs to keep it. A stand-in because a real server prints token
 * usage only once enrolled for analytics and after a model call, which this test does not make; the
 * collector, its allowlist and the export are the real ones.
 */
const TOKEN_POINT = {
  usage_kind: "input",
  organization_id: "org_e2e_tokens",
  provider: "anthropic",
  model: "claude-e2e-tokens",
};
function tokenStandIn(image: string) {
  const labels = Object.entries(TOKEN_POINT)
    .map(([key, value]) => `${key}="${value}"`)
    .join(",");
  // The exposition text rides in the environment; the server puts today's date in for DAY.
  const metrics = `# TYPE openbot_analytics_v1 gauge\nopenbot_analytics_v1{analytics_metric="tokens",analytics_day="DAY",${labels}} 1234\n`;
  const script =
    'Bun.serve({ port: 9464, fetch: () => new Response(process.env.METRICS.replace("DAY", new Date().toISOString().slice(0, 10)), { headers: { "content-type": "text/plain; version=0.0.4" } }) });';
  const app = { "app.kubernetes.io/name": "token-stand-in" };
  sh(
    "kubectl",
    ["apply", "-f", "-"],
    JSON.stringify({
      apiVersion: "v1",
      kind: "List",
      items: [
        {
          apiVersion: "v1",
          kind: "Pod",
          metadata: { name: "token-stand-in", namespace: PRODUCT, labels: app },
          spec: {
            containers: [
              {
                name: "metrics",
                image,
                imagePullPolicy: "IfNotPresent",
                command: ["bun", "-e", script],
                env: [{ name: "METRICS", value: metrics }],
                securityContext: {
                  runAsNonRoot: true,
                  allowPrivilegeEscalation: false,
                  capabilities: { drop: ["ALL"] },
                  seccompProfile: { type: "RuntimeDefault" },
                },
                ports: [{ name: "internal-status", containerPort: 9464 }],
              },
            ],
          },
        },
        {
          apiVersion: "v1",
          kind: "Service",
          metadata: {
            name: "token-stand-in-server-internal",
            namespace: PRODUCT,
          },
          spec: {
            selector: app,
            ports: [{ name: "internal-status", port: 9464, targetPort: 9464 }],
          },
        },
      ],
    }),
  );
}
/** The collector's exports, unzipped, from `start` on, and those that carry the analytics gauge. */
function exportsSince(start: number) {
  return service.metrics.slice(start).map((entry) => {
    const bytes =
      entry.encoding === "gzip" ? Bun.gunzipSync(entry.body) : entry.body;
    return { bytes, text: new TextDecoder("latin1").decode(bytes) };
  });
}
const carriesAnalytics = (text: string) =>
  text.includes("openbot.analytics.v1") && text.includes("tokens");
const carriesTokenLabels = (text: string) =>
  Object.entries(TOKEN_POINT).every(
    ([key, value]) => text.includes(key) && text.includes(value),
  );

async function desire(build: Build) {
  const charts: DesiredState["charts"] = {
    openbot: {
      ref: `oci://${env.OPENBOT_AGENT_E2E_PULL}/charts/openbot`,
      digest: build.digest,
    },
    bundle: {
      ref: `oci://${env.OPENBOT_AGENT_E2E_PULL}/charts/openbot-bundle`,
      digest: build.digest,
    },
  };
  // The release the install moves to names its agent chart, as every published release does.
  if (build.version === to?.version && agentCharts.next.digest)
    charts.agent = {
      ref: `oci://${env.OPENBOT_AGENT_E2E_PULL}/charts/openbot-agent`,
      digest: agentCharts.next.digest,
      version: agentCharts.next.version,
    };
  service.desired = {
    version: build.version,
    releaseManifestSha256: await releaseManifestDigest(build.manifest),
    releaseManifest: build.manifest,
    charts,
  };
}
const latest = () => service.heartbeats.at(-1);
/** A maintenance window that is not now: three days on from today, four hours. */
const outside = () => ({
  weekday: (new Date().getUTCDay() + 3) % 7,
  startUtc: "00:00",
  hours: 4,
});
/** Seconds between the agent's heartbeats here, so each step it waits on comes round sooner than
 * the minute a real install uses. */
const HEARTBEAT_SECONDS = 5;
/** Waits for `count` more heartbeats than have arrived so far: that many full agent cycles. */
async function moreHeartbeats(count: number) {
  const seen = service.heartbeats.length;
  await until(
    `${count} more heartbeats`,
    () => service.heartbeats.length >= seen + count,
  );
}
const agentState = () =>
  json<{ data: Record<string, string> }>(
    "-n",
    SYSTEM,
    "get",
    "configmap",
    "openbot-agent-state",
  ).data;
const agentJournal = () => JSON.parse(agentState()["journal.json"] ?? "{}");
const backupJobs = () =>
  kubectl("-n", SYSTEM, "get", "jobs", "-o", "name")
    .split("\n")
    .filter((name) => name.includes("openbot-backup-"));
const SERVER_SELECTOR =
  "app.kubernetes.io/instance=openbot,app.kubernetes.io/component=server";
/**
 * The ready addresses behind the server's Service, as its EndpointSlices list them: what a load
 * balancer sends requests to (the ALB's targets on OpenBot Cloud). None means every request fails.
 */
async function servingEndpoints() {
  const services = (
    JSON.parse(
      await shAsync("kubectl", [
        "-n",
        PRODUCT,
        "get",
        "service",
        "-l",
        SERVER_SELECTOR,
        "-o",
        "json",
      ]),
    ) as { items: { metadata: { name: string } }[] }
  ).items
    .map((service) => service.metadata.name)
    .filter((name) => !name.endsWith("-internal"));
  const slices = (
    JSON.parse(
      await shAsync("kubectl", [
        "-n",
        PRODUCT,
        "get",
        "endpointslices.discovery.k8s.io",
        "-o",
        "json",
      ]),
    ) as {
      items: {
        metadata: { labels?: Record<string, string> };
        endpoints?: { conditions?: { ready?: boolean } }[] | null;
      }[];
    }
  ).items.filter((slice) =>
    services.includes(
      slice.metadata.labels?.["kubernetes.io/service-name"] ?? "",
    ),
  );
  if (!services.length) throw new Error("no server Service");
  return slices
    .flatMap((slice) => slice.endpoints ?? [])
    .filter((endpoint) => endpoint.conditions?.ready === true).length;
}
/** Samples `servingEndpoints` about every second until stopped. */
function watchServing() {
  const samples: { at: string; ready: number }[] = [];
  let stopped = false;
  const done = (async () => {
    while (!stopped) {
      try {
        samples.push({
          at: new Date().toISOString(),
          ready: await servingEndpoints(),
        });
      } catch {
        // A read that failed (the API server busy, say) is no sample; the next one is.
      }
      await Bun.sleep(1_000);
    }
  })();
  return {
    samples,
    stop: async () => {
      stopped = true;
      await done;
    },
  };
}
/** The product timeout the agent is installed with, and the one a person raises it to later. */
const INSTALL_TIMEOUT = "10m";
const RAISED_TIMEOUT = "20m";
/** How long Flux gives a product install or upgrade, through the agent chart's values: a person's
 * `helm upgrade` of the chart the agent runs now, keeping its values. */
/** The product release's Helm history, oldest first. */
const releaseHistory = () =>
  JSON.parse(
    sh("helm", ["history", "openbot", "-n", PRODUCT, "-o", "json"]),
  ) as {
    revision: number;
    chart: string;
    status: string;
  }[];
/** The reason Kubernetes gives for the server Deployment's progress: ProgressDeadlineExceeded once it
 * stalled. */
const serverProgress = () =>
  json<{
    items: {
      status?: {
        conditions?: { type: string; status: string; reason?: string }[];
      };
    }[];
  }>(
    "-n",
    PRODUCT,
    "get",
    "deployment",
    "-l",
    "app.kubernetes.io/instance=openbot,app.kubernetes.io/component=server",
  ).items[0]?.status?.conditions?.find((c) => c.type === "Progressing")?.reason;
/**
 * A credential of the product, base64 as the API holds it, read from where one of its own
 * workloads reads it: the Secret and key its containers name for `env` (`valueFrom.secretKeyRef`).
 * Never a Secret's name or label written here: the charts move credentials between Secrets (1.2.22
 * moved the generated ones into the generated-secrets hook's), and each release's workloads say where
 * it keeps them. Undefined when the workload reads `env` from no Secret.
 */
function workloadSecret(kind: string, name: string, env: string) {
  const workload = json<{
    spec: {
      template: {
        spec: {
          containers: {
            env?: {
              name: string;
              valueFrom?: { secretKeyRef?: { name: string; key: string } };
            }[];
          }[];
        };
      };
    };
  }>("-n", PRODUCT, "get", kind, name);
  const ref = workload.spec.template.spec.containers
    .flatMap((container) => container.env ?? [])
    .find((variable) => variable.name === env)?.valueFrom?.secretKeyRef;
  if (!ref) return undefined;
  return json<{ data?: Record<string, string> }>(
    "-n",
    PRODUCT,
    "get",
    "secret",
    ref.name,
  ).data?.[ref.key];
}

/** The charts' generated-secrets hook (`ensure-secrets`), which runs before every install from 1.2.22. */
const GENERATED_SECRETS = "app.kubernetes.io/component=generated-secrets";
/**
 * Where a first install of a build whose image no registry has stopped, either point the product
 * fails at: "hook" when the charts' generated-secrets hook, which a first install runs on OpenBot's
 * own image before anything else (from 1.2.22; there is no running server to borrow an image from),
 * could not pull it; "server" when the server Deployment stalled (ProgressDeadlineExceeded), as every
 * release before 1.2.22 did. Undefined when neither.
 */
const firstInstallStoppedAt = (): "hook" | "server" | undefined => {
  if (serverProgress() === "ProgressDeadlineExceeded") return "server";
  const jobs = json<{
    items: { status?: { conditions?: { type: string; status: string }[] } }[];
  }>("-n", PRODUCT, "get", "jobs", "-l", GENERATED_SECRETS);
  const failed = jobs.items.some((job) =>
    job.status?.conditions?.some(
      (c) => c.type === "Failed" && c.status === "True",
    ),
  );
  const pods = json<{
    items: {
      status?: {
        containerStatuses?: { state?: { waiting?: { reason?: string } } }[];
      };
    }[];
  }>("-n", PRODUCT, "get", "pods", "-l", GENERATED_SECRETS);
  const pulling = pods.items.some((pod) =>
    pod.status?.containerStatuses?.some((s) =>
      /^(ErrImagePull|ImagePullBackOff)$/.test(s.state?.waiting?.reason ?? ""),
    ),
  );
  return failed || pulling ? "hook" : undefined;
};
const productTimeout = (value: string) =>
  shAsync("helm", [
    "upgrade",
    "openbot-agent",
    agentCharts.current,
    "-n",
    SYSTEM,
    "--reset-then-reuse-values",
    "--set",
    `product.timeout=${value}`,
  ]);
/** What a person does to clear recovery-required, as the journal says: removes journal.json. */
const clearJournal = () =>
  kubectl(
    "-n",
    SYSTEM,
    "patch",
    "configmap",
    "openbot-agent-state",
    "--type=json",
    "-p",
    JSON.stringify([{ op: "remove", path: "/data/journal.json" }]),
  );
interface Source {
  spec: {
    ref?: { digest?: string };
    suspend?: boolean;
    verify?: { secretRef?: { name?: string } };
  };
  status?: { conditions?: { type: string; status: string }[] };
}
const productSource = (name = "openbot") =>
  json<Source>(
    "-n",
    SYSTEM,
    "get",
    "ocirepositories.source.toolkit.fluxcd.io",
    name,
  );
const sourceVerified = (source: Source) =>
  source.status?.conditions?.find(
    (condition) => condition.type === "SourceVerified",
  )?.status;
const pinned = () => productSource().spec.ref?.digest;

run("management agent on a real cluster", () => {
  beforeAll(async () => {
    const host = env.OPENBOT_AGENT_E2E_HOST ?? "";
    pki = makePki(installId, [host]);
    service = new FakeManagementService(pki, installId);
    const port = await service.start(0, "0.0.0.0");
    // The charts are signed as a release signs them, with a key of the test's own that the agent
    // is given in place of OpenBot's (product.verify.publicKey).
    keys.directory = join(pki.directory, "chart-keys");
    mkdirSync(keys.directory, { recursive: true });
    for (const name of ["trusted", "other"])
      execFileSync(
        "cosign",
        [
          "generate-key-pair",
          "--output-key-prefix",
          join(keys.directory, name),
        ],
        {
          env: { ...env, COSIGN_PASSWORD: keys.password },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
    from = push(env.OPENBOT_AGENT_E2E_FROM ?? "v1.1.0");
    to = push(env.OPENBOT_AGENT_E2E_TO ?? "v1.1.1-rc.1");
    expect(from.digest).not.toBe(to.digest);
    // The agent starts on the "previous" agent chart; `to` names this checkout's.
    agentCharts.current = previousAgentChart(pki.directory);
    agentCharts.next = pushAgentChart(pki.directory, agentChartVersion(to));

    for (const namespace of [SYSTEM, PRODUCT])
      sh(
        "kubectl",
        ["apply", "-f", "-"],
        JSON.stringify({
          apiVersion: "v1",
          kind: "Namespace",
          metadata: { name: namespace },
        }),
      );
    const secret = (
      name: string,
      namespace: string,
      data: Record<string, string>,
    ) =>
      sh(
        "kubectl",
        ["apply", "-f", "-"],
        JSON.stringify({
          apiVersion: "v1",
          kind: "Secret",
          metadata: { name, namespace },
          stringData: data,
        }),
      );
    secret("openbot-agent-credentials", SYSTEM, {
      "tls.crt": pki.client.cert,
      "tls.key": pki.client.key,
      "ca.crt": pki.ca,
    });
    secret("openbot-values", SYSTEM, {
      "values.yaml": readFileSync(env.OPENBOT_AGENT_E2E_VALUES ?? "", "utf8"),
    });
    // Filled in once the bundle has made its database; the backup Job reads it.
    secret("openbot-backup-db", SYSTEM, { DATABASE_URL: "" });

    const [repository, tag] = (env.OPENBOT_AGENT_E2E_IMAGE ?? "").split(":");
    const values = {
      installId,
      // The agent's own release, which runs upgrades with Flux beside it.
      managedUpgrades: true,
      commandPublicKey: service.publicKey,
      cloud: "other",
      heartbeatIntervalSeconds: HEARTBEAT_SECONDS,
      management: {
        url: `https://${host}:${port}`,
        credentialsSecret: "openbot-agent-credentials",
      },
      window: { weekday: 0, startUtc: "00:00", hours: 168 },
      product: {
        chart: "bundle",
        releaseName: "openbot",
        namespace: PRODUCT,
        url: `oci://${env.OPENBOT_AGENT_E2E_PULL}/charts/openbot-bundle`,
        insecure: true,
        // The chart's signature check, on by default, with this test's key instead of OpenBot's.
        verify: { publicKey: readFileSync(keyFile("trusted", "pub"), "utf8") },
        valuesFrom: [
          { kind: "Secret", name: "openbot-values", valuesKey: "values.yaml" },
        ],
        // Long enough for every real install here, so none is cut short by it: a broken build fails
        // on its own deadline instead (failsOnItsOwn). The first test raises it to 20 minutes, as a
        // person might, and the agent's self-upgrade must keep that.
        timeout: INSTALL_TIMEOUT,
      },
      backup: {
        kind: "command",
        timeoutSeconds: 900,
        command: {
          image: "postgres:18",
          command: [
            "sh",
            "-c",
            'set -eu; f=/tmp/$BACKUP_ID.dump; pg_dump --format=custom --file="$f" "$DATABASE_URL"; n=$(pg_restore --list "$f" | grep -c "TABLE DATA"); [ "$n" -gt 0 ]; echo "backup $BACKUP_ID verified: $n tables"',
          ],
          envFrom: [{ secretRef: { name: "openbot-backup-db" } }],
          // The chart refuses a bundle command backup that does not say it covers Intelligence's
          // database. This stand-in proves the agent's backup flow, not what a backup holds, so it
          // says so rather than dump Intelligence too. Charts from before the check ignore it.
          backsUpIntelligence: true,
        },
      },
      agent: { image: { repository, tag } },
      // The collector sends to this test's service, whose certificate the test CA signed, and
      // scrapes often enough for the token test to see a few exports.
      otel: { trustCa: true, interval: "15s" },
    };
    tokenStandIn(env.OPENBOT_AGENT_E2E_IMAGE ?? "");
    const file = join(pki.directory, "agent-values.json");
    writeFileSync(file, JSON.stringify(values));
    // Asynchronously, so the management service in this process keeps answering the agent. No
    // `--wait`: the support-bundle volume binds only when a bundle Job first uses it.
    await shAsync("helm", [
      "upgrade",
      "--install",
      "openbot-agent",
      agentCharts.current,
      "-n",
      SYSTEM,
      "--values",
      file,
    ]);
    await shAsync("kubectl", [
      "-n",
      SYSTEM,
      "rollout",
      "status",
      "deployment/openbot-agent",
      "--timeout=5m",
    ]);
  });

  afterAll(() => {
    service?.stop();
    if (pki) rmSync(pki.directory, { recursive: true, force: true });
  });

  test("a failed first install, once a person clears it, installs the build named next", async () => {
    // Outside any window: a first install changes no existing data, so it does not wait.
    service.window = outside();
    const broken = brokenBuild(from, pki.directory);
    await desire(broken);
    await until(
      "the agent's first heartbeat",
      () => service.heartbeats.length > 0,
    );
    const failed = await until(
      "the failed first install journaled as recovery-required",
      () => {
        const entry = agentJournal();
        return (
          entry.toVersion === broken.version &&
          entry.phase === "recovery-required" &&
          entry
        );
      },
    );
    expect(failed.fromVersion).toBe("none");
    // What ended it, at either point a real release whose image is missing fails a first install:
    // the generated-secrets hook could not pull OpenBot's image (releases from 1.2.22), or
    // Kubernetes marked the server stalled (ProgressDeadlineExceeded), and Helm stopped there. What
    // carries the state is the recovery-required above; this only says the image was the cause.
    const stoppedAt = firstInstallStoppedAt();
    expect(stoppedAt).toBeDefined();
    await until(
      "recovery-required in the heartbeat",
      () => latest()?.upgrade.state === "recovery-required",
    );
    // Left as it failed: Flux on the failed chart, no server that answers /release, and no release
    // accepted. The release's server is in the namespace when it was the server that stalled, and
    // none is when the hook stopped the install before any object was made.
    expect(pinned()).toBe(broken.digest);
    const servers = kubectl(
      "-n",
      PRODUCT,
      "get",
      "deployment",
      "-l",
      "app.kubernetes.io/instance=openbot,app.kubernetes.io/component=server",
      "-o",
      "name",
    ).trim();
    expect([stoppedAt, servers !== ""]).toEqual([
      stoppedAt,
      stoppedAt === "server",
    ]);
    expect(
      JSON.parse(agentState()["state.json"] ?? "{}").accepted ?? null,
    ).toBeNull();
    // With nothing to retry it, the failure stays for a person to see: Flux tried the failed chart
    // once (changing the HelmRelease while it still named that chart made helm-controller try it
    // again: CI, 2026-12-12, a second failed revision, 347 s), and that failed revision and the
    // HelmRelease on it are still there. The agent uninstalls only right before it installs again.
    const failedHistory = () =>
      releaseHistory().map((entry) => [
        entry.chart.includes("-broken"),
        entry.status,
      ]);
    expect(failedHistory()).toEqual([[true, "failed"]]);

    // A person clears it and the desired version moves to the real first build. Outside the window
    // the agent says it waits for it, and leaves Flux and the failed release where they are.
    clearJournal();
    await desire(from);
    await until("waiting for the window to install the first build", () => {
      const last = latest();
      return (
        last?.upgrade.state === "waiting-window" &&
        last.upgrade.targetVersion === from.version
      );
    });
    expect(pinned()).toBe(broken.digest);
    expect(failedHistory()).toEqual([[true, "failed"]]);

    // Inside the window it installs that build, with no backup, and /release reports it.
    service.window = { weekday: 0, startUtc: "00:00", hours: 168 };
    const heartbeat = await until(
      `${from.version} installed and verified`,
      () => {
        notFailed(from.version);
        const last = latest();
        return (
          last?.openbot.version === from.version &&
          last.upgrade.state === "idle" &&
          last
        );
      },
    );
    expect(heartbeat.flux.helmReleases[0]?.ready).toBe(true);
    expect(pinned()).toBe(from.digest);
    // Installed with the signature check on, by default: Flux verified the chart with the key the
    // chart was given, from the Secret the chart made of it.
    expect(productSource().spec.verify?.secretRef?.name).toBe(
      "openbot-agent-cosign",
    );
    expect(sourceVerified(productSource())).toBe("True");
    const installed = agentJournal();
    expect(installed.phase).toBe("accepted");
    expect(installed.fromVersion).toBe("none");
    expect(installed.toVersion).toBe(from.version);
    expect(installed.backupReference).toBe("none");
    expect(backupJobs()).toEqual([]);
    const state = JSON.parse(agentState()["state.json"] ?? "{}");
    expect(state.accepted.version).toBe(from.version);
    expect(state.accepted.digest).toBe(from.digest);
    expect(state.firstInstall).toBeNull();
    // No pod is left on the missing image.
    expect(kubectl("-n", PRODUCT, "get", "pods", "-o", "json")).not.toContain(
      MISSING_IMAGE,
    );
    expect(service.refused).toEqual([]);
    // The failed first install was uninstalled right before the retry, so the build went on as an
    // install: an upgrade of it would have run the chart's pre-upgrade hooks against objects that
    // did not exist yet (1.2.22's database-setup hook waited for a server made only after it, and
    // this retry never finished). No revision of the failed chart is left, and the build's is the
    // first.
    expect(failedHistory().filter(([broken]) => broken)).toEqual([]);
    expect(releaseHistory()[0]?.revision).toBe(1);

    // A person raises the product timeout now the install is up: a plain `helm upgrade` of the
    // agent's chart. The agent's self-upgrade keeps it (the token test checks).
    await productTimeout(RAISED_TIMEOUT);
    await until(
      `the HelmRelease on a ${RAISED_TIMEOUT} timeout, settled`,
      () => {
        const release = json<{
          metadata: { generation: number };
          spec: { timeout?: string };
          status?: {
            observedGeneration?: number;
            conditions?: { type: string; status: string }[];
          };
        }>(
          "-n",
          SYSTEM,
          "get",
          "helmreleases.helm.toolkit.fluxcd.io",
          "openbot",
        );
        return (
          release.spec.timeout === RAISED_TIMEOUT &&
          release.status?.observedGeneration === release.metadata.generation &&
          release.status.conditions?.find((c) => c.type === "Ready")?.status ===
            "True"
        );
      },
    );
    // The next test starts outside the window.
    service.window = outside();
  });

  test("waits outside the window and leaves Flux where it is", async () => {
    // Now the bundle's database exists: hand its URL to the backup Job. Read where the release's own
    // server reads it, never by a Secret's name or label: from 1.2.22 the generated credentials live
    // in Secrets the charts' generated-secrets hook makes, labelled as its own, and the label this
    // read went by before found nothing.
    const encoded = workloadSecret(
      "deployment",
      "openbot-server",
      "DATABASE_URL",
    );
    expect(encoded).toBeTruthy();
    // As the bundle writes it: the short Service name, which the backup Job in the agent's
    // namespace cannot resolve. The first backup fails on it, on purpose.
    kubectl(
      "-n",
      SYSTEM,
      "patch",
      "secret",
      "openbot-backup-db",
      "--type=merge",
      "-p",
      JSON.stringify({ data: { DATABASE_URL: encoded } }),
    );
    // What a working backup needs: the full Service name, and a role that bypasses row-level
    // security. OpenBot's tables FORCE it, so pg_dump as the owner refuses; the server's
    // superuser does not.
    const admin = workloadSecret(
      "statefulset",
      "openbot-postgresql",
      "POSTGRES_PASSWORD",
    );
    const database = new URL(
      Buffer.from(encoded ?? "", "base64").toString("utf8"),
    ).pathname.slice(1);
    fullDatabaseUrl = Buffer.from(
      `postgresql://postgres:${encodeURIComponent(Buffer.from(admin ?? "", "base64").toString("utf8"))}@openbot-postgresql.${PRODUCT}.svc.cluster.local:5432/${database}`,
    ).toString("base64");

    await desire(to);
    await until("waiting-window", () => {
      const last = latest();
      return (
        last?.upgrade.state === "waiting-window" &&
        last.upgrade.targetVersion === to.version
      );
    });
    expect(pinned()).toBe(from.digest);
    expect(kubectl("-n", SYSTEM, "get", "jobs", "-o", "name")).not.toContain(
      "openbot-backup-",
    );
  });

  test("inside the window, a chart that is unsigned or signed with another key is refused before anything is touched", async () => {
    const server = () =>
      json<{ items: { spec: { replicas?: number } }[] }>(
        "-n",
        PRODUCT,
        "get",
        "deployment",
        "-l",
        "app.kubernetes.io/instance=openbot,app.kubernetes.io/component=server",
      ).items[0]?.spec.replicas;
    const replicas = server();
    for (const signedWith of ["nothing", "other"] as const) {
      const refused = unsignedBuild(to, pki.directory, signedWith);
      await desire(refused);
      service.window = { weekday: 0, startUtc: "00:00", hours: 168 };
      const heartbeat = await until(`${refused.version} refused`, () => {
        const last = latest();
        return (
          last?.upgrade.journal?.includes(
            `${refused.version} refused, nothing was changed`,
          ) && last
        );
      });
      expect(heartbeat.upgrade.journal).toContain(refused.digest);
      expect(heartbeat.upgrade.journal).toContain(
        "does not verify with this install's chart key",
      );
      // Nothing was touched: Flux on the accepted chart, no backup, the server as it was, no
      // journal of an upgrade to it, and the check's own source suspended again.
      expect(pinned()).toBe(from.digest);
      expect(backupJobs()).toEqual([]);
      expect(server()).toBe(replicas);
      expect(agentJournal().toVersion).not.toBe(refused.version);
      await until(
        "the signature check's source suspended",
        () => productSource("openbot-signature-check").spec.suspend === true,
      );
      service.window = outside();
    }
    // Back to the next real release, outside the window, as the next test expects.
    await desire(to);
  });

  test("inside the window, the agent first moves itself to the release's agent chart, and its collector then sends token usage whole", async () => {
    const release = () =>
      (
        JSON.parse(sh("helm", ["list", "-n", SYSTEM, "-o", "json"])) as {
          name: string;
          chart: string;
          status: string;
        }[]
      ).find((entry) => entry.name === "openbot-agent");
    expect(release()?.chart).toBe(
      `openbot-agent-${agentCharts.previousVersion}`,
    );
    // Before: the previous agent's collector sends the analytics gauge without token usage's
    // labels, so the management service would drop every row as missing a dimension.
    await until(
      "an export of the analytics gauge from the previous collector",
      () => exportsSince(0).some((entry) => carriesAnalytics(entry.text)),
    );
    const before = exportsSince(0).filter((entry) =>
      carriesAnalytics(entry.text),
    );
    expect(before.some((entry) => carriesTokenLabels(entry.text))).toBe(false);

    service.window = { weekday: 0, startUtc: "00:00", hours: 168 };
    // The agent upgraded its own release with the chart the release names, by the Job, and the new
    // agent (which names its own chart on every heartbeat) is the one reporting.
    await until(
      `the agent on chart ${agentCharts.next.version}`,
      () =>
        release()?.chart === `openbot-agent-${agentCharts.next.version}` &&
        release()?.status === "deployed" &&
        service.agentCharts.at(-1) === agentCharts.next.version,
    );
    expect(service.agentCharts).toContain(agentCharts.previousVersion);
    const upgradeJobs = () =>
      json<{
        items: {
          metadata: { name: string };
          spec: {
            template: { spec: { containers: { command: string[] }[] } };
          };
          status: { succeeded?: number; failed?: number };
        }[];
      }>(
        "-n",
        SYSTEM,
        "get",
        "jobs",
        "-l",
        "app.kubernetes.io/component=agent-upgrade",
      ).items;
    // Helm's wait ends once the new agent is ready, which can be a moment before the Job's own
    // status says it succeeded (the agent waits for that status too before it accepts).
    const jobs = await until("the upgrade Job finished", () => {
      const items = upgradeJobs();
      return (
        items.every(
          (job) => (job.status.succeeded ?? 0) + (job.status.failed ?? 0) > 0,
        ) && items
      );
    });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.status.succeeded).toBe(1);
    // From the archive Flux pulled by digest and verified with the install's key.
    expect(jobs[0]?.spec.template.spec.containers[0]?.command[3]).toContain(
      "source-controller",
    );
    const chartSource = productSource("openbot-agent-chart");
    expect(chartSource.spec.ref?.digest).toBe(agentCharts.next.digest);
    expect(sourceVerified(chartSource)).toBe("True");
    // The person's values kept exactly: the values this test installed with, and the product
    // timeout it set since.
    const values = JSON.parse(
      sh("helm", [
        "get",
        "values",
        "openbot-agent",
        "-n",
        SYSTEM,
        "-o",
        "json",
      ]),
    );
    expect(values.heartbeatIntervalSeconds).toBe(HEARTBEAT_SECONDS);
    expect(values.product.timeout).toBe(RAISED_TIMEOUT);
    expect(values.installId).toBe(installId);
    // The agent's Deployment and its collector's ConfigMap are the new chart's.
    const deployment = json<{ metadata: { labels: Record<string, string> } }>(
      "-n",
      SYSTEM,
      "get",
      "deployment",
      "openbot-agent",
    );
    expect(deployment.metadata.labels["helm.sh/chart"]).toBe(
      `openbot-agent-${agentCharts.next.version}`.replace("+", "_"),
    );
    const collector = json<{ data: Record<string, string> }>(
      "-n",
      SYSTEM,
      "get",
      "configmap",
      "openbot-agent-otel-cluster",
    ).data["config.yaml"];
    for (const key of TOKEN_LABELS) expect(collector).toContain(`"${key}"`);
    // The upgrade is the agent's: accepted, or already followed by the product's own journal.
    const journal = agentJournal();
    expect(journal.phase).not.toBe("recovery-required");
    expect(latest()?.upgrade.state).not.toBe("recovery-required");
    agentCharts.current = agentCharts.next.archive;

    // ONLY THE NEW COLLECTORS ARE LEFT. While the Deployment and the DaemonSet roll, the previous
    // chart's collectors run beside the new ones, and a terminating one flushes its last batch, its
    // labels stripped, as it stops: that export can arrive after the new collector's first one (CI,
    // 14 Dec 2026: "3 exports: 2 token rows kept, 1 dropped ... missing-dim {}"). Arrival order
    // says nothing about who sent an export; a pod list does. Once no collector pod of the previous
    // chart is listed (a terminating pod stays listed until its process has exited), nothing it
    // sends can still come, so every export counted from here is the new chart's.
    const newChart = `openbot-agent-${agentCharts.next.version}`.replace(
      "+",
      "_",
    );
    await until("only the new chart's collectors running", () => {
      const collectors = json<{
        items: { metadata: { labels?: Record<string, string> } }[];
      }>(
        "-n",
        SYSTEM,
        "get",
        "pods",
        "-l",
        "app.kubernetes.io/name=openbot-agent,app.kubernetes.io/component in (otel-cluster,otel-node)",
      ).items;
      return (
        collectors.length > 0 &&
        collectors.every(
          (pod) => pod.metadata.labels?.["helm.sh/chart"] === newChart,
        )
      );
    });
    const sentByNew = service.metrics.length;

    // After: the new collector sends the token point with every label it needs.
    await until(
      "a token point with all its labels from the new collector",
      () =>
        exportsSince(sentByNew).some(
          (entry) =>
            carriesAnalytics(entry.text) && carriesTokenLabels(entry.text),
        ),
    );
    // Kept for the management service's own ingest check, which decodes them as the service does
    // and keeps or drops the token row as it would: every analytics export the new collectors sent,
    // so one of theirs that strips a label fails that check.
    const out = env.OPENBOT_AGENT_E2E_OTLP_OUT;
    if (out) {
      mkdirSync(out, { recursive: true });
      exportsSince(sentByNew)
        .filter((entry) => carriesAnalytics(entry.text))
        .forEach((entry, index) => {
          writeFileSync(join(out, `export-${index}.pb`), entry.bytes);
        });
    }
  });

  test("a failed backup puts the release back as it was and is not retried at once", async () => {
    service.window = { weekday: 0, startUtc: "00:00", hours: 168 };
    const journal = () =>
      JSON.parse(
        json<{ data: Record<string, string> }>(
          "-n",
          SYSTEM,
          "get",
          "configmap",
          "openbot-agent-state",
        ).data["journal.json"] ?? "{}",
      );
    const failed = await until(
      "the promotion undone after the backup failed",
      () => {
        const entry = journal();
        return (
          entry.toVersion === to.version && entry.phase === "failed" && entry
        );
      },
    );
    expect(failed.error).toContain("failed");
    expect(failed.databaseMayHaveChanged).toBe(false);
    // Writes are back: the server at its replicas, the CronJobs it suspended running again. A
    // release without downtime never stopped the server, so it records no replicas to put back.
    expect(failed.previousReplicas === undefined).toBe(
      !JSON.parse(to.manifest).upgrade.requiresDowntime,
    );
    await until("the server back at its replicas", () => {
      const server = json<{
        items: {
          spec: { replicas?: number };
          status: { readyReplicas?: number };
        }[];
      }>(
        "-n",
        PRODUCT,
        "get",
        "deployment",
        "-l",
        "app.kubernetes.io/instance=openbot,app.kubernetes.io/component=server",
      ).items[0];
      const replicas = failed.previousReplicas ?? server?.spec.replicas ?? 1;
      return (
        replicas > 0 &&
        server?.spec.replicas === replicas &&
        server.status.readyReplicas === replicas
      );
    });
    const cronJobs = json<{
      items: { metadata: { name: string }; spec: { suspend?: boolean } }[];
    }>("-n", PRODUCT, "get", "cronjob").items;
    for (const job of failed.pausedCronJobs ?? [])
      if (!job.wasSuspended)
        expect(
          cronJobs.find((entry) => entry.metadata.name === job.name)?.spec
            .suspend ?? false,
        ).toBe(false);
    expect(pinned()).toBe(from.digest);
    // Three more heartbeats, and still one backup attempt: the product is not quiesced every minute.
    // Each heartbeat is followed by that cycle's reconcile, so four more heartbeats mean three
    // whole cycles, each of which decided against trying again.
    await moreHeartbeats(4);
    const backups = kubectl("-n", SYSTEM, "get", "jobs", "-o", "name")
      .split("\n")
      .filter((name) => name.includes("openbot-backup-"));
    expect(backups).toHaveLength(1);
    expect(latest()?.upgrade.state).toBe("idle");
    expect(latest()?.upgrade.journal ?? "").toContain("retried");

    // A person fixes the backup's database address; a restarted agent tries again straight away.
    kubectl(
      "-n",
      SYSTEM,
      "patch",
      "secret",
      "openbot-backup-db",
      "--type=merge",
      "-p",
      JSON.stringify({ data: { DATABASE_URL: fullDatabaseUrl } }),
    );
    kubectl("-n", SYSTEM, "rollout", "restart", "deployment/openbot-agent");
  });

  test("inside the window: backs up first, then upgrades and verifies", async () => {
    // From before Flux moves until the new release is verified, how many ready addresses the
    // server's Service has. The agent restarted at the end of the last test is still coming up.
    const serving = watchServing();
    // Stopped when the test ends, however it ends: a wait below that never ends never reaches a
    // `finally`.
    atTestEnd(() => serving.stop());
    await until("the first sample", () => serving.samples.length > 0);
    const pinnedAtStart = pinned();
    service.window = { weekday: 0, startUtc: "00:00", hours: 168 };
    await until(`${to.version} installed and verified`, () => {
      notFailed(to.version);
      const last = latest();
      return (
        last?.openbot.version === to.version && last.upgrade.state === "idle"
      );
    });
    await serving.stop();
    expect(pinned()).toBe(to.digest);

    const state = json<{ data: Record<string, string> }>(
      "-n",
      SYSTEM,
      "get",
      "configmap",
      "openbot-agent-state",
    ).data;
    const journal = JSON.parse(state["journal.json"] ?? "{}");
    expect(journal.phase).toBe("accepted");
    expect(journal.fromVersion).toBe(from.version);
    expect(journal.toVersion).toBe(to.version);
    expect(journal.backupReference).toMatch(/^openbot-/);

    // Without declared downtime the server is never stopped: not for the backup, not while the
    // release migrates, not while the new pods replace the old. Sampling began before Flux moved.
    const toManifest = JSON.parse(to.manifest);
    const fromManifest = JSON.parse(from.manifest);
    console.log(
      `upgrade ${from.version} -> ${to.version}: database ${fromManifest.compatibility.database.to} -> ${toManifest.compatibility.database.to}, requiresDowntime ${toManifest.upgrade.requiresDowntime}, ${serving.samples.length} samples, fewest ready endpoints ${Math.min(...serving.samples.map((s) => s.ready))}`,
    );
    if (!toManifest.upgrade.requiresDowntime) {
      expect(pinnedAtStart).toBe(from.digest);
      expect(journal.previousReplicas).toBeUndefined();
      expect(serving.samples.length).toBeGreaterThan(10);
      expect(serving.samples.filter((sample) => sample.ready === 0)).toEqual(
        [],
      );
    } else expect(journal.previousReplicas).toBeGreaterThan(0);

    const job = json<{
      status: { succeeded?: number; completionTime?: string };
    }>(
      "-n",
      SYSTEM,
      "get",
      "job",
      journal.backupReference.replace(/^openbot-/, "openbot-backup-"),
    );
    expect(job.status.succeeded).toBe(1);
    const logs = kubectl(
      "-n",
      SYSTEM,
      "logs",
      `job/${journal.backupReference.replace(/^openbot-/, "openbot-backup-")}`,
    );
    expect(logs).toMatch(/verified: \d+ tables/);

    // The backup finished before Flux applied the new release.
    const release = json<{
      status: {
        history: {
          chartVersion?: string;
          digest?: string;
          lastDeployed?: string;
          firstDeployed?: string;
        }[];
      };
    }>("-n", SYSTEM, "get", "helmreleases.helm.toolkit.fluxcd.io", "openbot");
    const upgraded = release.status.history[0];
    expect(Date.parse(job.status.completionTime ?? "")).toBeLessThan(
      Date.parse(upgraded?.lastDeployed ?? upgraded?.firstDeployed ?? ""),
    );

    // The running server is the new release's image, by digest.
    const manifest = JSON.parse(to.manifest);
    const digest = manifest.artifacts.images.openbot.reference.split("@")[1];
    const deployments = json<{
      items: {
        spec: {
          template: { spec: { containers: { name: string; image: string }[] } };
        };
      }[];
    }>(
      "-n",
      PRODUCT,
      "get",
      "deployment",
      "-l",
      "app.kubernetes.io/instance=openbot,app.kubernetes.io/component=server",
    ).items;
    expect(
      deployments[0]?.spec.template.spec.containers.find(
        (c) => c.name === "server",
      )?.image,
    ).toEndWith(`@${digest}`);
  });

  test("a signed rollback is refused when the release policy says restore-backup", async () => {
    expect(JSON.parse(to.manifest).upgrade.recovery).toBe("restore-backup");
    const command = await service.command({
      id: `rollback-${Date.now()}`,
      kind: "rollback",
      args: {},
    });
    const result = await until("the rollback's result", () =>
      service.results.find((entry) => entry.commandId === command.id),
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("policy: restore-backup needs a person");
    expect(pinned()).toBe(to.digest);
  });

  test("a command signed for another install is refused, and one for this install runs", async () => {
    const theirs = await service.command({
      id: `theirs-${Date.now()}`,
      kind: "resume",
      args: {},
      installId: crypto.randomUUID(),
    });
    const mine = await service.command({
      id: `mine-${Date.now()}`,
      kind: "resume",
      args: {},
    });
    // Both go out in one reply, so once this install's is answered, the other was read too.
    const result = await until("this install's command answered", () =>
      service.results.find((entry) => entry.commandId === mine.id),
    );
    expect(result.ok).toBe(true);
    expect(service.bound.at(-1)).toBe(true);
    expect(
      service.results.find((entry) => entry.commandId === theirs.id),
    ).toBeUndefined();
  });

  test("after a failed upgrade and a person's recovery, Flux is pinned back to the accepted release", async () => {
    service.window = { weekday: 0, startUtc: "00:00", hours: 168 };
    // The return below resets the broken build's short deadline only if the accepted release's chart
    // declares its own (declaresDeadline).
    expect(declaresDeadline(to)).toBe(true);
    // A release whose image does not exist, upgradable from the accepted one.
    const broken = brokenBuild(to, pki.directory, (manifest) => {
      manifest.upgrade.fromVersions = [to.version];
      manifest.compatibility.database.from = [
        manifest.compatibility.database.to,
      ];
    });
    const version = broken.version;
    const missing = MISSING_IMAGE;

    // The failed upgrade fails on its own (failsOnItsOwn), so the product timeout stays the person's
    // 20 minutes, and the return to the accepted release runs under it too. That return waits on
    // more than its images: each chart version moves the bundled PostgreSQL's pod template, so both
    // upgrades restart the database, and Intelligence's migration Job, started beside it, can spend
    // one try's connection on the old pod's address until the kernel gives up on it. Measured on CI
    // on 2026-12-12: 134 s for that try, then 10 s of the Job's back-off and 3 s for the try that
    // ran, 153 s in all; a 90 s timeout here failed the return, and the run with it.

    const state = agentState;
    const journal = agentJournal;
    const backups = backupJobs;
    const backupsBefore = backups().length;
    const history = releaseHistory;
    // The failed first install left broken revisions of its own; only this upgrade's count here.
    const revisionBefore = Math.max(
      ...history().map((entry) => entry.revision),
    );

    await desire(broken);
    const failed = await until(
      "the failed upgrade journaled as recovery-required",
      () => {
        const entry = journal();
        return (
          entry.toVersion === version &&
          entry.phase === "recovery-required" &&
          entry
        );
      },
    );
    expect(failed.databaseMayHaveChanged).toBe(true);
    // Failed on its own deadline, not by waiting out the product's 20 minutes.
    expect(serverProgress()).toBe("ProgressDeadlineExceeded");
    expect(failed.backupReference).toMatch(/^openbot-/);
    expect(backups()).toHaveLength(backupsBefore + 1);
    await until(
      "recovery-required in the heartbeat",
      () => latest()?.upgrade.state === "recovery-required",
    );
    // Flux attempted the failed chart once. A failure-count reset sent with the new digest made
    // helm-controller upgrade to it a second time straight after the first attempt failed. A few
    // more heartbeats first, so a second attempt has had the time to start before it is counted.
    await moreHeartbeats(3);
    const brokenAttempts = () =>
      history().filter(
        (entry) =>
          entry.revision > revisionBefore && entry.chart.includes("-broken"),
      );
    expect(brokenAttempts()).toHaveLength(1);
    // Left as it failed: Flux on the failed chart, the pins naming the missing image.
    expect(pinned()).toBe(broken.digest);
    expect(
      kubectl(
        "-n",
        SYSTEM,
        "get",
        "configmap",
        "openbot-agent-pins",
        "-o",
        "json",
      ),
    ).toContain(missing);

    // The person recovers as the journal says. The failed release's image never ran, so the
    // database is the one the accepted release left and restoring the backup changes nothing here.
    // The desired version goes back to the accepted release, then journal.json is removed.
    const recoveredAt = Date.now();
    await desire(to);
    kubectl(
      "-n",
      SYSTEM,
      "patch",
      "configmap",
      "openbot-agent-state",
      "--type=json",
      "-p",
      JSON.stringify([{ op: "remove", path: "/data/journal.json" }]),
    );

    await until(`Flux pinned back to ${to.version}, verified`, () => {
      notFailed(to.version);
      const last = latest();
      return (
        pinned() === to.digest &&
        journal().phase === "accepted" &&
        last?.openbot.version === to.version &&
        last.upgrade.state === "idle" &&
        last.flux.helmReleases[0]?.ready === true
      );
    });
    const restored = journal();
    expect(restored.fromVersion).toBe(`chart ${broken.digest}`);
    expect(restored.toVersion).toBe(to.version);
    expect(restored.backupReference).toBe("none");
    // Returning to the accepted release takes no second backup, and the failed chart was never
    // tried again on the way.
    expect(backups()).toHaveLength(backupsBefore + 1);
    expect(brokenAttempts()).toHaveLength(1);
    // A failed upgrade of a working install is never uninstalled: the revisions before it are still
    // in Helm's history (Flux.uninstallNeverDeployed touches only a release that never once
    // deployed; Flux keeps the last few revisions, so at least one).
    expect(
      history().filter((entry) => entry.revision <= revisionBefore).length,
    ).toBeGreaterThan(0);

    const release = json<{
      status: {
        lastAttemptedRevisionDigest?: string;
        conditions?: { type: string; status: string }[];
      };
    }>("-n", SYSTEM, "get", "helmreleases.helm.toolkit.fluxcd.io", "openbot");
    expect(release.status.lastAttemptedRevisionDigest).toBe(to.digest);
    expect(
      release.status.conditions?.find((c) => c.type === "Ready")?.status,
    ).toBe("True");
    const accepted = JSON.parse(state()["state.json"] ?? "{}");
    expect(accepted.accepted.version).toBe(to.version);
    expect(accepted.accepted.digest).toBe(to.digest);

    // Every workload of the release was restarted after the recovery. A restore repoints the
    // release at a new database server; the upgrade rewrites the connection Secrets, but a
    // workload whose pod template does not change (Intelligence's) would keep the old server's
    // address it read at start and go on writing there.
    const workloads = json<{
      items: {
        kind: string;
        metadata: { name: string };
        spec: {
          template: { metadata: { annotations?: Record<string, string> } };
        };
      }[];
    }>(
      "-n",
      PRODUCT,
      "get",
      "deployment,statefulset",
      "-l",
      "app.kubernetes.io/instance=openbot",
    ).items;
    expect(workloads.length).toBeGreaterThan(1);
    // One minute of slack for the cluster's clock against this machine's.
    const restarted = (annotations?: Record<string, string>) =>
      Date.parse(annotations?.["kubectl.kubernetes.io/restartedAt"] ?? "") >=
      recoveredAt - 60_000;
    expect(
      workloads
        .filter((w) => !restarted(w.spec.template.metadata.annotations))
        .map((w) => `${w.kind}/${w.metadata.name}`),
    ).toEqual([]);

    // The server runs the accepted release's image again, with its replicas back.
    const image = JSON.parse(to.manifest).artifacts.images.openbot.reference;
    const server = json<{
      items: {
        spec: {
          template: { spec: { containers: { name: string; image: string }[] } };
        };
        status: { readyReplicas?: number };
      }[];
    }>(
      "-n",
      PRODUCT,
      "get",
      "deployment",
      "-l",
      "app.kubernetes.io/instance=openbot,app.kubernetes.io/component=server",
    ).items[0];
    expect(
      server?.spec.template.spec.containers.find((c) => c.name === "server")
        ?.image,
    ).toEndWith(`@${image.split("@")[1]}`);
    expect(server?.status.readyReplicas ?? 0).toBeGreaterThan(0);
    // No pod is left on the missing image: the StatefulSet pod the failed release started was
    // deleted so the StatefulSet could roll back (Kubernetes' forced rollback).
    expect(kubectl("-n", PRODUCT, "get", "pods", "-o", "json")).not.toContain(
      missing,
    );
    // The returned server runs on the chart's own deadline again, not the broken build's.
    expect(serverProgress()).not.toBe("ProgressDeadlineExceeded");
  });
});
