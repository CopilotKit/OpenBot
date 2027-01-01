# Composio

Composio is a broker. It holds people's accounts for a few hundred connectors — Slack, Linear, Gmail,
HubSpot and the long tail behind them — and publishes each connector's actions as tools this deployment
can call on somebody's behalf. There is no OAuth client to register, no secret to paste and no
redirect URI to match character for character, because the account does not live here: the person
consents to Composio, and Composio holds what comes back. A Bot with a brokered action granted
reaches the connector **as the person asking**, the same as every other per-person connector here, so two
people asking the same question get the answers their own accounts can see.

Setting it up takes three hands, and none of them can do another's:

| Who              | Does                                                                       | Where                                                             |
| ---------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| Whoever deploys  | Runs automatic setup or supplies `COMPOSIO_API_KEY`                         | The deployment's environment, or `secrets.composioApiKey` in the Helm chart. There is no screen for it |
| An administrator | Enables a connector                                                             | `/admin/plugins/composio`                                         |
| An administrator | Grants its actions to a Bot                                                | `/admin/plugins/composio-<slug>`, then that page's per-Bot screen |
| Each person      | Connects their own account to that connector                                     | `/connections`                                    |
| An administrator | Chooses Personal or Shared for a connector, and connects a Shared connector's account | `/admin/plugins/composio-<slug>`                                  |
| Each person      | Asks for access to a connector a Bot needs and only an administrator can fix    | The Bot's page, or the card in a conversation                     |
| An administrator | Approves or dismisses that request — approving does the change            | `/admin/plugins/composio-<slug>`                                  |

