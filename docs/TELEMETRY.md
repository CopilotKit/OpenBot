# OpenBot product telemetry

> **On Kubernetes, a team install connects to CopilotKit by default.** Separately from the usage
> events on this page, the `openbot` and `openbot-bundle` charts install a management agent that
> connects the install to CopilotKit's management service with its team license, with no step from
> you. Every minute it sends a heartbeat: OpenBot's version, chart and image digests, the last
> database migration, pod readiness counts, and upgrade state. It sends no conversations,
> messages, files, prompts, names, secrets or logs, and by default it upgrades nothing. It never
> runs on OpenBot Desktop, on the personal edition, on OpenBot Cloud, or without a team license.
>
> On a trial license it also sends health metrics, and usage and token counts, and none of it can be
> turned off: see [what a trial shares](managed-upgrades.md#on-a-trial-license). A trial connects
> with nobody approving it.
>
> With a paid license, to turn it off, set `management.enabled=false` on the `openbot` chart
> (`openbot.management.enabled=false` on `openbot-bundle`), or press Disconnect on Admin → Managed
> updates. [CopilotKit management on Kubernetes](managed-upgrades.md) lists what is sent.

> **An OpenBot your company runs checks GitHub for a newer release.** Once a day the server reads
> the newest release of the repository it was built from, and that release's signed security floor,
> so Admin can tell its admins when to update. Nothing about the installation is sent: no version,
> no id, and a plain User-Agent. It never runs on OpenBot Cloud, on OpenBot Desktop, or on a build
> that isn't a release. `OPENBOT_UPDATE_CHECK=off` turns it off. See [Checking for a newer
> OpenBot](configuration.md#checking-for-a-newer-openbot).

OpenBot forwards bounded usage events through the public `@copilotkit/shared` telemetry sender and the existing CopilotKit telemetry sink to PostHog. It adds no analytics database, migration, identity store, queue, replay service or administrator health endpoint. Local audit remains authoritative and independent of product analytics.

Bug reports are separate from these events. From OpenBot 1.2.14, a report a person sends with Report a bug goes to CopilotKit; `OPENBOT_BUG_REPORTS=off` turns that off. See [Bug reports](configuration.md#bug-reports).

## Configuration and scope

Set `OPENBOT_PRODUCT_TELEMETRY=1` to opt in on self-hosted, organization-hosted and local-evaluation servers. The desktop distribution follows its existing telemetry disclosure, and OpenBot Cloud, which CopilotKit runs, sends them by default; `OPENBOT_PRODUCT_TELEMETRY=0` disables these events. `DO_NOT_TRACK=1|true` or `COPILOTKIT_TELEMETRY_DISABLED=1|true` overrides collection everywhere. Existing `COPILOTKIT_TELEMETRY_URL` configuration still selects the shared sink.

`deployment_id` uses the existing `DEPLOYMENT_ID`, then `CPK_TELEMETRY_ID`, then `openbot-cloud` on OpenBot Cloud, or the literal `unknown`. `user_id` is an HMAC of authenticated actor and deployment scope using the server's already-required `KEY_ENCRYPTION_KEY`; the key and raw actor ID are never exported. Changing that key or deployment identifier changes the pseudonym. Unknown deployment scope is reported separately, not presented as a known deployment or globally unique person. API-key ownership does not establish the identity of an end user.

CopilotKit's own runtime, the library OpenBot runs its Bots with, sends events of its own whether or not product telemetry is on: OpenBot started, a run was asked for, started, ended or failed, and which agent framework a Bot uses. With a team license they carry an id from the license key, so CopilotKit can tell which customer's license they came from; [every field is listed here](managed-upgrades.md#events-from-copilotkits-runtime). `OPENBOT_PRODUCT_TELEMETRY=0` doesn't stop them; `COPILOTKIT_TELEMETRY_DISABLED=1` or `DO_NOT_TRACK=1` does. They always carry `app_id=openbot`, and carry this deployment's `deployment_id` only while product telemetry is on. OpenBot adds current execution context at its authenticated run boundary; it does not invent Intelligence project/tenant attribution. Intelligence must independently validate, persist and export matching context before cross-repository joins can be claimed complete.

## Intelligence run context

With product telemetry on, every run also states the shared Intelligence analytics context, version 1: `app_context_version`, `app_id=openbot`, `deployment_id` (or `unknown` when it does not fit `^[A-Za-z0-9_:.-]{1,128}$`), `app_user_hash` (the `user_id` pseudonym above), `trigger`, `surface`, `environment`, `purpose`, `root_task_id`, `parent_run_id` when known and `attempt`. Nothing else: no name, prompt, URL or raw identifier. A browser run carries it in `forwardedProps.__copilotkitAnalyticsContext`, which the CopilotKit runtime sends as `analyticsContext` on the thread lock. A headless turn and a Bot-to-Bot hop take the lock themselves and send it there, and never hand it to the agent. Whatever a browser sent under that key is replaced; with telemetry off it is removed and nothing is sent. The CopilotKit runtime OpenBot runs forwards it; `@copilotkit/runtime` 1.83.0 did not.

`surface` is the app that started the run, read from the request that asked for it, on every server: the app it names in `OpenBot-Client`. A run from OpenBot Desktop is `desktop` (Desktop adds its own name to its window's page's), from the web app in a browser `web`, from OpenBot Mobile `mobile`; a message sent with an API key is `api`; a request that names no OpenBot app is `unknown`. On OpenBot Desktop's own server every run from its window is `desktop`. A message sent at the API, and a group conversation's turns, carry the app that sent the message to the runs that answer it. Slack, Teams and SMS are `external_channel`; other headless turns are `unknown`. It is a label for counting and grants nothing. The shared Intelligence analytics context (version 1) has no `api`, so there an API run is `unknown`. A subagent carries the root task and surface of the run that started it, and a resumed turn its root task; a task's retry shares its first run's root with its own `attempt`. `purpose` is `ordinary` for every run the server sees.

## Events and interpretation

The event names are `oss.runtime.openbot.run_accepted`, `.run_terminal`, `.run_stop_requested`, `.capability`, `.result_viewed`, `.result_copied`, `.exception`, `.nudge_shown`, `.nudge_clicked`, `.nudge_dismissed`, `.desktop_installation_linked` (its own properties [below](#openbot-desktop-signed-in-to-openbot-cloud)), `.app_opened` and `.signed_up` ([below](#app-opens-and-sign-ups)), `.desktop_activated` ([below](#the-website-visit-that-brought-a-new-openbot-desktop)), the onboarding events `.onboarding_<step>_<action>`, `.onboarding_completed`, `.ai_connection_verified` and `.ai_connection_refused` ([below](#onboarding)). Common properties include `schema_version`, `app_id`, `event_id`, `occurred_at`, `deployment_id`, `deployment_kind`, `user_id`, `environment`, `openbot_version` and `openbot_edition`. `deployment_kind` is `cloud` for OpenBot Cloud, `desktop` for OpenBot Desktop and `self_hosted` for any other server. On OpenBot Cloud, whose `deployment_id` is `openbot-cloud`, `run_accepted` and `run_terminal` also carry `org_id`, the organization's opaque internal id, never its name; no other deployment sends it. `openbot_version` is the release the running server is, as its image is tagged and without the tag's `v` (`1.1.0`, `1.1.0-rc.2`); an internal build is `1.1.0-internal`; a development server or a local image build is `unknown`. `openbot_edition` is `team` or `personal`. Together they let a staged rollout be watched release by release. `environment` (and `deployment_environment`, the same value) says what kind of deployment sent the event, decided by the build it runs and not by `NODE_ENV`, which a Compose install and OpenBot Desktop leave empty: a build with a version (a release, a release candidate or an internal build) is `production`; a development server or a local image build, whose `openbot_version` is `unknown`, is `development`; a test run (`NODE_ENV=test`) is `test`. Events sent before this say `unknown`. Those that carry an `openbot_version` other than `unknown` came from such a build and count as `production`; those with no `openbot_version` at all predate it and cannot be told apart. [The queries](telemetry-queries.sql) read history this way. Run events carry known thread/run/root/parent IDs, `attempt_id=run_id`, a numeric `attempt` only when available, `trigger`, `surface` and `purpose`. Unknown linkage stays unknown.

`run_accepted` records entry into agent execution, rather than every HTTP run/connect request. Only runs OpenBot started as work are counted: a person's, a routine's, a subagent's or a hop's. The runtime's own runs on a Bot, naming a new conversation or offering suggestions, carry no OpenBot context and emit no run events. `run_terminal` records the observed `outcome`, bounded `failure_category`, duration, `is_root` and up to 256 `result_message_ids`. A run that ended because its model provider failed also carries `refusal_kind`, one closed name for what went wrong: `usage_limit` (a plan's usage limit, until it resets), `usage_credits`, `rate_limit`, `billing`, `key`, `model`, `outdated_client`, `too_many_tools`, `too_long`, `too_large`, `provider_down`, `connection_dropped`, `no_response`, `unreachable`, `declined` (the model declined to answer), `unknown`, `provider_error` (the provider answered 404 with no model named, 405 or 410: nothing at the model's address served the request, which is not a refusal) or `other` (the provider turned down what was sent). It is `null` on every other run, and never carries the provider's words. An actual protocol finish without an explicit failure is normal completion; source errors, cancellation and timeout remain distinct. The host may emit `run_stop_requested` with a bounded stop reason; this records a request, not a terminal outcome. A run OpenBot knows it stopped ends `cancelled` with `failure_category` `none`: a person's Stop (on a browser run or on a thread a headless turn runs in), a stop that reaches a subagent, a headless cancel or pause, and a paused hop. A headless turn stopped at its deadline ends `timeout`. A lost lock is not a stop. Missing terminal evidence is unknown. A child run never determines its parent's outcome. Human initiation, scheduled routines, followups and subagents remain separate triggers.

Capability events project allowlisted audit categories, stages, outcomes and source event names for connections/tools, approvals, Bot and routine setup, computer interventions and Learning sharing/access. They exclude raw audit payloads, customer-authored names, tool arguments/results, URLs and credentials. A connection check completes only with actual verification evidence. Automated tool activity is not a new human request; Skill access is not proof of successful application or improved output.

There is no producer-side first-success event. PostHog deduplicates stable `event_id` properties, then derives first observed ordinary human root success per known deployment/scoped user. This is first use within verified collection coverage, not a historical or global first. Desktop wizard setup activation remains separate. Viewing and copying do not imply satisfaction.

## Observed result consumption

The app sends these to `POST /api/v2/organizations/{organizationId}/product-events` (`recordProductEvent`), signed in, with an Idempotency-Key and keepalive, in a strict, size-bounded body. The older `POST /api/telemetry/product-events` takes the same body and sends the same event:

```json
{"kind":"result_viewed","threadId":"...","messageId":"...","surface":"web","runId":"optional"}
```

The allowed actions are `result_viewed|result_copied`, and `surface` is `web`, `desktop` or `mobile`. The server derives actor/deployment metadata and forwards the supplied thread/message identifiers as observations; it performs no telemetry database lookup and does not infer execution success or root ownership from browser fields. An optional run ID is only an observed identifier. `204` means the handler completed, including when telemetry is disabled; it is not a PostHog receipt. The UI does not retry or persist failed observations.

Channel chat and direct Bot chat observe a settled, nonempty assistant markdown body only when it has positive viewport intersection and its document is visible. Each mounted body reports at most once. Reload/remount submissions can repeat and share the server's stable event ID for query deduplication. Direct Bot chat records the existing full-answer copy action only after clipboard success. Consumption events carry `consumption_surface`; they do not carry a client-inferred execution outcome.

PostHog joins consumption to terminal execution through scoped user, deployment, thread and membership of `message_id` in `result_message_ids`. The browser need not know the run ID. Unmatched observations remain visible as missing joins; a matching terminal establishes the observed execution outcome, not usefulness.

Tool/activity-only outputs, nested code/table copy controls, native mobile and external-channel consumption remain outside this UI coverage. The notification sheet is an approval/question inbox with no delivered-result open action, so a bell click emits no result-open event. Existing feedback behavior is unchanged and has no new product analytics event.

## Errors

`oss.runtime.openbot.exception` reports an error OpenBot did not handle, in PostHog's own error-tracking shape: `$exception_list` (each entry's `type`, `value`, `mechanism` and a raw `stacktrace` of frames with `platform`, `filename`, `function`, `lineno`, `colno` and `in_app`) and `$exception_level`, built by PostHog's own builder and stack parsers. It also carries `exception_source` (`server` or `app`), `exception_mechanism` and `exception_fingerprint`, a hash of the error's type and the frames it was thrown from, for counting one kind of failure. It follows the same switch as every other event here: with product telemetry off nothing is built or sent.

The server sends one for an exception nothing caught (`uncaught_exception`, level `fatal`; the server still logs it and exits as before, after waiting at most two seconds for the send), a promise nobody handled (`unhandled_rejection`; the server keeps running, as before), and a request the server answered with a 5xx because a route threw (`http_5xx`, with `http_method` and the route's pattern as `http_route`, such as `/api/v2/organizations/:organizationId/bots/:botId`, never its address). It also sends one, marked handled, when a Bot's turn passes a model-call or token threshold (`run_runaway`, type `RunRunaway`), with the turn's thread and run ids, the threshold, its counts and, on OpenBot Cloud only, the organization's and Bot's opaque ids; never what was said.

The web app reports what its error screen caught (`error_boundary`), an error the page threw (`window_error`) and a promise nobody handled (`unhandled_rejection`) to its own server, at `POST /api/v2/organizations/{organizationId}/app-errors` (`recordAppError`), with keepalive and no retry. The server forwards it under the signed-in person's `user_id` pseudonym, with `app_surface` and the release the app was built for as `app_version`, so the browser never holds a telemetry key. The report also says where it happened, under the names PostHog's browser SDK uses: the route's pattern as `$pathname` and `app_route` (`/bots/$botId`, never the page's address), the browser's language as `$browser_language`, the browser's and operating system's names and major versions as `$browser`, `$browser_version`, `$os` and `$os_version` (from the browser's client hints where it has them, else its user agent string, which is never sent), and the page's `lang` as `page_language` with `page_translated` when a page translator had rewritten the page. These are the browser's own, never the server's user agent. A page sends the same error once and at most ten in all. An error from before the person's organization is known (the sign-in page, or signing in) goes to `POST /api/v2/app-errors` (`recordSignedOutAppError`), which needs no sign-in: the event names nobody and carries `app_signed_in: false`, and the server takes at most twenty a minute from one address and three hundred a minute in all, answering `429` past either. The address is only the limit's key and is never sent. Like a result view, the report is accepted and dropped where telemetry is off.

Nothing personal is sent. A message is scrubbed of secrets (the token shapes and credential names the command scrubber knows), email addresses, URLs past their scheme and host, IPv4 addresses, runs of seven or more digits, home directories' owners and anything quoted that is not a short identifier, so `reading 'map'` stays and `Unexpected token "what somebody wrote"` does not; then it is cut to 512 characters. A frame keeps the path of its file, never the deployment's host or a query. Request bodies, prompts, messages, tokens, emails and names are never read into an exception. An event holds at most four chained exceptions, thirty frames for the one thrown and ten for each cause, and is cut to fit the sink. Each server process sends at most five of one kind and fifty in all in any ten minutes.

## App opens and sign-ups

Each time the web app or OpenBot Desktop's window loads signed in, it sends `POST /api/v2/people/me/app-opens` (`recordAppOpen`) once, with no body, an Idempotency-Key and keepalive, and no retry. Inside Desktop it sends nothing unless the person shares usage data. The server sends `app_opened` under the person's `user_id` pseudonym with `app_surface`, read from the request as a run's `surface` is; its event ID comes from the Idempotency-Key, so a retry of one open counts once. A request signed in with an API key is refused. Where telemetry is off it is answered `204` and dropped.

OpenBot Cloud alone sends `signed_up` once per account, under the same pseudonym, with `signed_up_at` (when the account was made) and `signup_source` (`live` as the account is made, or `backfill` for an account made earlier, swept at start and every hour). Its event ID comes from the pseudonym, so it is one event per account. On OpenBot Cloud, `app_opened` and `signed_up` also carry `copilotkit_employee` and `test_account` as booleans, so the counts can leave those accounts out; the address they are read from is never sent.

## The usage pixel (Scarf)

**OpenBot Cloud and OpenBot Desktop count each load of the app with a Scarf pixel. An OpenBot a company runs itself sends Scarf nothing, and so does the personal edition run from source or from a container.**

Where it is on, each time the signed-in app loads, the browser asks once for Scarf's 1x1 image at `https://static.scarf.sh/a.png`, the way open.bot counts its visits. The request carries the app's pixel id, the app's origin (`https://my.open.bot/`, or Desktop's own address on the person's computer) and a cache-bust number. It carries nothing else: no person, organization, conversation, Bot or path, and no cookie. Its `Referer` is the origin alone. Scarf reads the company the request comes from and keeps no address ([Scarf's docs](https://docs.scarf.sh/web-traffic/)).

The server decides whether an app may send it, and says so to the app as `usagePixel` on `getDeployment`. It is true only on OpenBot Cloud, and on the personal edition OpenBot Desktop starts on the person's computer. No setting turns it on. Everywhere else it is false, and then the app loads nothing and sends nothing: the code that names Scarf is a separate file the page never fetches. `DO_NOT_TRACK=1|true` or `COPILOTKIT_TELEMETRY_DISABLED=1|true` on the server make it false too.

Where it is true, the app sends it only where the person allows it, by the same rule as open.bot's own pixel:

- Never in the EU or EEA, the UK or Switzerland. An app on a person's own computer has no country to read, so the app goes by the computer's time zone, and treats a time zone it can't place (such as UTC) the same way.
- Never where the browser sends Global Privacy Control.
- In OpenBot Desktop's window, only while Share usage data is on (it starts on), read at each load. From OpenBot's next start it also turns `usagePixel` off on the server Desktop runs, so a browser opened at Desktop's address keeps the choice.

## Onboarding

Onboarding's steps tell the server what happened on them, so the steps where people stop, go back or run into trouble can be counted. The web app or OpenBot Desktop's window sends `POST /api/v2/organizations/{organizationId}/onboarding-events` (`recordOnboardingEvent`), one report per event, with an Idempotency-Key and keepalive, and no retry:

```json
{"step":"about","action":"left","properties":{"way":"back","secondsOnStep":42}}
```

`step` is one of `terms`, `welcome`, `about`, `ai`, `apps`, `preferences`, `business` and `task`. `action` and every property are closed lists the spec names (`OnboardingEvent`, `OnboardingEventProperties`): a fixed value, a number or a yes or no, never a name, an address, a key or anything the person typed. Inside Desktop nothing is sent unless the person shares usage data.

The server sends `onboarding_<step>_<action>` (`onboarding_about_left`) under the person's `user_id` pseudonym, with `onboarding_step`, `app_surface` (read from the request as for `app_opened`) and each property under its name in lowercase words joined by underscores (`secondsOnStep` is `seconds_on_step`). Its event ID comes from the Idempotency-Key, so a retry counts once.

### Every step

Every step is `shown` when it comes on screen, with `position` and `total` (where it sits in this person's steps), `edition`, `role`, `in_desktop` and `returning` (somebody who finished before and is here only to connect an AI). It is `left` when it goes, with `way` (`continue`, `back`, `browser` for the browser's own buttons, or `finish` out of onboarding) and `seconds_on_step`. A step shown with no matching leave is a possible drop-off. Allow time for the person to continue and for best-effort reports to arrive. A finish whose save failed is `failed` on that step with `reason` `complete_failed`.

| Step | Action | Properties |
| --- | --- | --- |
| `terms` | `shown` | The common step properties and `updated` (the terms changed since they agreed). `total` is omitted for initial onboarding because the rest of the steps are determined after acceptance. |
| `terms` | `left` | `way` and `seconds_on_step`. Successful acceptance and navigation report `continue`. |
| `terms` | `get_started`, `agreed` | none |
| `terms` | `failed` | `reason`: `load_failed` or `agree_failed` |
| `about` | `saved` | `name_changed`, `organization_renamed` (yes or no, never the names) |
| `about` | `failed` | `reason`: `save_failed` |
| `ai` | `scope_chosen` | `scope` (`personal` or `organization`), `ai_provider` |
| `ai` | `connect_failed` | `reason` (`sign_in_failed`, `code_refused`, `wrong_page_pasted` or `connect_failed`), `ai_connects`, `ai_provider`, `ai_method`, `status` (the HTTP status) |
| `ai` | `skipped`, `add_more`, `change` | none |
| `apps` | `listed` | `count` |
| `apps` | `app_pressed` | `app` (its key from OpenBot's catalogue or the directory, such as `gmail`; `custom` for a server added by its address, whose id an admin chose), `added` |
| `apps` | `app_connected`, `sign_in_blocked` | `app` |
| `apps` | `failed` | `app`, `reason`: `add_failed`, `connect_failed` or `needs_key` |
| `preferences` | `vigilant_changed` | `on` |
| `preferences` | `notifications_allowed`, `notifications_blocked` | none |
| `preferences` | `failed` | `reason`: `vigilant_failed` or `notifications_failed` |
| `business` | `demo_opened`, `demo_booked`, `calendar_failed`, `calendar_closed`, `not_now`, `booking_page_opened` | none |
| `task` | `sent` | `run_id`, `source` (`suggestion` or `typed`), `suggestions_offered`; for a suggestion `suggestion` (OpenBot's own words for it, such as `triage_my_inbox`) and `suggestion_index`; for what was typed only `word_count` |

### Attempts and first-task activation

Group reports by `deployment_id`, `user_id`, and `onboarding_attempt_id`, with `org_id` where available. The browser or Desktop window assigns a random UUID to an attempt, scoped to the person, organization, and tab. Steps, Back, refreshes, and authentication redirects in the same tab reuse the UUID. Completion and sign-out clear it. Returning to onboarding after at least 30 minutes without a report starts a new attempt. The first step shown when the wizard opens with saved progress carries `resumed: true`, even when resuming starts a fresh attempt.

Use `onboarding_version` (`split_v1` for this flow) to compare revisions across app releases. Filter `returning: true` and `updated: true` when measuring entry into first-time onboarding. Older events may omit attempt, version, and run IDs.

The app reserves a fresh `run_id` for each `onboarding_task_sent` and hands it to the run that sends the first message. The event records submission intent and can exist even if setup or dispatch fails. Join it to `run_accepted` by `deployment_id`, `user_id`, and `run_id`, then join `run_terminal` by the same keys and `thread_id`. Count successful activation when that terminal event reports `outcome = success`. A missing terminal event leaves the outcome unknown. The linked run's accepted and terminal events also carry the attempt and flow version where provided. `onboarding_completed` measures setup completion and can carry the same attempt and version.

### Connect your AI

Your AI's `viewed` and `provider_clicked` make the "Connect your AI" funnel. When the list of providers opens, the step sends `viewed` once per visit, and `provider_clicked` each time the person chooses a provider in the list, and once more when they choose its way in where there are several:

```json
{"step":"ai","action":"provider_clicked","connects":"personal","provider":"anthropic","login":"api-key"}
```

A `viewed` report names no provider; `provider_clicked` must. Only Your AI's reports name a provider or a way in. `connects` says whose AI the step sets up: `organization`, `personal` or `desktop`. `login` is the way in, once chosen. The server sends them as `ai_connects`, `ai_provider` and `ai_method`.

The last step, `ai_connection_verified`, is never sent by an app. The server sends it after an AI connection is saved, and only when the server's own check with the provider passed, or the provider approved the sign-in the server keeps. This holds whichever way the AI was connected: the organization's or a person's own, from the app, the API or a Bot. A key the provider refuses is never saved, so it never counts. A key carried over unchecked (from the environment, or moved from another OpenBot) never counts either. It carries `ai_provider`, `ai_method`, `ai_connects` (`organization` or `personal`) and `verified_by` (`check` or `sign_in`). It never carries a key, an address or a model.

`ai_connection_refused` is the server's too: sent when its check with the provider refuses a connection, whichever way it was asked for, with `ai_provider`, `ai_method`, `ai_connects` and `refusal`, one of `key_refused`, `unreachable`, `model_unavailable`, `sign_in_missing` and `engine_not_ready`. It never carries a key, an address, a model or what the provider said.

### Finished

`onboarding_completed` is sent by the server the first time a person finishes onboarding, never again, with `onboarding_last_step`, the number of the step they finished on as the app saved it.

On OpenBot Cloud every onboarding event also carries `org_id`, and `copilotkit_employee` and `test_account` as booleans, as `app_opened` does, so the funnel can leave those accounts out. Like the other events from the app, a report is accepted and dropped where telemetry is off.

## Nudges

A nudge is a notice OpenBot shows a person once, such as the ask to star OpenBot on GitHub, which only the personal edition shows. When one is due is the server's rule (`shared/notices.ts`); the app reads it as `noticesDue` on the person's preferences, and saves either answer as the notice's id in `dismissedNotices`. What a person did with one is counted at `POST /api/v2/organizations/{organizationId}/nudge-events` (`recordNudgeEvent`), with keepalive and no retry, in a strict body:

```json
{"nudge":"star-on-github","action":"clicked","place":"card","surface":"desktop"}
```

`action` is `shown|clicked|dismissed`: the card was drawn, it was followed (for the star nudge, the repository opened), or Not now was pressed. `place` is `card` for the card above the message box, or `settings` for the permanent row in Settings → General, which has no shown event. `surface` is `web` or `desktop`. Nothing else is accepted. The server sends `nudge_shown`, `nudge_clicked` or `nudge_dismissed` with `nudge_id`, `nudge_place`, `nudge_surface` and `nudge_moment`, under the signed-in person's `user_id` pseudonym. `nudge_moment` is added by the server, never sent by the app: the win that made the card due (`result_copied`, `routine_succeeded` or `task_finished`), and null from Settings. The stable event ID is the person, the nudge, the action and the place, so a card drawn twice, or a link pressed twice, counts once: deduplicated, the counts are people. Clicked means the repository opened, not that a star was given; GitHub's own star count is the outcome. [Query F](telemetry-queries.sql) counts people shown, clicking and dismissing per nudge and moment. Like a result view, an event is accepted and dropped where telemetry is off.

## OpenBot for Business bookings

The OpenBot for Business calendar, in the web app and in OpenBot Desktop, is Calendly's, and the booking is Calendly's record. Its address (`shared/openbot-for-business.ts`) carries `utm_source=openbot_app`, `utm_medium=in_app` and `utm_content`, the screen that put it in front of the person, which Calendly keeps on the booking: `account_menu` (the account menu's entry, in every skin), `home` (the home page's Meet OpenBot for Business), `admin` (an Admin page that applies only to a team), `computer_line` (a Bot's line about a computer of its own), `self_host_banner` (the self-hosting bar's Book a call), `sign_in` (OpenBot Cloud's sign-in screen), `onboarding` (onboarding's Book a demo step), and Desktop's `welcome` and `move_to_cloud`. A place names the entry, not the page it sits on: a Bot's computer line on an Admin page is `computer_line`. Nothing about the person is added to the address. The tags are on the address whatever the telemetry setting, since they describe where a booking was made and reach only Calendly, with the booking. A calendar that could not load hands over to the OpenBot for Business page in the browser, which OpenBot does not tag. Desktop's setup window also counts its booker opened and a call booked in it, by place ([desktop telemetry](../desktop/TELEMETRY.md)).

## Desktop updates and the join with the server

OpenBot Desktop reports its own updates with four events. `oss.desktop.update_started` is sent when the download of a newer release begins, with `from_version` and `to_version`. `update_completed` is sent by the first launch of the new version, with `duration_ms` measured from the start of the download. An update the app did not run itself, such as the move from 1.0.3, which says none of these, is seen by the first launch of the new version: one `update_completed` from the version that last ran (the telemetry state keeps it; for a state saved before it did, the installation's release names it) with `observed_at_first_launch: true` and no duration. Where an older installation is still to be moved to the new release, it is sent once that move goes through; a move that is put back or fails sends `update_restored` or `update_failed` instead, never both. `update_failed` adds `duration_ms` and a closed `failure_class`: `network_unavailable`, `download_failed`, `signature_invalid`, `install_failed`, `permission_denied`, `restart_failed` (the next launch was still the old version), `restore_failed` (what failed could not be put back), `cancelled` or `unknown`. `update_restored` is sent when a Start's move of the installation to the new release fails and the previous release is put back with its database. Versions are app versions in their closed form, never free text, and the events are recorded only while the person shares usage data, like every other Desktop event.

An internal build reports its version with an `internal` label, as in `1.1.0-internal`, without the commit count and hash, so it is not counted as the release; the server says the same. Every Desktop event also carries `deployment_id`, the install id it is sent under. The Desktop hands that id to its server as `CPK_TELEMETRY_ID`, which the server's events carry as their `deployment_id`, so Desktop and server events join on it.

## OpenBot Desktop signed in to OpenBot Cloud

A Desktop that runs its own server joins it through `CPK_TELEMETRY_ID` (above). One signed in to OpenBot Cloud has no server of its own, and OpenBot Cloud's events carry Cloud's own `deployment_id`. So after a sign-in to OpenBot Cloud, while the person shares usage data, the installation id (the install id above) is reported once to `POST /api/v2/people/me/desktop-installations` (`recordDesktopInstallation`):

```json
{"installationId":"3f2c9a64-8e1b-4c7d-9a35-0b6e2d4f1c88"}
```

- **Who sends it.** After the window's sign-in, OpenBot Cloud's `/desktop/signed-in` page, with its new session, once it has traded the code; Desktop hands it the id in the address's fragment. After Move to Cloud's sign-in, Desktop itself, with that sign-in. Only OpenBot Cloud's own address is given the id: never a company's OpenBot or Cloud's staging copy, since sharing usage data is consent to CopilotKit, not to a company's server ([desktop telemetry](../desktop/TELEMETRY.md#openbot-cloud-sign-in-link) says when nothing is sent).
- **What the server sends.** `oss.runtime.openbot.desktop_installation_linked`, with the caller's `user_id` pseudonym, `installation_id` (the installation id, in lower case) and `credential` (`session` for the page, `app_token` for Desktop's own sign-in). Nothing else about the person or the computer.
- **Counted once.** The event id is made from the deployment, the pseudonym and the installation id in lower case, so the same person and installation is one event however often, and by whichever sign-in, it is reported: the window and Move to Cloud both sending it for one person, or a sign-in again, still count once by `event_id`. Another person or another installation is another event.
- **When it is dropped.** Where product telemetry is off, a valid report is answered `204` and nothing is sent. Each report has its own Idempotency-Key; the sender never retries, so a report sent to a server without the operation (`404`) is lost, not resent.
- **The join.** Desktop's events by `deployment_id` equal to `installation_id`, and the person's OpenBot Cloud events by the link event's `deployment_id` and `user_id`. It is a join, not a merge: no PostHog person is aliased. Query G in [telemetry-queries.sql](telemetry-queries.sql).
- **Not covered here.** A sign-out of OpenBot Cloud doesn't make a new installation id, so a second person who signs in to OpenBot Cloud on the same computer links the same installation ([desktop TELEMETRY.md](../desktop/TELEMETRY.md#openbot-cloud-sign-in-link)). That is a follow-up.

## The website visit that brought a new OpenBot Desktop

OpenBot's website, open.bot, may report the visit that brought a new OpenBot Desktop installation: `recordFirstTouch` (`POST /api/v2/attribution/first-touch`), with no sign-in, from a browser on the website's own origin only. It sends the installation id (the install id above) with the first visit the website kept: campaign tags, an ad click id, the landing path and the referring site. It does so only after the visitor accepts attribution on open.bot (no choice yet counts as no); without that it sends nothing. Only OpenBot Cloud with product telemetry on keeps a report: whole for 30 days, or, when a sign-in still kept came before it, to the end of that sign-in's 30 days (below), then, if it joined, only the record that the installation converted (below), until the account is deleted. The first report for an installation wins. Every other server, and OpenBot Cloud with telemetry off (`OPENBOT_PRODUCT_TELEMETRY=0`, `DO_NOT_TRACK`, `COPILOTKIT_TELEMETRY_DISABLED`), answers it and keeps nothing.

- **The join.** The installation's first sign-in to OpenBot Cloud (above) and its report join once, whichever arrives second, credited to that first sign-in's account, never to a later one from the same installation: `oss.runtime.openbot.desktop_activated`, with the caller's `user_id` pseudonym, `installation_id`, `surface` (`desktop`), the visit's `utm_source`, `utm_medium` and `utm_campaign` (each only when, lower-cased, it is 1 to 64 letters, digits or `._+-` and not shaped like an identifier (a UUID, or a run of 16 or more hex characters with a letter in it; an all-digit campaign id is kept); anything else, such as an address, is sent empty), `referrer_host`, `ad_platform` (`google`, `meta`, `linkedin`, `reddit`, or empty, named from which ad click id the visit had), `has_download_id`, and `copilotkit_employee` and `test_account` as booleans. Never an ad click id, `utm_term` or `utm_content` (free text that can hold a name or an address), a visitor token or the page's address. Its event id comes from the deployment and the installation, so a retry counts once. An installation the website never reported sends no `desktop_activated`; its sign-in is still `desktop_installation_linked`. Desktop reports the installation only when the person signs in, never when a launch resumes a saved sign-in ([desktop/TELEMETRY.md](../desktop/TELEMETRY.md), "When nothing is sent"), so OpenBot Cloud keeps that first sign-in for 30 days, or, when a report still kept came before it, to the end of that report's 30 days: the installation id and the account's own id (`desktop_installation_linked` carries the same installation id with the account's pseudonym, never its id). A report that arrives after the sign-in, for instance once the visitor accepts attribution on open.bot, joins it at once, and is kept no longer than that sign-in's own 30 days. A kept sign-in names nothing of a visit, is deleted when that time ends, and goes with the account. When its time ends, a report that joined is cut down to what proves the installation converted (its id, when it joined and the account's id), kept until the account is deleted, so a report or a sign-in after that never counts it again. Nothing is joined or sent for an account whose deletion is under way.
- **CopilotKit's CRM.** The same join goes, with the account's email and the whole visit (the ad click ids, `utm_term` and `utm_content` included, each campaign tag as the visit sent it), to CopilotKit's HubSpot through a form of its own for desktop activations, so a campaign can be credited with the install. With that form not configured, nothing is sent to HubSpot. Never for CopilotKit's own people or test accounts. A visitor token sent by a browser is never kept or forwarded. The join trusts that the browser Desktop opened belongs to the person who then signs in: on a computer two people share, one person's visit can be credited to the other's sign-in, the same limit any first-party cookie has. Only the visit's campaign fields travel that way, never a visitor token.
- **Retries.** A send that didn't go through is tried again every ten minutes while the report is kept whole, and so is a join that failed after the sign-in was kept. That includes a submission HubSpot refused because of the form: it is logged each time and sent again, whole, once the form is fixed. A sign-in OpenBot Cloud could not keep (its database failing at that moment) is tried once more at once. If that fails too, it is logged and lost: Desktop reports it once, so there is nothing to try again later, and the next account to sign in from that installation is kept as its first. Four sends are not tried again: a submission HubSpot refused for the address itself (an invalid or blocked email), a send cut off by a crash between its claim and the send (below), a send whose claim could not be given back (logged), and a send held back, or one that didn't go through, once the account's deletion had begun. HubSpot's form submissions take no idempotency key: one HubSpot accepted whose answer was lost is sent again and can show twice on the contact's timeline, with the same values. PostHog's event id keeps the product event once. Each send is claimed before it is made, so two servers never both make it, and a claim covers one attempt: a send that didn't go through gives its claim back for the next try. A server that stops cleanly waits for the HubSpot sends it started; one cut off by a crash keeps its claim and is lost.
- **Deleting the account** that joined a report deletes the report, or the record that it converted.

## Delivery and reporting limits

Sending is best effort through the existing transport. Apart from the activation sweep for `desktop_activated` and its HubSpot submission (above), which tries again from what OpenBot Cloud keeps, there is no local event journal, application-level telemetry retry, replay or exactly-once producer guarantee. Stable event IDs support deduplication in PostHog queries; physical sink/destination deduplication remains an external transport concern. Shared sender completion does not acknowledge destination receipt, and opt-out or unavailable transport can leave gaps.

[PostHog query definitions](telemetry-queries.sql) cover receipt/identity coverage, run outcomes, first observed success, capability use and message-to-terminal consumption joins. They are versioned examples, not installed dashboards or proof of received events. Set their coverage dates to the verified rollout and validate counts against actual destination records before publishing metrics. Keep unknown identity, missing joins, missing terminals, opt-out and surface exclusions visible. No internal/external customer classification is inferred.

The OpenBot maintainer owns producer investigation; the existing sink owner owns forwarding and destination receipt. Actual new-contract receipt, Intelligence context validation/export and live dashboard validation remain external completion dependencies. Website acquisition-to-activation linkage is unavailable without a verified handoff. No receipt canary is claimed for this corrected implementation.
