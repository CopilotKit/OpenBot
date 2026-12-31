# CopilotKit management on Kubernetes

A self-hosted team install of OpenBot on Kubernetes connects to CopilotKit's management service by
default. This page says when that happens, what a trial and an annual license share with CopilotKit, how
to turn it off (a [trial license](#on-a-trial-license) always reports, and the [monthly
plan](#turning-it-off) stays connected), and how to let CopilotKit run your upgrades, which is a
separate step you take on purpose. It applies to the charts published from the release after v1.1.2;
earlier charts install no agent.

## On a trial license

A trial license always reports to CopilotKit, from the first start until it ends. Whoever takes the
trial agrees to that before the key is issued. An annual license keeps every choice on this page.

**What a trial shares with CopilotKit:**

- **Connection:** the license key itself (it names the organization and a contact email), the
  install's host name and address.
- **Check-in every minute:** OpenBot and chart versions, which parts are running and healthy, upgrade
  state.
- **Health metrics every minute:** request rates and speed, database connections, pod state. No logs.
- **Usage, as counts only:** people (total, new, active by day, week and month, invites accepted and
  those routines ran for), organizations, Bots, runs (what started them, from which app and how they
  ended), retention.
- **Token counts** per organization id, provider and model. No cost, no person, no team.
- **Events from CopilotKit's runtime**, the library that runs your Bots: that OpenBot started, and that
  a run was asked for, started, ended or failed. They carry an id from your license key, so CopilotKit
  can tell which customer's license they came from ([every field](#events-from-copilotkits-runtime)).
- **Results of commands** CopilotKit sends (a restart, a support bundle, which stays in your cluster).
- **Bug reports**, only when a person sends one: what they wrote, any files they chose to attach, the
  page they were on, their browser, the app and server versions, and the ids, models, times and
  outcomes of their Bot runs and failed requests just before it. It has ids for this install, the
  organization and the person, and OpenBot adds no name, email address or message.
- **Requests for more time**, only when an admin sends one: their name, their email address and the
  message they added.

**Never sent:** conversations, files, prompts or secrets. Only a bug report and a request for more time
carry anything a person wrote, and only what they chose to send. A self-hosted install sends nobody's
name or email address, apart from the contact email in the license key, and an admin's own when they
ask for more time.

**What an annual license shares with CopilotKit** is less, and all of it can be turned off:

- **Connection:** the license key itself (it names the organization and a contact email), the
  install's host name and address.
- **Check-in every minute:** OpenBot and chart versions, which parts are running and healthy, upgrade
  state.
- **Events from CopilotKit's runtime**, the library that runs your Bots: that OpenBot started, and that
  a run was asked for, started, ended or failed. They carry an id from your license key, so CopilotKit
  can tell which customer's license they came from ([every field](#events-from-copilotkits-runtime)).
- **Results of commands** CopilotKit sends (a restart, a support bundle, which stays in your cluster).
- **Bug reports** and **requests for more time**, only when a person sends one, as on a trial.

Usage counts, token counts and health metrics are sent on an annual license only if you also install the
separate agent for managed upgrades ([below](#letting-copilotkit-run-your-upgrades)). What is never
sent is the same as on a trial.

**Nobody has to approve it.** The trial's terms are the approval, so OpenBot connects by itself when
it starts, with no code.

**It can't be turned off or sent elsewhere**, except the events from CopilotKit's runtime, which
[one setting](#events-from-copilotkits-runtime) turns off on a trial too. Admin → Managed updates says
**Required on a trial** in place of Stop and Disconnect, and the server refuses both. Each of these
has to stay as it is by default. When one isn't, the chart refuses to install where the license is in
its values, and otherwise the server refuses to start. Either way, one sentence names the setting and
the value it needs (`kubectl describe pod` shows the server's):

| Setting (`openbot.` in front on the bundle) | Needs |
| --- | --- |
| `management.enabled` | `true` |
| `management.agent.enabled` | Unset or `true`, or `false` with the [agent's own release](#letting-copilotkit-run-your-upgrades) installed |
| `server.managementEnrollment.enabled` | `true` |
| `config.productAnalytics` | `true` |
| `config.bugReports.enabled` | `true` |
| `server.managementEnrollment.enrollUrl`, `config.bugReports.url`, `openbot-agent.enrollment.url` | Unset, or CopilotKit's own address, `https://enroll.bot.copilotkit.ai` |
| `openbot-agent.management.url` | Unset, or CopilotKit's own address, `https://fleet.bot.copilotkit.ai` |
| `openbot-agent.paused` | `false` |
| `openbot-agent.embedded`, `openbot-agent.namespaceOverride` | Unset |
| `openbot-agent.enrollment.serverUrl` | Unset, or the server's own internal address where you renamed it or moved its port |
| `openbot-agent.enrollment.trustCa`, `openbot-agent.otel.trustCa` | Unset: CopilotKit's certificates come from a public authority |
| `openbot-agent.heartbeatIntervalSeconds` | `120` or less (`60` by default) |
| `openbot-agent.otel.enabled`, `openbot-agent.otel.serverMetrics.enabled` | `true` |
| `openbot-agent.otel.serverMetrics.port` | `internal-status` |
| `openbot-agent.otel.interval` | `120s` or less, in seconds (`60s` by default), `1m` or `2m` |
| `openbot-agent.otel.namespaces` | Empty, or a list with OpenBot's own namespace in it |

The server refuses the same in its own variables: `OPENBOT_MANAGEMENT_ENABLED`,
`OPENBOT_MANAGEMENT_ENROLL_URL`, `OPENBOT_PRODUCT_ANALYTICS_ENABLED`, `OPENBOT_BUG_REPORTS` and
`OPENBOT_BUG_REPORTS_URL`.

**CopilotKit can run your upgrades on a trial too**, through the agent's own release
([below](#letting-copilotkit-run-your-upgrades)). Once the default agent is left out, OpenBot starts
on a trial only while that release is installed and not `paused`, and it always reports to CopilotKit
as the default agent does:

| Setting of the `openbot-agent` release | On a trial |
| --- | --- |
| `enrollment.url`, `enrollment.trustCa`, `heartbeatIntervalSeconds` | Any. The agent checks in with CopilotKit about every two minutes or more often, whatever they say. |
| `management.url` | Unset, or CopilotKit's own address, `https://fleet.bot.copilotkit.ai` |
| `enrollment.serverUrl` | Your server's internal address |
| `otel.enabled`, `otel.serverMetrics.enabled` | `true` |
| `otel.serverMetrics.port` | `internal-status` |
| `otel.interval` | `120s` or less, in seconds (`60s` by default), `1m` or `2m` |
| `otel.namespaces` | Empty, or a list with OpenBot's own namespace in it |
| `otel.trustCa` | `false` |

When one isn't, the OpenBot server refuses to start and names it, as above. Changing one never stops
a server that is running: it counts when a server next starts. Until then CopilotKit sees that the
reports stopped.

**Pausing that release on a trial can take OpenBot down.** While it is `paused`, the servers already
running keep serving, but one that restarts or moves to another node doesn't start again until you
unpause it (`paused=false` on that release; the server prints the command). Once every server has
restarted, none is left. Don't pause it for longer than you need.

**A trial can upgrade like any other install.** With the default agent there is nothing else to do. If
the agent is a release of its own, upgrade that one first, then OpenBot:

```sh
helm upgrade openbot-agent oci://ghcr.io/copilotkit/charts/openbot-agent -n openbot-system \
  --version <release> --reset-then-reuse-values
```

When CopilotKit runs your upgrades, the agent does this itself, unless you set
`selfUpgrade.enabled=false`. The order matters because an `openbot-agent` release older than 1.3.3
doesn't tell OpenBot that it is there, so on a trial OpenBot 1.3.3 or later doesn't start beside it. In
the other order, `helm upgrade` stops before it changes anything and prints this command, and the same
upgrade goes through after it. Argo CD, `helm template` and `--dry-run=client` can't check that: there
the new servers wait and say the same, the old ones keep serving, and the new ones start once the
agent's release is upgraded. Don't set `management.agent.enabled=true` while you have that release:
Helm refuses it, because the agent belongs to the other one.

If CopilotKit's upgrade is the one that stopped, upgrade the agent's release in the same way. OpenBot
then goes on to the new release by itself.

**A network that blocks CopilotKit doesn't stop a trial.** OpenBot starts and keeps running, and
tries to reach CopilotKit again by itself. CopilotKit sees only that no install is reporting for that
trial, not why.

**A trial outside Kubernetes** (one container run by hand, or Docker Compose) has no management agent,
so it never connects. It is treated like a blocked network: OpenBot starts and keeps running, and
CopilotKit sees only that no install is reporting for that trial. Only a setting that is switched off
(`OPENBOT_BUG_REPORTS=off`, `OPENBOT_PRODUCT_ANALYTICS_ENABLED=false`) keeps it from starting.

When the trial becomes a paid license, a connected OpenBot gets the new key by itself, and shows its end
date without a restart. What it shares changes only when OpenBot next starts: until then, on an annual
license, Admin → Managed updates says **Shared until OpenBot restarts**. Restart OpenBot once (or put
the new key in by hand, and restart) and every setting above is yours, and Disconnect is back in Admin.
The monthly plan stays connected.

## When it connects

The `openbot` chart (and `openbot-bundle`, which installs it) installs the management agent into the
namespace `openbot-system` (`management.enabled`, on by default). The OpenBot server then asks to
connect the install by itself, with its CopilotKit license, when it starts, and again every hour
until it is connected. Either way there is nothing to install: the agent finishes by itself.

If CopilotKit's service can't be reached, OpenBot asks again after a minute, then waits twice as
long each time, up to an hour. If the service refuses the license (it isn't valid, or it doesn't
include managed updates), asking again wouldn't change the answer, so OpenBot stops asking. It asks
again when it restarts, for example with a new license, or when an admin presses Connect.

On a trial license nobody approves anything ([above](#on-a-trial-license)). On any other, whether an
admin approves the install first depends on the OpenBot server's version:

- **A server that asks for approval.** A license alone connects nothing: an admin of the
  organization the license belongs to approves the install once, at CopilotKit's approval page.
  Admin → Managed updates shows the code and a link to the page, and the page also lists every
  install of the organization that is waiting, with its name and address. The request waits a day
  for that approval; OpenBot then asks again with a new code.
- **A server that doesn't (1.2.16 and earlier).** CopilotKit's service accepts a valid team license
  at once. There is no code to approve, and Admin → Managed updates goes straight to Connecting.

It never connects:

- on OpenBot Desktop, whose own install runs OpenBot with Docker Compose, not the chart, and has
  no agent;
- on the personal edition (`OPENBOT_EDITION=personal`), where the server never enrolls;
- on OpenBot Cloud by itself: CopilotKit's operators enroll it and run its agent as an `openbot-agent`
  release of its own (the chart refuses the agent inside the product release there, so set
  `management.agent.enabled=false`), and its admins are not offered Managed updates;
- without a license (`COPILOTKIT_LICENSE_TOKEN`, the chart's `secrets.licenseToken`), or with one
  that isn't a team license: the service refuses it, nothing connects, and OpenBot stops asking
  until it restarts;
- once you opt out with `management.enabled=false`, or an admin presses Disconnect (see
  [Turning it off](#turning-it-off)), on any license but a trial or the monthly plan.

Once enrolled, the agent collects a one-time token from the server's internal port, proving who it
is with a projected service account token. It makes its own key, gets its certificate, and keeps
both in the Secret `openbot-agent-credentials`. The key never leaves the cluster.

## What leaves your cluster

Every connection starts inside your cluster. Nothing calls in.

**The agent's heartbeat**, every minute (plus up to 10% jitter), to `https://fleet.bot.copilotkit.ai`
over mutual TLS. Its fields are fixed in [`shared/management-contract.ts`](../shared/management-contract.ts)
(`Heartbeat`), and the service refuses a heartbeat that carries any other field:

- the install id, the agent's version, and the cloud you set (`aws`, `azure`, `gcp` or `other`);
- OpenBot's version and chart version, the Intelligence chart's version, and the image digest of
  each container in OpenBot's namespace, keyed by workload and container name;
- the last database migration the server applied;
- each Deployment and StatefulSet in OpenBot's namespace, by name, with its ready and desired
  replica counts;
- the upgrade state (`idle`, `waiting-window`, `backing-up`, `upgrading`, `verifying`,
  `recovery-required` or `paused`), the target version, and one line on the current or last
  operation;
- whether upgrades are set up (`on` or `not-set-up`);
- with upgrades set up, the readiness, reason and message of the Flux HelmRelease that installs
  OpenBot.

Beside those, its headers say what this version of the agent is able to do: which signed commands it
can read, and that it can report usage. The last is sent on every license and says nothing about your
install; whether usage is sent depends on the license. Once upgrades are set up,
they also name the release manifest it already holds and the agent chart it runs from.

**Command results.** The service can send two commands to the default agent: restart a workload,
and write a support bundle. A command runs only if CopilotKit's Ed25519 signature on it verifies, it
names your install under that signature, and it hasn't expired. A command runs once: the agent keeps
the id of every command it ran until that command expires, at most 7 days after it was issued. The
agent answers with the command's id, whether it worked, and one line saying why. A support bundle is
written to a volume in your cluster and is never uploaded.

**The server's enrollment calls**, to `https://enroll.bot.copilotkit.ai`: your license token, a name
for the install (the host of OpenBot's address), OpenBot's address, and a random id the server makes
once for the install. The server then reads the install's status from there for Admin, and tells the
service when an admin disconnects. The agent sends it only a certificate request.

**The license's renewal**, to the same address: once connected, the server asks each hour (every few
minutes in the license's last day) whether its license was renewed, with the license token and the
credential it got when it was connected. It takes the renewal by itself, with no restart. An install
that isn't connected never asks: put its new license in by hand.

**On a trial license, usage and health too.** An install on a trial license also reports, after each
heartbeat and over the same connection:

- each day's counts: people, organizations and Bots in total and new, invitations accepted, how many
  people were active that day, week and month, runs by what started them, by where they came from (the
  web app, OpenBot Desktop, the API or elsewhere) and by how they ended, and how many of each week's
  new people came back;
- each day's token counts, by organization (its opaque id, never its name), model provider and model;
- health: request rate, errors and latency by route pattern, database reachability and connection
  counts, refused sign-ins, and the readiness and restarts of OpenBot's pods, each named by the random
  id Kubernetes gave it.

No person is named, by name, address or id. The server makes the report. On an annual license the
default agent sends its heartbeat alone, and a trial that becomes one stops reporting as soon as OpenBot
starts on the new key. The day's counts are worked out once an hour, so the first ones can come up to an
hour after OpenBot starts; health comes with the first heartbeats. When CopilotKit can't be reached,
OpenBot runs as it did and nothing is stored up. The next report carries today's and yesterday's counts
whole, so an outage that ends by the end of the next day (UTC) loses none of them; the days a longer one
missed go with the next OpenBot release you install.

**Metrics on any license, once upgrades are set up.** The `openbot-agent` release you install to set
up upgrades (below) also runs an OpenTelemetry Collector that sends the health metrics on its
allowlist: request rate, errors and latency, database reachability and connection pool, pod restarts
and readiness, and CPU and memory. Any other metric is dropped, and any label that could name a
person, an organization or a tenant is removed before it leaves. No logs or traces are read or sent.
`otel.enabled=false` on that release turns it off.

The day's usage and token counts go with those metrics, the same ones as on a trial. On an annual
license, `config.productAnalytics=false` turns them off.

### Events from CopilotKit's runtime

OpenBot runs its Bots with CopilotKit's open source runtime, `@copilotkit/runtime`. That library sends
its own events, on a trial and on a paid license, from OpenBot's server to
`https://telemetry.copilotkit.ai`:

- OpenBot started;
- a run was asked for, or a page connected to a conversation;
- a run started, ended, or failed, with a fixed code in place of the error's words;
- which agent framework a Bot uses, from a fixed list, with its adapter's version and whether it is
  reached over HTTP.

Each one also carries the time, the library's name and version, that it came from OpenBot, how it was
sampled, and the id of your license, which is in the license key. So CopilotKit can tell which
customer's license an event came from. None carries what anybody wrote, a person, a Bot's name, a
conversation or a secret. With [product telemetry](TELEMETRY.md) on, they carry the deployment's id too.

You can turn them off, on any license. None of the other settings on this page does it: not
`management.enabled=false`, and not Disconnect. Set this in your values, then upgrade:

```yaml
openbot: # on the openbot chart, leave this line out and move the rest left
  config:
    extraEnv:
      - name: COPILOTKIT_TELEMETRY_DISABLED
        value: "1"
```

If your values already have a `config.extraEnv` list, add the entry to it. The same setting turns off
product telemetry.

**What never leaves:** conversations, messages, files, prompts, Bot settings, secrets, logs and
database contents, and people's names or email addresses, apart from the contact email in the license
key, and an admin's own when they ask for more time. The agent never reads Secrets in OpenBot's
namespace, and logs no token, key or certificate.

## What it does in your cluster

By default it does not upgrade anything. No Flux is installed, and a cluster that already runs Flux
is not touched: no CRD, controller or Flux object is created, changed or removed. The agent reports
`upgrades: not-set-up`. It refuses pause, resume and rollback, and a version the service asks for
waits, until you set upgrades up.

## Turning it off

Not on a trial license, which [always reports](#on-a-trial-license).

Nor on the [monthly plan](using-openbot.md#when-your-company-pays-for-openbot-by-the-month), which
renews its license over this connection. Managed updates has no Stop or Disconnect there, and Helm
refuses `management.enabled=false` and says what to set. If you keep the license in a Secret of your
own, Helm doesn't check it, so the new server refuses to start and says the same in its log and in
`kubectl describe pod`. An annual license can turn it off.

**With Helm.** This installs no agent, removes the internal port's network policy peer for it, and
tells the server not to enroll (`OPENBOT_MANAGEMENT_ENABLED=false`):

```sh
helm upgrade openbot <chart> --reuse-values --set management.enabled=false          # openbot chart
helm upgrade openbot <chart> --reuse-values --set openbot.management.enabled=false  # openbot-bundle
```

An install opted out this way makes no connection to `fleet.bot.copilotkit.ai`. The runtime's own
events have [a switch of their own](#events-from-copilotkits-runtime). The namespace
`openbot-system` and the Secret `openbot-agent-credentials` stay; delete them if you want nothing
left. The agent was part of the `openbot` release, so that upgrade removed it and there is no
`openbot-agent` release to uninstall. To have CopilotKit retire the install and revoke its
certificate too, press Disconnect in Admin → Managed updates. If you had set upgrades up, the
`openbot-agent` release is still there: uninstall it first (see the end of this page).

Admin → Managed updates still shows, so an admin can connect by hand later. To hide it as well, also
set `server.managementEnrollment.enabled=false` (`openbot.server.managementEnrollment.enabled=false`
on the bundle).

**From Admin.** An admin presses Disconnect on Admin → Managed updates. OpenBot retires the install
at CopilotKit's service, which revokes the agent's certificate, so the service refuses the agent
from then on. The choice is kept: the server doesn't connect by itself again, after a restart or an
upgrade, until an admin presses Connect. The agent's pod stays until you also opt out with Helm.

## Admin → Managed updates

Only admins of the organization `default` see this screen, and only on a team install you run
yourself in a cluster the chart set up. Elsewhere it says **Not available here**. On a trial license
it also shows **Required on a trial**, with what is and is never shared, and offers no Stop, Cancel
or Disconnect. When that trial has become an annual license, it says **Shared until OpenBot restarts**
instead, until you restart OpenBot. It shows one of these states:

| State | What it means | What you can do |
| --- | --- | --- |
| **Not connected** | Nothing is connected yet. With the chart's agent, OpenBot tries again every hour. | Connect, to try now. |
| **Approve the code** | Only on a server that asks for approval. OpenBot asked to connect. An admin of the organization your license belongs to approves the code at CopilotKit's page. | Open the approval page. Stop, and OpenBot doesn't ask again by itself. |
| **Connecting** | OpenBot is connecting. After a code was approved, it says so. The page updates itself. | Stop. OpenBot then doesn't try again by itself. |
| **Connected** | Status (Connected, or Not reporting when the agent has gone quiet), last heartbeat, agent version, whether upgrades are on or not set up (with a link to this page), the maintenance window, and the install id. | Disconnect, under Turn off managed updates. |
| **Turned off** | An admin disconnected or stopped, or, on a server that asks for approval, declined the code at CopilotKit's page. OpenBot doesn't connect by itself. | Connect, to turn managed updates back on. |
| **Not in your license** | The license doesn't include managed updates. OpenBot doesn't ask again by itself until it restarts. | Get in touch with CopilotKit. |

With `management.enabled=false`, Connect takes two steps instead: **Step 1 of 2: approve the code**,
at CopilotKit's page, signed in as an admin of the organization your license belongs to, then **Step
2 of 2: install the management agent**, with one `helm install` command that holds nothing secret.
After that, Disconnect asks you to uninstall that agent's `openbot-agent` release with Helm first.

## Letting CopilotKit run your upgrades

Upgrades run through the `openbot-agent` release, which brings Flux's source and Helm controllers,
limited to `openbot-system`. It takes over from the default agent with the same certificate, so the
install keeps its identity: there is never a second agent or a second install.

Once set up, the agent upgrades only to a release the service names, and only inside the maintenance
window: the one agreed with CopilotKit (by default Tuesdays, 14:00 to 18:00 UTC), and yours too if
you set one in the agent's `window` value. Before an upgrade that changes the database, it checks
that the backup settings name the database OpenBot actually uses, then takes a verified backup. If
the check fails, it changes nothing and stops for a person. It never rolls back by itself.

**OpenBot keeps serving during an upgrade.** The backup runs while OpenBot serves, and the new
release replaces the servers one by one, its database changes first: every release keeps working on
the database the next one leaves. Only a release that says it needs downtime (rare, and named in its
changelog) stops OpenBot for the backup and the upgrade.

**Every chart is signature-checked first.** OpenBot signs each release's charts with its own cosign
key (the public key is [`docs/cosign.pub`](cosign.pub)), and the `openbot-agent` chart carries that
key, so the check is on with nothing to set up. Before an upgrade touches anything, the agent has Flux
verify the new chart's signature; a chart that is unsigned or signed with another key is refused, and
the agent's one-line status says which chart and why. Flux checks it again each time it pulls the
chart. For a mirror whose charts you sign with your own key, set `product.verify.publicKey` (or
`product.verify.secretRef`, a Secret holding `cosign.pub`); to turn the check off for a mirror whose
charts carry no signature you can check, set `product.verify.enabled=false`.

**What to install is signed too.** The release it moves to, with its chart digest, its image and the window, comes from a desired
state CopilotKit signs with the same key as commands. The signature covers every field of it but the
release manifest's text, which the signed `releaseManifestSha256` binds instead, so what is signed
stays small however long a manifest grows. The agent acts on it only if:

- the signature verifies;
- the release manifest's bytes hash to the signed `releaseManifestSha256`;
- it names this install;
- it hasn't expired;
- its counter isn't below the last one the agent accepted. The agent keeps that counter in its
  state ConfigMap (`desired.json`).

The manifest crosses once. Each heartbeat names the SHA-256 of the manifest the agent already holds
(the `openbot-held-release-manifest` header), and while the desired release keeps that manifest,
replies leave its text out: the signed digest still binds it, and the agent uses the copy it holds.
A changed manifest, or an agent that has just started, gets the full text again.

The agent never moves to a release older than the one it runs: going back is the signed rollback
command, to the release it ran before. A refusal shows on the agent's status line in the heartbeat
and in its log.

**An upgrade that stopped and then finished by itself.** Flux can finish an upgrade after the agent
stopped waiting for it. The agent then records that release as accepted, and later upgrades go on. It
does so only when the release is the signed one, Flux says it is Ready, every server runs it and is
healthy, and all of that holds at two check-ins in a row. It changes nothing else, and never does this
while upgrades are paused. The console and the agent's log say that the release was already running.
Until then the status line says what is missing.

Servers that start slowly can come up after Flux has given up on the upgrade, and Flux doesn't try again
by itself. Once every server runs the signed release and is healthy, the agent asks Flux to run that same
upgrade once more. It asks once for a release, only inside the maintenance window, and only when Flux's
failure is for that exact chart and those exact values. No server restarts. If that try fails too, the
agent stops and the status line says why. Fix what it names, then run
`flux reconcile helmrelease openbot -n openbot-system --reset`.

**The agent upgrades itself first.** Each release names its own `openbot-agent` chart, and before
the product moves, inside the window, the agent moves its own release to it, so the release's agent
and metrics collector run the upgrade. Flux pulls that chart by its exact digest and checks its
signature with the same key as the product's. Then a short Job runs the command you would run by
hand, `helm upgrade openbot-agent <that chart> --reset-then-reuse-values --rollback-on-failure`, so
your values are kept exactly as you set them. A new agent that doesn't come up is put back as it was,
and the agent stops with its status at recovery-required and Helm's reason, until you clear it as
for a failed product upgrade. Nothing of OpenBot is touched by it. The Job runs as
`openbot-agent-upgrader`, namespace admin in `openbot-system` and the product namespace, with
nothing cluster-wide. Set `selfUpgrade.enabled=false` to keep the agent on the chart you installed.
An agent installed before this release names no chart, so it is never sent one: upgrade it once by
hand (`helm upgrade openbot-agent oci://ghcr.io/copilotkit/charts/openbot-agent -n openbot-system
--version <release> --reset-then-reuse-values`), and it looks after itself from then on.

1. **Your product values in a Secret.** Flux installs your release from these values, not from the
   ones Helm keeps, so put the values you install OpenBot with in a Secret in `openbot-system`
   (default name `openbot-values`, key `values.yaml`). From then on a new license key goes there too, in
   place of the old one, and OpenBot restarts with it by itself, which can take about 10 minutes. Then
   restart the backend
   (`kubectl --namespace openbot rollout restart deployment/openbot-intelligence-app-api`): until it
   restarts it stays on the old key, and some memory goes missing once that key has ended.
2. **How your database is backed up** before an upgrade that migrates it: `backup.kind`
   (`rds-snapshot`, `aurora-snapshot`, `azure-pg-backup`, `cloudsql-backup`, `alloydb-backup` or
   `command`) with its values, and the backup Job's cloud identity. Without it the agent refuses
   every such upgrade before touching anything.
3. **Take the default agent out of the product release**, keeping management on:

   ```sh
   helm upgrade openbot <chart> --reuse-values --set management.agent.enabled=false          # openbot
   helm upgrade openbot <chart> --reuse-values --set openbot.management.agent.enabled=false  # bundle
   ```

   On a trial license, leave `--wait` out and go straight on to step 4. OpenBot keeps serving from
   the server that is already running. The new one starts by itself, within about five minutes, once
   step 4 is done; until then `kubectl describe pod` shows that it needs the agent.

4. **Install the `openbot-agent` release**, pointing it at your server as the default agent was:

   ```sh
   helm install openbot-agent oci://ghcr.io/copilotkit/charts/openbot-agent -n openbot-system \
     --set managedUpgrades=true \
     --set enrollment.serverUrl=http://<release>-server-internal.<namespace>.svc:9464 \
     --values my-agent-values.yaml
   ```

   The agent finds `openbot-agent-credentials`, so it does not enroll again. It reports
   `upgrades: on`, and Admin → Managed updates shows Upgrades: On.

If a cluster already runs Flux, see the `openbot-agent` chart's README (`helm show readme`) before
step 4: install with `--skip-crds` (Helm 4 would otherwise rewrite your Flux's CRDs to the chart's
versions), and keep your Flux off `openbot-system`, where the controllers it installs work.

To stop managed upgrades again, `helm uninstall openbot-agent -n openbot-system` (OpenBot stays
installed and upgradable with plain Helm), then set `management.agent.enabled=true` on the product
release to have the default agent back, or `management.enabled=false` to opt out. On a trial license,
have the default agent back right away: until then a server that restarts waits for an agent.