The administrator rows above are for an organization whose connectors are locked down. While its connectors are
open, which is the default (**Giving Bots access to connectors** on Admin's Connectors page), anybody may add a connector from
the directory at `/connections/browse/composio`, which adds it for everyone, and a Bot's owner may
give it to their own Bot. Locked down, a member asks an administrator for it instead.

Locking connectors down (turning off **Give Bots access automatically**) asks first: **Require
approval for connector access?** The dialog says how many Bots lose access and to which connectors, such as "3 Bots lose access to connectors their owners can no longer
give: GitHub (2), Notion (1)." Require approval waits until that count is loaded. Each of those Bots
loses those connectors the moment you confirm: a Bot keeps a connector only if its owner could still
give it once connectors are locked down. A Bot an administrator owns keeps its connectors. Turning
automatic access back on gives nothing back; each owner asks again, or an administrator gives the
connector again. If the count can't be loaded, the dialog says so and still lets you confirm. Once
connectors are locked down, the row says how many Bots did lose which connectors, counted from what
was actually taken back, which can be more than the dialog said if a Bot was given a connector in
between. When
no Bot loses a connector, the dialog shows no count. Everything else a Bot has stays, unless you
also tick **Also take back access OpenBot gave automatically**.

Every other change that narrows who may give a connector asks the same way first, with the same
count, where the server offers it: turning off **Bot owners can give it to their Bots** on a
connector's page (**Keep Notion to admins?**), a Save in its **Teams** dialog that takes teams off it
(**Take Notion off a team?**), and **Delete team** on a team's page. Each takes the connector off
the Bots whose owners can no longer give it once the change is made, and the confirm button waits
for the count. Undoing the change gives nothing back. A save that only gives a connector to more
teams takes nothing, so it asks nothing. On an older server that doesn't offer the count, these
changes take nothing off Bots and go through as before.

The key is the row that is easiest to misread, so it is stated twice: it is an environment variable
and nothing else. No administrator, however permissioned, can turn Composio on from a page, and
`/admin/plugins/composio` is where a key that is already set gets used rather than where one is set.

There is deliberately no way for an administrator to connect an account **as somebody else**. A
Shared connector is a different thing: its account belongs to the deployment, not to any person, the audit
trail says so on every call, and an administrator connects it as the team, from the connector's own page.

## The key

`COMPOSIO_API_KEY` is one key for the whole deployment, and it is optional. It is the only Composio
setting most deployments need: nothing is set per person, and the one setting per connector is the client
a connector on a server-to-server grant needs (see [the 56 that are not
offered](#the-56-that-are-not-offered)). One key does not mean one shared account:
Composio keeps people apart by a user id sent with every call, so one person's connections are never
reachable from another's.

### Automatic project setup

In OpenBot Desktop, once you sign in to CopilotKit, OpenBot sets up this installation's connectors.
The CopilotKit CLI bundled with the app uses its own sign-in to create or reuse the installation's
isolated Composio project. The app saves the project key in protected local storage and supplies it
to the server when you start or restart OpenBot. No terminal or key copying is needed. If it fails,
the Account step offers Set up connectors to try again or Continue to go on without them, and every Start tries
again by itself; OpenBot starts with connectors unavailable until it succeeds. An installation that
signed in with an earlier release gets its key on its next Start. A `COMPOSIO_API_KEY` you put in
`.env` or the environment always wins over a provisioned key, and OpenBot never moves or removes
it. Individual connectors still require their own account consent after an administrator enables them.
See [Desktop install](../desktop-install.md#apps-through-composio) for where each part lives.

The source-checkout flow below requires a compatible published CopilotKit CLI.

After `npx --yes copilotkit@latest login`, `bash scripts/start.sh` provisions Composio before
starting services. This step is best-effort, like Learning setup. If it cannot complete,
`start.sh` prints the helper's reason and starts OpenBot with connectors unavailable. To prepare only
this connection, or to retry, run:

```sh
bun run setup:composio
```

The helper persists a fresh `OPENBOT_INSTALLATION_ID` UUID in private, ignored
`.env.openbot-installation-id` before invoking the CLI. The CLI uses your existing sign-in to
create or reuse one isolated Composio project for that installation and writes its project key to
`.env` as `COMPOSIO_API_KEY`. It prints only completion metadata; OpenBot reloads the saved key.
Retries reuse the same UUID and project, including when a request finished remotely but the local
process was interrupted. Concurrent setup attempts share one identity; the CLI serializes its
environment write and an overlapping attempt may ask you to retry. If an interrupted CLI leaves
`.env.composio.lock`, remove it only after confirming no provision command is running, then retry.

Keep the identity file when restarting or moving the same installation. A new installation must
generate its own identity file rather than copy an existing one. You may supply a UUID through
`OPENBOT_INSTALLATION_ID` before first setup; a later value must match the saved one. Setup never
uses `DEPLOYMENT_ID`, whose packaged default can be shared by multiple clones.

A supplied `COMPOSIO_API_KEY` is left intact. `OPENBOT_BROKER_PROVIDER=arcade`, or an Arcade key
without an explicit Composio selection, also skips provisioning. Learning setup and container
creation are independent. No parent Composio organization credential is stored in OpenBot; its
runtime receives only the provisioned project's key. That key is still deployment-wide: this does
not create a separate Composio project for each OpenBot organization or person. Enabling a connector
continues to create or reuse that project's connector authorization config.

The helper needs a CopilotKit CLI release that supports `integrations composio provision` and a
CopilotKit deployment with the hosted provisioning service enabled. Missing `npx`, an older CLI,
an expired sign-in, unavailable provisioning or a network error makes `bun run setup:composio`
exit with a sanitized action to take, and `start.sh` then starts OpenBot with connectors unavailable.
Sign in again and rerun `bun run setup:composio`; the saved identity is retained. Preparing `.env`
with your own project key remains supported.

Direct server, container, and Helm launches do not run the laptop helper. Prepare the project key
on an operator machine first and transfer `COMPOSIO_API_KEY` using your normal secret management
(`secrets.composioApiKey` for Helm). The identity file belongs with that deployment's operator
state. With no key, those launches retain the existing disabled Composio state described below.

Nothing validates the key at startup. There is no shape to check it against and no call worth making
at boot to find out, so the first real request is what says whether it works. `composio:smoke` below
is how an operator asks that question deliberately rather than by watching somebody else fail.

Unset is a supported state for launches without setup. What is on screen with no key is exactly
one row, on `/admin/plugins` under the **More connectors** heading, titled *Browse connectors* and reading *Not
set up. Set COMPOSIO_API_KEY on this deployment to browse its connectors.* It has no chevron and it is not
a link, because there is nowhere to go until the key is set. It names the setting rather than hiding
the feature, so an administrator can find out what it wants, and because the heading above it stays
too, the handful of reviewed connectors does not read as the whole story.

That row is the whole of it. There is no directory to browse, no picker, no brokered connector on
anybody's Connections page, and no Composio tool for a Bot to call.

A connector enabled while a key was set and then left without one keeps its row and its grants. Its page
says the key is missing, and its calls refuse with a sentence saying the same — distinguished, as
everywhere else here, from "the connector advertises nothing".

### Asking what this key can see

```
COMPOSIO_API_KEY=... bun run composio:smoke -- --user <id> [--call]
```

`bun run composio:smoke` is the one command to run when Composio misbehaves and nothing on screen
says why. It is a command of the server image (`openbot composio-smoke`), which the script runs in a
one-off server container with this checkout's `.env`, and in a deployment it runs where the key is.
It answers the question no page can: whether *this* key opens *this* project. A
key with no project behind it, a project with no authorization config for the connector, and a person who
never finished the consent page all leave a product that looks configured and answers nothing.

**It separates the key from the person, which is two of those three and not all of them.** The
catalogue read answers for the key: a key Composio rejects, and a project whose catalogue does not
carry the connector, both stop the run with the vendor's own sentence. The connection read answers for the
person. What it does not separate is the authorization config — a connector no administrator has enabled
here has no config for anybody to connect against, so it reads exactly like a person who never
finished consenting, and the no-connection line says so rather than blaming the person. Check the
connector's page under `/admin/plugins` to tell those two apart; enabling a connector is what creates the
config. Making the script itself distinguish them would need a read-only auth-config listing on the
broker seam, which does not exist yet — the seam has `ensureAuthConfig` and `deleteAuthConfig`, both
of which write, and a read-only diagnostic must not create the object it was asked to look for.

**It names every connector's resolved connection kind, and tallies the kinds, because a silent failure
lives exactly there.** One line per connector carries the slug, the kind this deployment resolved it to
and its action count — and for a `fields` connector the scheme too, `fields: API_KEY`, because which of
API_KEY, BASIC, BEARER_TOKEN or BASIC_WITH_JWT a connector resolved to decides what the connect form
asks somebody to type. The kind is read off the catalogue row rather than derived a second time
here, so a diagnostic can never disagree with the product about how a connector connects. Under the
lines is a tally: `Kinds: consent 121, self-registering 86, fields 1243, no auth 34, unsupported
56.` Every known kind is seeded at zero so the zeros print, which is the whole point of it —
resolution reads a malformed `auth_schemes` as an empty list, so a vendor renaming or reshaping
that field resolves *every* connector to `unsupported`, and the picker hides unsupported connectors. From
every other angle that failure says nothing: the catalogue lists its usual four figures, the
directory answers 200, not one connector is offered. `Kinds: consent 0, self-registering 0, fields 0,
no auth 0, unsupported 1540` is that state, and it reads as one without anybody scrolling. The
per-app lines are what to grep afterwards for the connector the report was run about.

It is all reads. It mints no connect link and starts no session, because a link is a bearer
capability and a diagnostic that printed one would leave somebody's mailbox in a terminal scrollback.
The key is never printed either: every line goes out through a redactor, including the vendor's own
sentences, which are the only lines carrying text nobody here wrote. `--user` takes the id this
deployment sends Composio as the person a call is for: the `vendor_user_id` on that person's
`brokered_connections` row, which is their own user id except on a single-user deployment (see
[Configuration](../configuration.md#authentication)).
`--call` additionally runs one read-only action, `GMAIL_GET_PROFILE`, and only after checking
Composio's own behavior label at call time rather than trusting the name.

**Which stream a line goes to is decided by the exit code it explains.** A line that explains a
non-zero exit is written to stderr; every other line is written to stdout. So `… > report.txt` keeps
a report of what the key can see while every reason the command failed is still on the terminal
beside it — and an action that ran and failed puts its outcome and its log id on stderr, because
those two lines are the whole explanation of the `1` it exits with. The exit codes are `0` for a run
that finished, `1` for a run that stopped, and `2` for a missing `--user`.

## What an administrator does

### 1. Find the connector, and read its action count

At `/admin/plugins/composio`, search Composio's directory. The directory is read to its end — page
by page, following Composio's own cursor — and searched in this process rather than at the vendor,
so what is on screen is a whole listing and not a page of one.

**It is the whole CONNECTABLE listing, which is not the whole catalogue.** The connectors that want an
OAuth application registered by whoever runs this deployment are filtered out before the search
runs: 56 of the 1540 connectors Composio published on 2026-09-13, hidden because there is nowhere here to
put a client id and secret, and a **Connect** button that could only ever meet a refusal is worse than
a connector that is honestly absent. Every other kind is offered. What each of those kinds asks, and of
whom, is the section after this one. Composio's own tooling, which its catalogue lists beside the
connectors (Composio, Composio Search and Browser Tool), is left out too, and a request to enable one is
refused as not listed. One enabled before it was left out keeps working.

Each row carries the connector's **action count**, and that number is worth reading before pressing
**Connect**. Slack publishes 167 actions, 73 of them reads — several times more than a model handles
well. There is no cap: grants remain the only ceiling, so a large connector is possible and merely never
accidental.

**Search by what a connector does, or pick a category.** Under **Browse connectors**, the search finds
a connector by its name, its description or its category, and also by what it can do: type "send an
email" and the connectors with a matching action are listed, each naming the action it found. A
category narrows the list to the connectors in it. The API takes `matchActions` (search actions too;
each entry then carries `matchedAction`, or null where it matched by name) and `category`, and lists
every category in `categories`. Where the vendor can't be asked about actions just then, the search
still finds connectors by name.

### 2. Enable the connector

**Connect** on a directory row enables the connector and goes straight on to the presser's own consent
screen or key form in the same press; there is no press that only adds. It takes the slug, which has to be one the directory itself answered with — a slug that arrived
from a caller and was written into a row's url would become the connector every future call runs in.

**The authorization config is created here, not on somebody's first click, and it is created
first.** The SDK's own one-call shortcut would have made one on demand, at Composio's managed
defaults and under a name of its choosing, the first time any person pressed Connect. Creating it at
enable time, named for this deployment, makes it an object an operator can see in their Composio
dashboard from the moment the connector exists — and tighten there, without a code change. It comes before
anything is written here, so a failure leaves no row behind and pressing the button again is the
whole recovery. Which KIND of config is created depends on how the connector connects, and the connector that
needs no authentication gets none at all, because Composio refuses to hold one for it — that is the
next section.

An account is then attached **against that config**, whether by a link minted for a consent screen
or by a key somebody types, which is why nothing mints a config later: a connector whose config was
deleted at the dashboard refuses at Connect, naming the administrator's step, rather than quietly
acquiring a second one that nobody here named or can find.

Then one ordinary `mcp_servers` row — id `composio-<slug>`, url `composio://<slug>`, provenance
`composio`, vendor Composio, title from the directory, and no credential of any kind — and then the
connector's actions, recorded with each one's effect, destructive marker and version, so a bad key is
reported to the administrator who just pressed the button rather than the first time a Bot calls
something. The audit row is the existing `configuration.changed` / `mcp_server_added`, marked
`provenance: "composio"`.

Nothing arrives switched on. Enabling a connector names no Bot, and a switch drawn in the on position for
a grant nobody made is the one thing this codebase is most consistently careful about.

### 3. Grant actions to a Bot

Enabling the connector gives no Bot access to it. From the connector's page at `/admin/plugins/composio-<slug>`,
open one Bot to get a screen listing every action with a switch each — searchable, split into reads
and writes, with *turn on every read-only action* as the one bulk action, which says how many tools
that Bot will then carry before it does it. The same screen takes a sentence instead, such as
"Reads everything and writes drafts, but never sends or deletes": **Choose actions** turns it into
an exact set of the connector's actions, shows which turn on and off, and changes nothing until **Save
changes**. Every call then checks the grant, evaluates the action policy, and writes an audit row.

A destructive action renders as danger, and asks before it runs, as deleting does (see
[Approvals](../approvals.md)). Nothing renders as reassurance: an action that does not claim to be
destructive is not claiming to be safe, so the absence of the marker is drawn plain, never as green.
An action Composio labels nothing about at all is recorded as an unclassified write, as Arcade's
action with no flags is: it asks wherever changes ask, and no background read calls it.

## The four ways a connector connects

Composio's catalogue is not one flow wearing one name. Some connectors end at a consent screen the person
has seen a hundred times; most end at a box asking for an API key they have to go and find; a few
ask nothing of anybody at all. Measured against the live catalogue on 2026-09-13, 1540 connectors:

| Connectors | How it connects                                 | What it asks, and of whom                                      |
| ---: | ----------------------------------------------- | -------------------------------------------------------------- |
|  121 | Composio's own consent screen                   | Nothing of anybody here. Composio holds the credentials        |
|   86 | OAuth that registers itself                     | Nothing of anybody at all. A client is minted during consent    |
| 1243 | A secret the person already holds               | One to three boxes, typed by the person connecting             |
|   34 | No authentication at all                        | Nothing, ever. There is no account to make                     |
|   56 | An OAuth application registered by the operator | Not offered here at all — see the last section below           |

**Only the first row of that table used to work.** Every authorization config was created as
`use_composio_managed_auth`, which is the right object for the connectors Composio itself holds developer
credentials with and the wrong one for everything else. For a self-registering connector the failure was
loud — Composio has no client of its own to manage, so it answered 404 and the connector simply could not
be added. A connector that needs no authentication failed in the vendor's own words, because Composio
will not hold a config for one at all. And for a key connector it was quiet and worse: the config was
accepted, and every person enabled onto it was then sent to a consent screen that had nothing to ask
them for.

**Which kind a connector is, is derived once and then recorded.** The derivation reads what the catalogue
already publishes — `no_auth`, `composio_managed_auth_schemes`, `auth_schemes` — and the picker and
the connect screen both read that one answer rather than each guessing for themselves. The order is
`no_auth` first, and that is not a preference: Composio refuses outright to hold an authorization
config for a connector that needs none, so nothing else a connector publishes beside it can be acted on. Then
managed OAuth, because it asks the person for nothing; then self-registering OAuth, which asks
nobody for anything; then a scheme whose secret the person already holds. Linear publishes managed
OAuth *and* an API key, and resolves to the consent flow for exactly that reason.

The resolved answer is written onto the connector's row (`mcp_servers.auth_scheme`) when an administrator
enables it, and every later step — the form, the connect call, the disconnect sentence, the call
gate — reads the row rather than the catalogue. A connection is a lasting attachment to the
authorization config it was made against, so a vendor that starts publishing a new scheme for a connector
next month must not move live connections onto a different flow. Enabling it again therefore
does not rewrite the scheme, with one exception: where nobody has connected there is nothing to
strand, so the rewrite happens and is how an operator picks up a vendor's change without removing
the connector.

**A key connector whose vendor runs its own sign-in server is connected there instead.** Where a connector
would otherwise ask for a key and its vendor runs its own MCP server that signs people in (a
reviewed list of about 130, PostHog's among them), Connect adds the vendor's server by its address
and opens the vendor's sign-in, as a [server added by URL](mcp-by-url.md) does. Where the directory
has a sibling connector that signs in through the vendor (`POSTHOG_MCP` beside the key-only `POSTHOG`),
that one is connected instead. Only where neither exists does Connect ask for the key.

### Composio's consent screen, and an OAuth app that registers itself

These two are one flow from here, which is why the earlier sections describe them without
distinguishing them: a link is minted, the person leaves for a page at Composio, and they come back
to a page this deployment chose. Nobody types anything and nobody registers anything.

They differ only in the object created at enable time. A managed connector gets
`use_composio_managed_auth` and rides on the developer app Composio registered with the vendor. A
self-registering connector gets `use_custom_auth` with `DCR_OAUTH` **and no credentials at all**, because
there are none to hold: the client is registered with the vendor at the moment somebody consents.
The 86 connectors in that row need credentials from nobody — not from Composio, not from whoever runs this
deployment — and they were unreachable here purely because the wrong kind of config was being asked
for.

### A secret the person already holds

This is most of the catalogue, and it is the kind that has no consent screen in it. **Connect** on a
key connector does not leave OpenBot: it asks Composio what the connector wants, draws those boxes, and the
press after that carries what was typed in them.

The boxes are the connector's own. Their names, labels, help text, defaults and which of them are secret
are published per connector by Composio (one key for most connectors, a key and a workspace subdomain for
Shopify, two values for Firecrawl), and the names are sent back exactly as they came, because a
name renamed on the way through is a box somebody filled in that no connector ever reads. Only the words
a person reads change: a generic label is put in plain words ("Access token" for "Bearer Token",
"Web address" for "Base URL"), help text that names Composio says OpenBot, and above the boxes the
form says where the key comes from, with a link to the connector's own page for it where one is known. A
field Composio marks as not user-visible is not drawn. A field of any type other than text, or one
with no name at all, is a refusal rather than a box drawn blind: somebody typing a path into a box
labelled *Certificate* and being told they are connected is the failure that guard exists to stop.
A submitted name the connector does not publish is refused too, rather than dropped — a stale form
connected with the half that still matches is an account every screen here draws as working.

**What is typed in is held by Composio and never by this deployment.** The values arrive on one
request, travel to Composio in the next call, and are gone when the handler returns. They are not
written to a table (`brokered_connections` goes on being a row that names a connector and a person and
nothing else), not to a log line, not into an error body, and not into the audit row, which records
the field *names* that were filled and never a value. The one rule this connector reverses for them
is its own: everywhere else a vendor's thrown object is carried along as `cause` because it holds
the request it was made for, and on this one call that request is somebody's key, so the adapter
reads the vendor's sentence and drops the object entirely. What that costs is the diagnostic trail
on the flow people most often mistype, and the cost is taken knowingly: what an operator gets is
Composio's own sentence and the request id inside it, which is what Composio's dashboard searches
on.

### A key is checked once, and the page says when

**Composio does not grade a submitted key.** A connection created with an obviously wrong value
comes back `ACTIVE`, and stays `ACTIVE` forever after. Left there, "connected" would mean "typed
something", and the first failure would arrive hours later inside a Bot's answer to somebody.

So a key connection is followed by exactly one call: a read-only, argument-less action the connector
itself publishes, chosen by this deployment from the metadata recorded when the connector was enabled and
never from anything a request said. Both conditions are load-bearing and neither implies the other.
Read, because a probe must not change anything — and "read" here means Composio labelled the action
`readOnlyHint`, since everything unlabelled is recorded as a write. Argument-less, because at that
moment nothing is known about the account beyond the key, so any required argument would have to be
invented, and an invented one turns *is this key good* into *does this identifier exist*. The two
together are not belt and braces: the first argument-less action on Stripe's own list is
`STRIPE_CREATE_BILLING_METER_EVENT_SESSION`, so a probe chosen on "takes no arguments" alone would
write to somebody's account to find out whether their key works. An identity-shaped name is
preferred where the connector publishes one, and most connectors publish some other safe read instead.

It is the only call in this deployment that reaches a vendor without a Bot, a grant check, a policy
evaluation, content inspection or an `mcp.call_*` row, because there is no Bot to check a grant for.
What keeps it narrow is structure rather than care. It has exactly two callers — the connect step,
and a person pressing **Re-check** on their own connection — and neither reads a person out of a
request body: the account probed is the session's own. The action is chosen by this deployment from
recorded metadata and never from anything a request named, and it carries no arguments, which is
also what leaves content inspection nothing to inspect. A probe that ran leaves an
`mcp.connection_verified` row naming the action and the verdict, and a connect files one even where
nothing could be tried, with no action named, so the calls that happened are readable. The
consequence to accept knowingly is that this is
the first vendor call in this deployment attributable to a person rather than to a Bot, and queries
over that trail were written assuming otherwise.

What the page then says is the moment it last looked, never a present tense: *Connected with your
key. Last checked 13 Sep.* Three outcomes are possible and the page keeps them apart. The probe ran
and answered, and the row is verified as of that instant. The probe ran and the connector answered with a
failure, and the account stays: the row is recorded unchecked under the action the check spent, and
the press reports what the connector said. Or there was nothing to try (the connector publishes no action that
passes both conditions, or none at a version this deployment recorded), in which case the key is
kept and the page says so: *Connected with your key. It hasn't been checked with Perplexity. At the
time, Perplexity had no safe way to check a key. That's about the connector, not your key.* A person with
a perfectly good key must not be told the vendor rejected it because a connector's listing was thin. A
connect whose check could not reach Composio at all is recorded the same unchecked way, with the
attempt on the trail.

The failed check has a sentence of its own: a check that did not come back clean, over an account
that is still standing at Composio. Two paths arrive at it. A connect whose check failed leaves the
account it just made, because what Composio answers carries no status and no error code: a rate
limit, a scope the key lacks for that one action and a key the vendor really rejected all look the
same, and deleting the account of a good key would cost the person the key itself, which was never
stored here. A re-check that fails never withdraws anything either: that account predates the press
and is the person's own, so taking it away would destroy the thing they came to repair.

Either way the row is written unverified and the person is told what is true rather than a verdict
on their key: *Your key didn't pass a check with Perplexity. That may be the key, or Perplexity
itself. Your account is still connected. Press Re-check to try again, or Reconnect with a new key.*
Both ways out are named because neither is obvious from a row that still reads "Connected":
**Reconnect** opens the key form and the new key replaces the old one, and a check that failed for a
passing reason is worth a second press rather than a second connection. An audit row naming the
action that was tried records the same state for whoever reads the trail a week later, because a
sentence one person read once outlives nothing.

**Which of the three a row is in is a fact about the action a check actually spent, and the page
keeps it across a reload.** The flag alone cannot say: `false` is both *this connector published nothing
safe to try a key on* and *your key failed a check and the account is still standing*.
So the connections read carries two fields beside the flag and the date, and they answer two
different questions. `probe` is the action the last check SPENT, written down by that check and read
back off the row — a fact about the past, and what the row's sentence is drawn from. `checkable` is
whether the connector publishes anything safe to spend a key on TODAY, asked of the connector and kept as a yes
or no — a fact about the present, and what the Re-check button is drawn from. Neither is a weaker
spelling of the other, and a screen that asks either of them the other's question breaks in the way
the other field exists to prevent. A re-check or a key just handed over names the action it was
actually spent on, and that answer wins over the recorded one, because an answer is a newer record
of the same thing and a check that has just run must not be overruled by a read taken before it. A
re-check that fails records the row unchecked under the action it spent and is answered as a
refusal carrying the connector's own sentence, so the person reads what came back and not only a row
that changed its wording.

While the name was derived on every read, an administrator's Refresh could rewrite what a check had
found. Somebody connects a key to a connector that publishes nothing safe to try it on, and the row
honestly says the key was accepted unchecked. Then an administrator presses Refresh, which is the
very press this transport tells them to make when an action appears or gains the version that makes
it callable. The derivation names an action, and from that page load on the row draws the sentence
written for a REFUSED key: checked and rejected, the account it was checked in still standing, so
disconnect it. Every clause of that is false for somebody whose key nobody had touched, it tells
them to take down a connection that works, and it persists until they press Re-check. The recorded
column is what puts that state out of reach: what a check spent is written by the check, and no
later reading of today's metadata can move it.

**Nothing re-checks on page load.** That call is spent on the person's own account and against their
own rate limit at the vendor, so verifying on every render would burn somebody's quota at Linear to
redraw one word on a page they were passing through. **Re-check** is a button, and it runs the same
probe against the account that already exists: it creates nothing, and a check that fails leaves
their account alone, because taking the account away would destroy the thing they are trying to
repair. It is drawn on a key connection and on nothing else, and the
one state it is withheld in is a connector with nothing to check a key against today, where pressing it
could only ask for the same answer again. That question is asked of the connector and never of the record:
a key accepted when the connector published nothing records no action, permanently and correctly, and a
button withheld on that record stays withheld even after a Refresh has given the connector something to
try — while pressing that button is the only thing in the product that could ever put an action into
the record. A key that has just failed a check keeps its button, because that is the person most
likely to have gone and fixed something.

**A Bot can press it for the person.** Asked "is my Jira key still working?", a Bot calls
`manage_my_connections` with `check_key`: the same operation the button calls, in the person's own
account, one read-only call, with a card that says so. It destroys nothing, so it follows the
person's own approval settings rather than asking every time, and a routine may run it with the
card. A key the connector turns down comes back in the same words the page shows after Re-check.

### Disconnecting a key does not end it at the vendor

Disconnect promises that an account ends at Composio and not only here, and for a consent connector that
is the whole truth: the grant dies at the provider. For a key connector there is nothing upstream to end.
The account goes at Composio, and the key is still live at the vendor and still works for anyone
holding it — including whoever else it was already pasted into. So the sentence differs and names
the step this deployment cannot take: *Disconnected. Your key still works at Perplexity. Change it
there to stop all access.*

The audit row says the same thing in its own half of the sentence. `vendorRevocationRequested` is
`false` for a key connection by construction rather than by what the vendor found, because
`revoke_on_delete` asks a *provider* to end a grant and there is no grant behind a key to withdraw.
Recording otherwise would be the one thing that field exists not to do: claim a withdrawal nobody
asked for and nobody could have made.

### A connector that needs no authentication has no account, and the gate has to know

Thirty-four connectors need no authentication at all, and Composio refuses to hold an authorization config
for one of them — *"Cannot create an auth config for toolkit hackernews because it does not require
authentication."* Enabling such a connector is therefore the `mcp_servers` row and its actions and
nothing else: no config, no consent, no account. Its row on the Connections page says the connector
needs none and carries no button, not even a disabled one, because there is no act to offer and a
greyed control announces a step somebody is missing when they are not.

**The call gate had to learn about this, and the alternative was worse than it looks.** A brokered
call is decided on one row: the connector and the person in `brokered_connections` are the whole of the
permission. A no-auth connector can never have one, so the gate reads the connector's recorded scheme beside the
row it already loads and lets a `NO_AUTH` connector through with none. Writing a row anyway would have
been the easy fix and would have poisoned the table: every row in it means *this person granted this
deployment access to their account at this connector*, and that is how offboarding, the audit trail and
disconnect all read it. Rows where nobody consented and no account exists are indistinguishable, a
year later, from rows where somebody did.

### The 56 that are not offered

Fifty-six connectors want an OAuth application registered by whoever runs this deployment — a client id
and a client secret, obtained from each vendor in turn, per connector. They are filtered out of the
picker, so an administrator never meets a **Connect** button that cannot work; where one is reached
anyway, the refusal comes before anything is written and names what the connector is asking for.

They are hidden here rather than at the vendor, because the filter is a fact about what this
deployment can drive and not about what Composio publishes. **A screen to hold a client id and
secret for a brokered connector is a deliberate non-goal, and this sentence exists so that its absence
does not read as an oversight.** The whole argument of this connector is that there is no OAuth
client to register and no secret to paste, and a connector that requires both is asking for the thing the
broker was adopted to avoid. One connector in thirteen was connectable before this change; these 56 are
what is left out now, and they are named here so that an operator who goes looking for a Slack-like
connector and does not find it knows which question they are asking.

**A server-to-server grant is the one exception, and it is set in the environment, not on a page.**
Some of these connectors also publish `S2S_OAUTH2`, a client-credentials grant: Composio exchanges a client
id and secret for the token itself, with no consent screen and no redirect. Shopify is one, and
publishes nothing Composio manages. Set `COMPOSIO_<SLUG>_CLIENT_ID` and
`COMPOSIO_<SLUG>_CLIENT_SECRET` (for Shopify, `COMPOSIO_SHOPIFY_CLIENT_ID` and
`COMPOSIO_SHOPIFY_CLIENT_SECRET`; a dash in the slug becomes an underscore) and the connector is offered
like a key connector: enabling it creates its authorization config with that client, and connecting asks
only for the fields Composio publishes for the connection, such as Shopify's store subdomain. Both
variables or neither: one alone is no client, and the connector stays hidden. A connector that also accepts a
plain key still asks for the key. Where the variables are missing, the refusal for such a connector names
them, and an enable that finds them gone is refused rather than creating a config with no client.

Such a connector connects only as one [shared account](#shared-connectors). The person connecting types only
what the connection names, such as Shopify's store subdomain, and the credential is the deployment's
client, so a personal account would give anyone who can see the connector the organization's full
access. **Connect** refuses a personal account, and the Connections page and the connector's page under Connectors
don't offer one: an administrator makes the connector shared, connects the team account, and grants it to
Bots. To change the client later, see
[rotating the client](../configuration.md#rotating-a-composio-apps-own-client).

## Shared connectors

A connector is Personal or Shared, never both. Personal is what every connector was before: each person connects
their own account and a Bot acts as whoever asked. Shared means one account, connected once by an
administrator, that every Bot granted the connector acts as — a company GitHub bot, a support inbox, a
service account in Linear or HubSpot.

**Switching** is on the connector's page. It names what it will end — every person's account when going to
Shared, the shared one when going back — and ends nothing until it is confirmed. If the vendor refuses
to end one account, the switch does not happen and the vendor's sentence is shown.

**Sign in as the team account.** The consent screen signs in with whatever account the administrator's
browser already has open, which is often their own. The page shows the vendor's name for the account
when the vendor publishes one, and says who connected it. Removing that administrator later does not
end the shared account — it is the deployment's — so check that it is not theirs before they leave.

**Who may use it is approved per Bot.** When an administrator grants a Shared connector's action to a Bot,
they approve who may steer a run that uses the account: only its owner, the people and groups it is
published to (as they are listed at that moment; groups by name, so the directory decides who is in
them), or everyone — and separately, whether outside input (email, Slack, webhooks, any trigger other
than a schedule or Run now) may. Every call is checked against that, including runs handed on from
another Bot, which are judged by what started the first run.

**Owners can decide, if an administrator lets them.** While the organization's connectors are open (the
default), a Bot's owner can give a Shared connector to a Bot they own unless an administrator keeps the
connector to admins on its page. Locked down, only an administrator gives one unless the connector's page says
Bot owners can give it to their Bots. An owner who gives
it to a Bot they own also sets who may use the account through that Bot: the people who can use the
Bot when they give it (only the owner for a private Bot, its published audience for a Team Bot),
and never outside input. No separate approval is needed. The trail records it as
`shared_use.owner_approved`, naming the owner, the Bot and the connector. Taking the connector back, or the
administrator switching the connector back to admins only, withdraws that audience
(`shared_use.owner_withdrawn`); an audience an administrator approved stays.

**Widening a Bot later** — publishing it further, assigning it to a group, making it public, adding a
trigger — goes through. If an administrator made the change, it is approved in the same step. If the
owner did, the screen says the shared calls will be refused and offers Request approval, and a call
that is refused files the same request on its own. Requests wait in the Approvals inbox under Shared
account requests.

**Writes ask first.** Making a connector Shared adds a team rule that asks the person before any write
through it. An administrator can remove the rule like any other.

**The vendor sees only the team account.** Its own logs cannot say who asked. This deployment's audit
trail can: every shared call records the person, the Bot, what started the run, and that it reached
the deployment's account.

## What each person does

### Which account, and which Bots use it

On **Connectors** (`/connections`), each connector you connected names the account it uses, its email
or login, and says how many of your Bots use it. A connector's page shows the same account and which
of your Bots have it. The API gives both on each connection: `accountName`, the default account's
name as the vendor gave it (null where it gave none), and `botIds`, the Bots you can use that hold at
least one of the connector's actions, or every Bot you can use where an admin gave the connector to
every Bot. A Bot you can't see is never named. Both come from OpenBot's own records; for a connection
made before OpenBot listed accounts, the vendor is asked once which account it is and the answer is
kept. Ask any of your Bots "which account is my Gmail connected as?" or "which of my Bots use Slack?";
it reads the same with `manage_my_connections`.

### Connecting

At `/connections`, a brokered connector appears beside the OAuth connectors once an
administrator has enabled it. Open it and press **Connect**. On a consent connector — and on one whose
OAuth client registers itself, which is the same trip from here — that leaves OpenBot for Composio's
consent screen and returns to the same page, or, for an administrator who started from the connector's own
page under `/admin/plugins`, back to that page, because leaving a page mid-task and being returned
to a different one is the round trip this exists to remove. On a connector whose secret the person
already holds, **Connect** goes nowhere: it opens a form and asks for it. The rest of this section
is about the trip; the section above is about the form.

**The address they come back to is built here, and a caller has no say in it.** It is this
deployment's app address plus one of a few known pages, so what a request can choose is which
page and never which site: an address taken from a body or a query would be an open redirect with a
consent screen in front of it, which is the same reason this deployment's own OAuth flow narrows its
`returnTo` to a name. One page is for OpenBot Desktop, whose window opens the consent screen in
the person's browser: it comes back to `/desktop-return`, which records the account and brings the
Desktop window forward, rather than leaving OpenBot open in a browser tab. OpenBot Mobile and an
OpenBot embedded in another app's page have return pages of their own the same way. The app address
is `OPENBOT_APP_URL`, else the first of `TRUSTED_ORIGINS`, else `OPENBOT_PUBLIC_URL`, else the auth
base URL. A deployment with none of those has no absolute address to hand over (the consent screen
is on Composio's origin, so a relative one resolves against theirs), and **Connect** refuses there
rather than minting a link that would strand somebody on Composio's page having just granted access
to their mailbox. The person is told to ask an administrator to set OpenBot's address, and the
server log names `OPENBOT_APP_URL`.

**The link is yours alone.** It is minted for the session's own id and can be asked for on nobody
else's behalf. It is a bearer capability — whoever opens it binds *their* account to the id it was
minted for — so it is handed to the browser that asked and is never stored, logged, audited, or put
anywhere a second person could read it. Do not forward it.

**It is finished by the person who started it, in the organization they started it in.** The browser
they come back to has to be signed in to OpenBot with the same account. Which organization that
browser is showing makes no difference: the account is connected in the organization where the
person pressed **Connect**, with the access they have there now. This matters most in OpenBot Desktop, where the
sign-in opens in a separate browser that may be showing another organization. Where the browser is
signed in to a different OpenBot account, or the person can no longer connect the connector in that
organization, nothing is saved, the account that was just signed in to is removed at Composio, and
the page says which of the two it was. The server log has a `composio-return-other-person` line,
whose `which` is `person` or `organization`, and which names nobody.

Coming back does not by itself grant anything. The return trip is an ordinary redirect with nothing
signed in it, so the row that lets calls through is written only after Composio confirms the account
is live. The page asks on return, and asks again on load, so a row that drifted heals. Composio is
the source of truth and the row here is a cache of it.

**A failure at Composio arrives as the vendor's own sentence, unless it names Composio.** A wrong
key, a revoked one, a connector whose authorization config was deleted at the dashboard: each of those
comes back as the one sentence the vendor wrote (*Invalid API key provided.*), with everything that
traveled beside it left where it was. On the routes a person calls (connect, confirm, re-check,
disconnect), a sentence that names Composio was written for an operator who can open Composio's
dashboard, so the person reads the route's own sentence instead, saying what failed and who to ask,
with the same status, and the original goes to the server log as a
`broker-sentence-kept-from-person` line. The key never appears anywhere, nor the connect link, nor
the vendor's thrown object, which is an entire HTTP response including headers and trace ids. Where
the vendor reported a failure and said nothing about it, the sentence is this deployment's own and
names the step to take rather than echoing a placeholder.

**A person can connect more than one account of a connector.** Once a connector is connected, its page under
Connections (and, for an administrator's own account, the connector's page under Admin's Connectors) offers
**Connect another account**: two Gmail mailboxes, a work calendar beside a personal one. Composio
files every account a person holds under one user id and tells them apart by a connected account
id, and a call names which account it runs in, so which mailbox a Bot reads is never Composio's
choice. The page lists each account by its address, with **Make default** beside each. A Bot uses
the account a request names, and the default where none is named: the first one connected, until
the person picks another. A Shared connector's team account is one account; connecting a different one
means disconnecting the one that stands first.

### Disconnecting

**Disconnect**, on the same page, revokes at Composio first and deletes the row second. The account
ends at Composio, not just here — which, for a connector whose secret somebody typed, is all it can end,
and the page says so rather than letting *disconnected* be read as *revoked*. Revoke-then-delete is
the ordering everywhere in this connector, so a failure between the two leaves access dead rather
than live and unreachable; pressing Disconnect again is the whole recovery. Audited as
`mcp.account_disconnected`. With several accounts connected, each has its own Disconnect that ends
only that account, and the last one goes through the whole disconnect.

## What a connector is for one person on one Bot

Every connector a Bot holds is in one of eight states for the person looking, and the server decides which
— from the connector's row, the grants, the person's own connection and the team account — so the Bot's
page and a card in a conversation say the same thing a call would find:

| State                  | Means                                                                      | Next step                         |
| ---------------------- | -------------------------------------------------------------------------- | --------------------------------- |
| `ready`                | Usable now: their own account, a connected team account, or no account     | None                              |
| `not_connected`        | Enabled and granted; used under each person's account, and theirs is not connected | **Connect**, the Connections flow |
| `reconnect`            | Connected once; the credential was withdrawn, or the vendor refused the key at the last check | **Reconnect** |
| `shared_not_connected` | A Shared connector whose team account is not connected, or whose key was refused | **Request access**                |
| `shared_not_approved`  | A Shared connector whose team account is connected, on a Bot that reaches more people than an administrator approved for that account | For the Bot's owner, **Request approval**, which asks an administrator when pressed (`createSharedUseRequest`); a refused call files that request itself, and the card then says it waits for an admin. Nobody else can ask |
| `disabled`             | Switched off: no row, no `COMPOSIO_API_KEY`, or something only an administrator can supply is missing | **Request access** |
| `not_granted`          | Enabled, and this Bot holds none of its actions                            | **Request access**                |
| `owner_grantable`      | Enabled, this Bot holds none of its actions, and the person looking owns the Bot and the connector lets owners give it | **Give** the connector to the Bot, connecting first where needed |

Two answers sit beside the state. `cannotConnect` is set for a connector the directory lists that this
deployment can't connect at all. Most are connectors whose company lets people sign in only through apps
registered with it, and Composio holds no such registration for them, so the sentence says that is
the company's rule and that OpenBot has to be registered with it first. Its state stays `disabled`,
but the card shows that sentence and no button, for an admin as much as anybody, there is nothing
to request, and a Bot that asks is told the same sentence. Browse connectors lists these connectors last, marked
**Not available** with the same sentence and nothing to press (`listAppDirectory` with
`unavailable=true`), as ChatGPT and Claude list a connector that isn't available to you. `restrictedBy: app_not_approved` is set where the
organization allows only approved connectors (the MCP allowlist) and a connector nobody has added isn't one:
adding it is then an admin's, so the card offers **Request access**, never a one-press add the
allowlist would refuse.

"Connected" is what this deployment last recorded: the same `verified` and probe columns the
Connections page reads. Nothing asks the vendor per page load, so an account ended in
Composio's dashboard reads as `ready` until the next call or re-check finds out — and the call that
finds out is refused with a card offering **Reconnect** (below).

On the Bot's page, Connect opens the connector's consent screen in a new tab through the same connect route
Connections uses, and the row turns ready once the connection is recorded. A connector connected with a typed
key, and Reconnect on a Composio consent connector (whose row has to be disconnected before a new account
can be attached), go to the connector's own page under `/connections` instead. Reconnect on a key connector
opens the key form there, and the new key replaces the old one.

### In a conversation

A Bot that needs a connector it cannot use puts a card in the transcript naming the connector, its state and the
next step, drawn from the same state as the Bot's page:

- a call refused because the person has not connected the connector;
- a call refused because a Shared connector's team account is not connected — **Request access** rather
  than the sentence "Ask an administrator to connect it.";
- a call Composio answered with "no connected account" — **Reconnect**, or for a Shared connector a line
  saying an administrator has to connect it again;
- the `show_app_access` tool, which every Bot holds and is told to call for a connector it holds nothing
  for, switched off or not granted — **Request access**.

The card asks `GET /api/v2/organizations/{organizationId}/bots/{botId}/apps/{appId}` for the Bot that made the call when it is
drawn, so a card scrolled back to later shows what is true now. The one case it takes the refusal's
word over the live state is the lost account, which the server cannot see; a connection made after
the refusal ends that. The card is drawn in the transcript, never folded into the "Used N tools" line.

`GET /api/v2/organizations/{organizationId}/bots/{botId}/apps` lists every connector the Bot holds,
including a grant whose connector is gone; `.../bots/{botId}/apps/{appId}` answers for one connector by key or
by name, held or not.
Both answer only for a Bot the person may use. Connections lists only enabled connectors on its own tab
(**Your connectors**), and every one of them, connected or not: a connector an admin added for everybody is on
each member's **Your connectors** at once, saying **Not connected** with **Connect** until they sign in, and
one press starts the sign-in. A Bot names the ones still to connect too (`manage_my_connections`
`list`, `toConnect`). The directory (**Browse connectors**) is readable by anybody signed in, and while the
organization's connectors are open anybody may add what they find there.

### Requesting access

Where only an administrator can fix it, **Request access** files a request. The person names the Bot
and the connector; what is asked for comes from the state — `enable` for `disabled`, `grant` for
`not_granted`, `connect_shared` for `shared_not_connected` — so a request cannot ask for something
the connector does not need. Asking twice answers with the request already waiting: one pending request
per person, connector, Bot and kind, held by a unique index rather than a check, so two replicas cannot
both file one. A person can withdraw their own.

Requests wait on the connector's own page under `/admin/plugins`, and all of them at the top of the
Connectors list, with a count on each connector's row — a connector nobody has switched on has no page of its own. They
show who asked and for which Bot — they asked — and nothing about anybody's connections.
**Approve** does what was asked in the same press:

- **enable** switches the connector on through the same path as the directory's Connect, then grants it to
  the Bot;
- **grant** grants the Bot the actions the request named; where it named none, every action the connector
  advertises while the organization's connectors are open, and its read-only actions while they are
  locked down. It records the Shared approval a grant from the connector's
  page would record;
- **connect_shared** is approved once the team account is connected, which only the consent screen
  on the connector's page can do.

What only an administrator can type — a missing `COMPOSIO_API_KEY`, a curated connector's OAuth
client or token — is refused with the step to take, and the request stays pending. **Dismiss**
changes nothing but the request. Filing, withdrawing, approving, dismissing and every refusal are
audited as `app_access.*`.

This is a different thing from the Shared account requests above: those ask an administrator to
approve who may use a team account that is already connected; these ask for the connector, the grant or
the account itself.

## The two paths that end somebody else's access

Both of these used to stop at this deployment's own tables, which was the only thing they could do
while there was nothing to revoke with. Both now reach the broker.

**Removing the connector** revokes every person's connection to it at Composio, clears the rows, and then
deletes the authorization config that enabling created. For a connector whose secret people typed, that
withdrawal again reaches only as far as Composio: their keys stay live at the vendor, and nobody is
told to rotate one, because nobody here is looking at the screen. Re-adding the connector afterwards starts empty
rather than silently restoring everybody who had connected before.

On a server with several organizations that share one Composio key, that config is shared: every
organization that enables the connector connects through the same one, unless it uses its own OAuth
client. So removing the connector in one organization keeps the shared config while another
organization still has the connector, and the last organization to remove it deletes it. A config
made on an organization's own OAuth client is that organization's alone and always goes with the
connector. Where each organization has its own Composio project (OpenBot Cloud), removing the
connector deletes that organization's configs. Deleting an organization follows the same rule: its
own configs go, and a shared one stays while another organization still has the connector.

**Removing the person** revokes each of their brokered connections at Composio before clearing the
rows, and reports what was revoked. The `brokered_connections` table has no key to the user record
and outlives it for exactly this reason, so offboarding can still find the connection after the
person is gone.

## What the grants narrow, and what they do not

The authorization config keeps Composio's default scopes. Narrowing them properly would mean
choosing scopes before anybody has been granted anything, which is backwards, so it is not done
pre-emptively. Stated plainly:

> **The vendor-side grant is as wide as Composio's own app asks for, and this deployment's grants
> are the entire narrowing.**

This page is where that is stated. The connector's own screen does not repeat it — worth knowing, because
an operator who reads only the screen will not meet it.

This is the position Notion is already in. What keeps a Bot's reach small is which actions are
switched on for it, and nothing at the vendor stands behind that.

## Blast radius

One vendor ends up holding every person's connection to every connector — which is the deal any broker
offers, and should be chosen rather than discovered. A Shared connector moves the radius from one person's
account to the team's: anyone the approval admits acts as that account. The approval and the
ask-before-write rule are the narrowing.

## Not built yet

**Every write through a Shared connector asks alike.** The ask-before-write rule on a Shared connector asks
before every write the same way, whatever Composio labels it.

**No way to give a Bot a whole large connector to search.** A Bot carries only the actions granted to it.
An administrator can pick many at once, by the read-only bulk action or by describing them in a
sentence, and a Bot whose run would carry more than 50 tools keeps its connector tools behind a
search over what it was granted. There is no path that lets a Bot search and run a connector's actions
without each one being granted, which is why a connector's action count is worth reading before it is
enabled rather than afterwards.

## See also

- [Architecture](../architecture.md) — where plugins, grants, policy and audit sit.
- [Configuration](../configuration.md) — `COMPOSIO_API_KEY`, and that it is optional.
- [Notion](notion.md) and [Google Drive](google-drive.md) — the same per-person shape, with the
  OAuth client registered here instead of held by a broker.
