# Deployment

OpenBot ships as one container. It carries the app, the API that serves it, the engine new Bots run
on, and the browser the Bots drive, and it can carry its own PostgreSQL as well. It does what it does on a laptop.

```sh
# Every release publishes this image, so a deployment needs no clone and no build.
# `latest` is the most recent; a version tag such as `:v1.0.1` pins one.
image=ghcr.io/copilotkit/openbot:latest

# A database you already run.
docker run -p 3001:3001 --env-file .env "$image"

# Or one inside the container. Nothing else to provision.
docker run -p 3001:3001 --env-file .env \
  -e EMBEDDED_POSTGRES=on -v openbot-data:/var/lib/postgresql "$image"
```

The image is published, for `linux/amd64` and `linux/arm64`, and a deployment pulls it; this tree
does not build it. What a release publishes is digest-pinned in its `container-images.json`, and deploying those digests rather than a
moving tag is what [releasing.md](releasing.md) recommends.

## Checking an image's signature

OpenBot's images are signed with OpenBot's own key. The public half is [cosign.pub](cosign.pub), and
[cosign](https://docs.sigstore.dev/cosign/) checks an image against it before you deploy:

```sh
cosign verify --key docs/cosign.pub --insecure-ignore-tlog=true ghcr.io/copilotkit/openbot:main
```

The same command checks `ghcr.io/copilotkit/openbot-supervisor`, at any tag published from now on; images from v1.0.2 and earlier carry no
signature. The signatures are not recorded in a public transparency log, which is what
`--insecure-ignore-tlog=true` tells cosign to expect. The key is what proves the image is OpenBot's.

## What is in the image, and what is not

**In it:** the built app, the API, the TypeScript LangGraph engine new Bots run on
(`agent-langgraph-ts`), and Chromium. One port, 3001. The browser listens on 4100 inside the
container and is deliberately not published: it holds real logins and its only caller is the
process beside it. The engine listens on 4215 on the container's loopback only, for the same reason.

**PostgreSQL, if you ask for it.** `EMBEDDED_POSTGRES=on` starts one inside the container, creates
the database and the `vector` extension the first time, and runs the migrations on every start. It
listens on loopback only and is never published, so there is no password to manage.

Give it a volume at `/var/lib/postgresql` — the parent, not the data directory itself. Without one,
a redeploy takes the audit trail with it, and the audit trail is the product.

**Mount the parent, not `/var/lib/postgresql/data`.** On any platform whose volume is an ext4 mount,
and that is most of them, the mount arrives holding a `lost+found` directory. `initdb` will not
initialize into a directory that has anything in it, so mounting it directly on the data directory
leaves the cluster uncreated, and because `api` waits on `postgres`, the container
starts, the platform reports the deploy a success, and the URL serves a 502. Mounting the parent
leaves `data` as an ordinary subdirectory, which is what PostgreSQL asks for. A Docker named volume
works either way; a platform volume does not. Platforms that offer no persistent volume are the ones to
point at a managed database instead: set `DATABASE_URL` and leave `EMBEDDED_POSTGRES` off. The
`vector` extension must be available there, and the role in `DATABASE_URL` has to be the one that
creates it. The first migration creates it and migration `0010` drops it again, since nothing stores
vectors any more, and only the extension's owner can drop it. So do not enable it ahead of time as
an administrator: that leaves the migrations failing with `must be owner of extension vector`. RDS,
Cloud SQL and Azure Database all offer it; "Your own database" in the Helm guide that comes with
the `openbot` chart (`helm show readme`) has the grant each one needs.

**Not in it:**

**The supervisor.** It gives each person their own container, and each Isolated Bot one of its own,
which needs a Docker socket, which no serverless container platform permits. Without it, every Bot
shares the one computer, exactly as they do on a laptop with no supervisor configured. Each person's
Bots still keep their own browser profile and folder there, but a shared computer means shared files and
shared session between Bots, which is fine for a deployment where one team trusts its own Bots and
is not fine as a boundary between tenants.

**A routines worker.** None is needed: the server fires due routines itself, inside its own
process, so nothing has to be scheduled beside this container for a routine to fire. See
[routines.md](routines.md).

**The staged-attachment sweep.** A file dropped into the composer is stored before it is sent, and
the server reclaims the ones that never were: it deletes unsent attachments older than 24 hours,
inside its own process, so nothing has to be scheduled beside this container for that either.

Between sweeps, abandoned uploads accumulate in `attachments` up to a ceiling that is one
person's: **32 unsent files each**, counted across every channel and every composer session at once
and refused at the upload endpoint. A file is at most 8 MiB, so that is 256 MiB of staged blobs per
person who uploads, and that is the number to size storage against. It is **not** the eight files
the composer refuses a ninth on: that cap is counted over a bucket the client names in its own
request, so it bounds a client that plays along and nothing else, which is exactly why the
per-person ceiling was added behind it. The refusal a person sees on their 33rd staged file tells
them anything still unsent is cleared within a day, and the server's sweep is what keeps that true.

## Minimum size

Measured on the real image, one Bot, arm64.

| | Measured | Minimum | Recommended |
| --- | --- | --- | --- |
| Memory | 409 MB idle, 498 MB after three page loads, 548 MB after a snapshot | **2 GB** | **4 GB** |
| vCPU | 3 to 6 percent at rest, bursty while a page renders | **1** | **2** |
| Disk | 1.4 GB image | **4 GB** | 8 GB with room for `/workspace` |

**Why 2 GB when it measures at 550 MB.** That figure is one Bot with one page open. Every additional
concurrent page is roughly another 100 to 200 MB, and Playwright's own guidance is to allow about
1 GB per concurrent browser. 2 GB is the floor at which one person using it does not meet the OOM
killer; 4 GB is where a handful of Bots working at once stays comfortable.

**Do not configure shared memory.** Chromium is launched with `--disable-dev-shm-usage`, so it writes
to `/tmp` rather than `/dev/shm` and the 64 MB default is irrelevant. This matters because **AWS
Fargate does not support `sharedMemorySize` at all**; without that flag Chromium would crash there
and the fix would not be available.

## Required configuration

| Variable | |
| --- | --- |
| `DATABASE_URL` | PostgreSQL where this role can create the `vector` extension. Not needed with `EMBEDDED_POSTGRES=on` |
| an identity provider | `GOOGLE_OAUTH_*`, `MICROSOFT_OAUTH_*`, `OKTA_OAUTH_*` or `APPLE_OAUTH_*`, with `BETTER_AUTH_URL`, `BETTER_AUTH_SECRET` and `INITIAL_ADMIN_EMAILS`. See the README |
| `EMBEDDED_POSTGRES` | `on` to run the database inside the container. Off by default |
| `KEY_ENCRYPTION_KEY` | base64 32 bytes. `openssl rand -base64 32`. The example key is refused in production |
| `INTELLIGENCE_API_URL`, `INTELLIGENCE_GATEWAY_WS_URL`, `CPK_INTELLIGENCE_API_KEY` | CopilotKit Intelligence. A free plan is available and it can be self-hosted. The older `INTELLIGENCE_API_KEY` is still read |
| `COPILOTKIT_LICENSE_TOKEN` | optional. Managed Intelligence issues none; set it for a self-hosted Intelligence, which needs the same license on its own deployment too |
| a model key | `OPENAI_API_KEY`, or the provider you configured |
| `EMBEDDED_ENGINE` | `off` to run no engine in the container. On by default. See below |
| `EMBEDDED_COMPUTER` | `off` to run no browser in the container, so the server reaches a computer elsewhere through `AGENT_COMPUTER_URL` or a supervisor. On by default |

**A license, or a key Intelligence accepts, is required.** The server checks before it starts. With
`COPILOTKIT_LICENSE_TOKEN` set, the license must be valid and current; one that is not refuses to
start and never falls back to the key. With none set, the server asks the Intelligence at
`INTELLIGENCE_API_URL` whether it accepts the project key, waiting while that Intelligence is still
starting, and refuses to start when the key is missing or refused, or the address never answers.
Each refusal is one sentence that names the variable to fix. It then refuses an Intelligence older
than 0.16.0-rc.12, which lacks operations the server calls.

A license ends on the day it names. A server connected to CopilotKit
([managed-upgrades.md](managed-upgrades.md)) renews it by itself: it runs on the renewal with no
restart, and starts on it from then on, though `COPILOTKIT_LICENSE_TOKEN` still holds the first one.
The renewal is kept in OpenBot's database, encrypted with `KEY_ENCRYPTION_KEY`, and is checked as the
first license is: signed by CopilotKit, the same license, the same organization, and a later end. The
server gives it to the self-hosted Intelligence it runs on too. One too old to take it stays on the
first license. Once that one has ended, OpenBot and its Bots go on working, but memories only
Intelligence holds don't show, and a memory is found by its words and not by its meaning. OpenBot's log
says so, with what to do.

On the [monthly plan](using-openbot.md#when-your-company-pays-for-openbot-by-the-month) the server also
asks where the billing stands. While it is locked for want of a payment, the server runs, OpenBot is
[read-only](using-openbot.md#while-openbot-is-read-only), and no Bot starts until an admin pays.

A server that isn't connected keeps the license it was given. It keeps running past the end and
refuses to start after its next restart, so OpenBot tells its admins before then, with a way to ask for
more time and the steps to put in a new key:
[When your company's OpenBot license ends](using-openbot.md#when-your-companys-openbot-license-ends).
Where you set `COPILOTKIT_LICENSE_TOKEN` yourself, as with Docker Compose, replace its value and
restart OpenBot. Once a trial has ended and the License page has **Add a card**, add it first, then
[connect managed updates](using-openbot.md#when-your-company-pays-for-openbot-by-the-month): the new key
arrives by itself. Once any other license has ended: Need more time, or want to buy? Email
[sales@copilotkit.ai](mailto:sales@copilotkit.ai) for a new key.

`COMPUTER_TOKEN` is generated at start if you do not set one. Both processes that need it are inside
the container, so there is nothing to share it with.

`MANAGED_AGENT_AG_UI_URL` is not required here. The image does not carry the managed Bot
(`agent-langgraph-agui`). Leave it unset and the shipped Risk Analyst coworker is omitted rather than registered
against a host that is not there. Set it, with `MANAGED_AGENT_TOKEN`, only when a Bot is actually
reachable from this container. Unset it if your `.env` still has the laptop default
`http://127.0.0.1:4201/`.

**The TypeScript LangGraph engine runs inside the container.** New Bots run on
`agent-langgraph-ts`, and the image runs it beside the server with nothing to set: it generates the
tokens the two share (`MANAGED_AGENT_TOKEN`, `MODEL_GATEWAY_TOKEN`, `AGENT_TOOL_TOKEN`) when you have
not set them, tells the server where the engine is, and the engine reaches the model through the
server's model gateway, so no provider key sits in it. If the engine stops, it is started again, and
until it answers a person asking a Bot is told the engine isn't answering. A value you set yourself
is kept, `LANGGRAPH_TS_AG_UI_URL` included.

To run the engine elsewhere instead (its image is `ghcr.io/copilotkit/openbot-agent-langgraph-ts`),
set `EMBEDDED_ENGINE=off`, `LANGGRAPH_TS_AG_UI_URL` to its address, and `MANAGED_AGENT_TOKEN` and
`MODEL_GATEWAY_TOKEN` on both. Without an engine the server refuses new Bots, with a sentence telling
the person to ask an admin, and logs why; it does not run them on its built-in agent instead. To put
every Bot on the built-in agent, set `OPENBOT_DEFAULT_BOT_ENGINE=built-in`.

**Authentication is required.** With no identity provider configured, the deployment refuses to start,
because a public URL where every visitor is an administrator fails silently: it looks like it works.
Configure Google, Microsoft, Okta or Apple, or set `OPENBOT_SINGLE_USER=true` to say you meant an open
deployment. `NODE_ENV` does not affect this.

That flag does not cover a public address. `OPENBOT_SINGLE_USER=true` alongside an
`OPENBOT_PUBLIC_URL`, `OPENBOT_APP_URL` or `TRUSTED_ORIGINS` entry that the public internet routes
to now refuses to start and names the address, because an open deployment on a public address is
one where every visitor is the administrator. A private address is a different thing and still
runs: a home LAN, a Tailscale or VPN address, or a `.local` name is allowed, with a warning at boot
saying anybody on that network is that administrator. If you want it open on a public address,
put a sign-in provider in front of it.

**Put TLS in front of it.** Not only for the cookies. A page served from `http://<address>` is not a
secure context, which removes a set of browser APIs that are present on `http://localhost` and so
never missing on a laptop. The app does not depend on any of them, but sign-in cookies still want
`Secure`, and every platform below terminates TLS for you.

## Updating OpenBot

An OpenBot your company runs tells its admins when a newer release is out. Admin's overview and
Admin → Managed updates name the release it runs and the newest one, link that release's notes and
these steps, and the Admin tab in Settings carries a small mark. When CopilotKit has said the release
it runs has a security problem, the notice says so in the warning color. Only admins see it, and only
on a release build. Where [managed upgrades](managed-upgrades.md) are set up, the notice says the
release is installed in the maintenance window, and there is nothing to do here.
`OPENBOT_UPDATE_CHECK=off` turns the check off; [Checking for a newer
OpenBot](configuration.md#checking-for-a-newer-openbot) says what it reads and sends.

A release upgrades from any release of the last 12 months. The server migrates its own database as
it starts (below), and the release before keeps working on what the new one leaves, so a rolling
update needs no downtime. Back the database up first all the same: a migration can't be undone by
going back to an older image.

**With Helm.** Upgrade the release to the new chart, keeping the values you installed with. For the
`openbot-bundle` chart:

```sh
version=1.2.18   # the release the notice names
helm upgrade openbot "https://github.com/CopilotKit/OpenBot/releases/download/v$version/openbot-bundle-$version.tgz" \
  --namespace openbot --reuse-values --timeout 15m
```

For the `openbot` chart, the archive is `openbot-$version.tgz`. Read the chart's guide for the
release first (`helm show readme` on the new chart), which says what an upgrade from an older chart
needs. [Kubernetes release promotion](kubernetes-upgrades.md) does the same through
`bun scripts/update.ts kubernetes`, with the release's digests pinned and a backup step.

**With Docker Compose**, from a checkout of this repository as [the README](../README.md#run-from-source)
runs it: check out the release, then start again. `scripts/start.sh` pulls the images at the tag the
release's `backend-images.env` names and recreates what changed. The database, the files and the
browser profiles are volumes, and stay.

```sh
git fetch --tags
git checkout v1.2.18
scripts/start.sh
```

**One container**, as at the top of this page: pull the release's image, then start the container
again with the same `.env` and volume.

```sh
docker pull ghcr.io/copilotkit/openbot:v1.2.18
docker rm -f openbot
docker run -d --name openbot -p 3001:3001 --env-file .env \
  -e EMBEDDED_POSTGRES=on -v openbot-data:/var/lib/postgresql ghcr.io/copilotkit/openbot:v1.2.18
```

## Migrations

The server applies its own migrations when it starts, every run, and a database that is already
current is left as it is. That holds with `EMBEDDED_POSTGRES=on` and with an external database
alike, so there is no migration step to run before a deploy.

**If a migration run refuses with "the migrator only runs migrations stamped after the row it
reads"**, this database has recorded a migration stamped later than one it is now being asked to
apply, and nothing has been applied. The migrator decides what to run by comparing journal
timestamps against the newest timestamp in `drizzle.__drizzle_migrations` and nothing else, so a
migration stamped below that mark would be walked past and the run reported as a success over the
tables it should have created. The refusal names every migration in that position.

It happens when a database ran a branch's migrations before that branch was merged: merging renumbers
and restamps the branch's migrations to sit after the ones it merged in, and those merged-in
migrations are older than the stamp the database already holds. Development, preview and reused CI
databases are where it is met.

Recreate the database from empty if it is disposable. If it is not, apply each named migration's SQL
by hand and record it, which leaves the high-water mark where it is and lets the next run proceed:

```sql
insert into drizzle.__drizzle_migrations (hash, created_at)
values ('<sha256 of /app/server/drizzle/<tag>.sql in the server image>', <that entry's "when" in meta/_journal.json>);
```

## Replicas

The page snapshot a Bot resolves element references against lives in Postgres, so a second replica
can answer a click the first one snapshotted. Run more than one if the platform wants it. The
supervisor is still not in this image, so each replica has the one browser inside it, shared by
every Bot it serves.

Replicas that start together take turns applying the migrations under one lock: the first applies
what is pending and the rest find nothing left. One replica at a time does the scheduled work
(firing routines and the staged-attachment sweep), and when it stops another takes over.

## Platform notes

**Google Cloud Run.** Set memory to at least 2 GB. More than one instance is fine (see Replicas
above); each instance has its own browser, so a Bot's logins stay on whichever instance served them.
Cloud Run runs every
container under gVisor, which Chromium is sensitive to; test a navigation before trusting it.
`gcloud run compose up` will also deploy the whole compose file if you want a throwaway database
alongside.

**AWS.** ECS Express Mode provisions the cluster, load balancer, HTTPS and autoscaling from an image
in ECR, and is what AWS points App Runner users at now that App Runner takes no new customers.
Plain ECS on Fargate behind an ALB is the answer if you want task definitions and fine-grained IAM.
No shared-memory configuration is needed or possible.

**Kubernetes.** Everything above describes one container run by hand. A cluster is the other shape,
and it is the only one that gives each person (or an Isolated Bot) a computer of its own and scales
the API apart from the browsers. That is the two Helm charts published with each release:
`openbot-bundle`, OpenBot and Intelligence together on one PostgreSQL server, and `openbot`,
OpenBot alone pointed at an Intelligence that already runs. The `openbot` chart's guide
(`helm show readme`) covers EKS, GKE, AKS and a plain self-hosted cluster from the same templates.

**CopilotKit management, on by default on Kubernetes.** From the release after v1.1.2, both charts
install a management agent into `openbot-system`, and a team-licensed install asks to connect to
CopilotKit's management service by itself. On a server that asks for approval, an admin of the
license's organization approves it first at CopilotKit's approval page; 1.2.16 and earlier connect
with the license alone. It sends a heartbeat every minute (versions, digests,
the last migration, pod readiness, upgrade state) and upgrades nothing until you set managed
upgrades up. `management.enabled=false` (`openbot.management.enabled=false` on the bundle) turns it
off, and so does Disconnect on Admin → Managed updates. A trial license connects with no approval,
always reports, and can't turn it off. Nor can the monthly plan. A single container run
as above has no agent and never connects; on a trial license too it keeps running, and CopilotKit sees
only that no install is reporting for that trial. See [managed-upgrades.md](managed-upgrades.md), and
[what a trial shares](managed-upgrades.md#on-a-trial-license).

**Azure Container Apps.** Managed ingress with TLS and custom domains. Note the **240-second request
timeout**: the live screen holds a long connection, so expect it to reconnect. Concurrent WebSockets
are capped at 350 per instance on the basic tier.

**Railway, Render, Fly.io.** All run this image directly and all provision PostgreSQL in a click,
which makes them the shortest path from nothing to a running deployment.

## Known costs

**The OpenBot image carries only the Chromium browser family, and the server's container carries
it unused.** One image runs the server and every Bot's computer, so the server's container holds a
Chromium it never starts. The image builds from Ubuntu and installs Playwright's pinned Chromium
without its separate headless shell, so Firefox and WebKit are never in its layers: every launch
names a Chromium channel, and Playwright runs the full browser for a named channel even when
headless. The images keep the
baseline Node command-line tools (`node`, `npm`, and `npx`) from the official Node 24.24.0 image.
Measured as local zstd OCI layer descriptors against the previous Playwright-base `agent-computer`
image, the compressed image fell from 884.2 MiB to 535.0 MiB on arm64 and from 894.6 MiB to
518.1 MiB on amd64.

**A strict content-security-policy needs a hash or a nonce.** `app/index.html` runs a small inline
script that decides the theme before the first paint. The server sends no CSP header with the app, so it
works as shipped; a deployment that adds one at its proxy has to allow that script explicitly, or
`script-src` blocks it and the page renders with the wrong theme until the app boots. A `'sha256-'`
hash of the script body is the version that survives a rebuild without a per-request nonce.
