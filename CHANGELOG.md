# Changelog

What changed, for somebody deciding whether to upgrade. Written for the person running OpenBot, not
for the person who wrote the commit: a line belongs here when a deployment behaves differently
afterwards, and does not when only the code moved.

Newest first. `Unreleased` is what is on `main` and not yet tagged.

## Unreleased

- **Activity says how a person reached OpenBot.** Every event now records whether the person's own
  sign-in, an API key or one of OpenBot's apps (Desktop, the CLI, the phone app) made the call, and
  which key or app. A row a key made reads "with an API key"; one an app made, "in OpenBot Desktop".
  The audit API answers it as `credentialKind` and `credentialId`, and the CSV export adds them as
  its last two columns. Events from before this release have none.
- **Keys, app sign-ins and sessions are on Activity.** Creating and deleting an API key, letting one
  of OpenBot's apps sign in (or turning it down), the app receiving its sign-in, signing out of it,
  ending a session, adding or removing a way to sign in, changing an identity provider, a
  directory moving somebody between groups, and deleting one of your own Always allow rules each
  write an event.
- **An event nothing recorded a start for says so.** It used to read as started by a person. It now
  reads "Not recorded" (`initiatorKind: unknown`), and a directory's changes read as the directory's
  (`initiatorKind: directory`). The Started by filter has both.

## 1.2.8

**Before upgrading.**

- **Deprecated.** Each still works, answers with `Deprecation` and `Sunset` headers, and is
  removed no earlier than its sunset, and only once nothing uses it.
  - `GET /api/v2/organizations/{organizationId}/bots/{botId}/apps/{appId} query actions`: Sunset 2027-12-01.
    Send the actions in the body of `POST /api/v2/organizations/{organizationId}/bots/{botId}/apps/{appId}/read`
    (`readBotApp`) instead: fifty actions of 300 characters make an address longer than proxies carry.
  - `GET /api/v2/organizations/{organizationId}/people/{personId}/recording-titles`: Sunset 2027-12-01.
    Send the ids in the body of `POST /api/v2/organizations/{organizationId}/people/{personId}/recording-titles/read`
    (`readRecordingTitles`) instead.
- **Five migrations, all of them additions, and no downtime.** The database goes from
  `0206_artifacts_collab`, where 1.2.7 left it, to `0211_schedule_runs_schedule_created_index`.
  Every one leaves a database that 1.2.7's server still works against, so servers roll one by one
  and 1.2.7 keeps serving while they do:
  - `0207_embed_organizations`: a new table, for embedded sign-in, which no earlier release reads.
  - `0208_verifications_identifier_index` and `0209_accounts_user_id_index`: two indexes for
    signing in, built concurrently, so nothing waits on them.
  - `0210_users_embed_subject`: a new nullable column on people, which no earlier release reads.
  - `0211_schedule_runs_schedule_created_index`: an index on a goal's runs by when each was asked
    for, built online: concurrently, outside a transaction, with no write lock, so the previous
    release keeps reading and writing goal runs while it builds.

  On a database with many sign-ins or years of goal runs the index builds take longer, but nothing
  waits on them. As for every upgrade that changes the database, take a backup first: recovery is
  restoring it. Upgrading from 1.2.4 or older runs 1.2.5's migrations as well: read 1.2.5's
  Before upgrading first.
- **Nothing new is required.** No setting is added that a deployment must set. Embedded sign-in is
  off until `OPENBOT_EMBED_ISSUER` is set.

**Apps.**

- Browse apps opens with popular apps and category shortcuts. Search and Add custom MCP stay
  within reach as you scroll through the directory or your connections.
- Browse apps shows an app's initial when its logo doesn't load, in place of a broken image.
- Apps has one Add button, with Browse apps and Custom app (MCP) in its menu. GitHub's tile and page show GitHub's own mark. GitHub's page says that your account is connected, copies a repository's webhook address with one button, and removes a repository with Remove.

**OpenBot Desktop.**

- **Desktop's backend log no longer holds your email address.** Signing in wrote the signed-in
  person's email in plain text into `~/.copilotkit/cli.log`, the log of the tool Desktop sets up
  the backend with. It now writes the account's ids instead, and every line it writes has email
  addresses, tokens, keys and the user name in a home folder path taken out. A `cli.log` written
  before this update keeps what it already holds.

- **Desktop's sign-in address stays short, and a sign-in gets new features without signing in
  again.** Desktop asked for every permission the server listed, more than ninety, by name in the
  address it sends the browser to. That address grew past 2,048 characters, which broke sign-in to
  OpenBot Cloud until 1.2.7, and a sign-in kept only the permissions that existed when it was made. Desktop now asks for one
  permission, `openbot`, which stands for all of them, decided on each request, including ones
  added later. An OpenBot that doesn't offer `openbot` is asked for every permission it lists, as
  before.
- **The tab a sign-in ends on looks like OpenBot's sign-in pages.** The browser tab OpenBot
  Desktop shows when a sign-in comes back to it ("You're signed in", "Sign-in didn't finish", and
  "You signed in, but OpenBot didn't let the app in") has the same card, orb and type as the new
  sign-in pages, in light and dark. Its words are the same.
- **The setup window's text is on the same whole-pixel scale as the app.** On the smallest window,
  Docker Desktop's directions get a fifth line instead of being held to four.
- On Windows, a closed approval prompt for the Docker Desktop update says "Your approval is needed", not "Your password is needed", and is told from a failed install on a Windows in any language.
- When OpenBot's server stops under the window, the window goes back to setup about 10 seconds later on Windows too.
- **Desktop's window signs in and stays signed in the way a browser does.** Connected to OpenBot Cloud, or to any OpenBot from this release on, the window opens OpenBot's own address and keeps OpenBot's own session cookie. You sign in once in your browser. The sign-in then lasts as long as it does in a browser: 180 days without use, renewed each time it is used. A bad connection can't end it, because nothing is left to rotate. Signing out from the page or the menu ends it at once. Desktop's own calls (About, 1Password) use the same sign-in. An OpenBot from before this release, and a Desktop already signed in the old way, keep working as before until the next sign-in.
- **An install token that went in an address is replaced.** Desktops before 1.2.8 entered the window with the install's token in the address, so an upgraded install kept a working credential in the window's history and, through the Recorder, in the person's own browser. The first Start after upgrading gives the server a new token, and the window and the Recorder enter with it by themselves. On Windows, the window's history is cleared as it opens. Nothing to do.
- On Windows, saying No to Windows' approval prompt during the Docker Desktop update or the Windows Subsystem for Linux fix is now read as a No everywhere: OpenBot waits for Try again, without opening Docker's installer or saying the step didn't finish.

Tests (Windows-only tests run in real Windows PowerShell on CI's Windows job):
- `the_elevated_install_script_exits_1223_on_a_no_as_windows_says_it` and `the_elevated_launcher_exits_1223_on_a_no_as_windows_says_it`: on this PR's first commit they fed the old scripts the No exactly as Windows Server 2022 gave it (`InvalidOperationException`, no inner exception) and failed on CI's Windows job with `left: Some(1), right: Some(1223)`, as the e2e saw. With the fix they feed the new scripts the No as `Process.Start` gives it (a `Win32Exception` with `ERROR_CANCELLED`, no inner exception, thrown from a .NET method as `Process.Start` throws it), and pass.
- `the_elevated_install_runs_the_installer_and_hands_back_its_exit_code` and `the_elevated_launcher_runs_the_fix_and_hands_back_its_exit_code`: the real scripts on real Windows, with `Start-Process` replaced by its failing No so any use of it would show. The runner's Windows doesn't ask, so `cmd /c exit 7` and the WSL launcher's `exit 5` run elevated and their codes come back. A missing installer is a failure, not a No.
- `a_command_line_reads_back_as_the_arguments_it_was_made_from`: the installer's command line, quoted as Windows reads it.
- **An idle OpenBot Desktop asks its server about once every 25 seconds.** Desktop asked its own
  server about folder access every second and about refused connections every two seconds, about
  130,000 requests a day on an idle computer. The server now holds each ask until there is news,
  so an operation or a refused connection still arrives at once. With an older server, Desktop
  backs off instead. (the server's #986)

**API.**

- **Added: the scope `openbot`, for OpenBot's own apps.** It is every other scope of the `appOAuth`
  scheme, decided as each request is made, so a sign-in also gets scopes added after it was made.
  Only OpenBot's own apps (`openbot-desktop-oauth`, `openbot-mobile`, `openbot-cli`) may use it;
  for any other app it allows nothing. They ask for `openbot` and `offline_access`, and ask a server
  that does not list `openbot` in its metadata for every scope it lists instead. Apps that ask for
  the scopes by name keep working.
- **Changed: a token of OpenBot's own apps is allowed every scope, whatever it was granted.** A
  Desktop signed in before `openbot` holds the list of scopes there were then, and a refresh can't
  widen it, so each new scope refused it. Now it reaches every scope, new ones included. A token of
  any other app is allowed exactly the scopes it was granted.
- **Fixed: an open artifact hears who may see it in OpenBot Desktop connected to an OpenBot that
  runs elsewhere.** The artifact's socket (`artifactEvents`) took only the web app's session, an
  invitation's cookie, or nobody. Desktop's window signs in with an app's access token, so its
  socket was refused as not found on a private artifact that the same token could read, and Desktop
  missed every change to who could see it. The socket now also takes an app's access token or an
  API key, with the scope and organization it has on the artifact's REST operations. A credential
  that isn't good there opens what nobody signed in opens, as before.
- **Cheaper reads for apps that poll.** All additive; leaving the new inputs out does what it did.
  `listTasks` takes `status` (repeatable), so a screen of what waits on the person reads only those
  tasks. `listRoutines` and `listCheckInItems` take `botId`. `getRoutine` reads one routine by its
  id. `listConversationMessages` takes `after`, a message id, and answers only what was said after
  it. A goal says whether one of its runs is `running`. `getComputerScreenshot` takes `format`
  (`png`, `jpeg`, `webp`), `quality` and `maxWidth`, and `getComputerScreenshotImage` answers the
  same frame as the picture's own bytes, a JPEG by default, without base64.
- **Routines and goals load faster on accounts with long histories.** The Routines list read every
  run each routine ever had to find its newest one, and a goal's history read and sorted every run
  the goal had. Both now read only the rows they show.
- **`recordSignedOutAppError` reports an app's error from before anybody signs in.**
  `POST /api/v2/app-errors` takes the same report as the signed-in one, scrubbed the same way, and
  names nobody. It is held to 16 KiB, 20 a minute per address and 300 a minute per server, and
  answers 429 with Retry-After past those. (the server's #981)
- **Change hints for components, grants, deliveries and memory, and a lighter components list.**
  The conversation events socket's `dataChanged` names these four kinds too, and the deployment
  answer lists the kinds this server sends. `listComponents` takes `view` (`full`, `summary` or
  `published`), and both components lists answer with an ETag and 304 while unchanged. (the
  server's #1038)
- **A refused token says so.** A 401 for an API key or app token now carries
  `WWW-Authenticate: Bearer error="invalid_token"`, and a 403 for a missing scope carries
  `error="insufficient_scope"` with the scope, so an app can tell when to refresh. (the
  server's #984)

**Smaller addresses.**

- **Lists travel in a body, not the address.** Reading an app for the actions a Bot needs, and the
  titles of the recordings a learned skill came from, now send their lists in a request body, so a
  long list never meets a proxy's limit on an address. The web app uses the new operations, and
  falls back to the old ones on a server from before them.

**Conversations.**

- **A long conversation opened again comes to rest at its newest message.** When it was laid out
  shorter for a moment as it opened (its rows drawn again as the Bot's last turn was replayed), the
  browser pulled the view up to fit, and the view took that for the person scrolling up and stopped
  following. It came to rest partway up the history with the scroll-to-end button showing, seen most
  in WebKit: OpenBot Desktop on a Mac, and Safari. Now only the person (a wheel, keys, a touch, the
  scrollbar) stops it following.
- **An interrupted turn's notice can be dismissed, and stays dismissed.** The notice under a turn
  that was interrupted ("The Bot was interrupted before it finished") had no way to close it, and
  came back on every reload. It now has a Dismiss button beside Carry on, Escape closes it too, and
  it stays closed for that turn in this browser, through reloads. What the Bot saved stays on
  screen, and writing to the Bot still carries on. The next turn's notice shows as usual.
- A reply whose connection drops part way, or whose page comes back before the network does, catches up within a second or two of the connection being possible again, instead of waiting up to 45 seconds.
- **A turn the server could not carry on after your approval now says so, with Carry on.** The step
  you approved shows what came of it instead of turning for good. The conversation shows the
  stopped-turn notice, and Carry on picks the turn up.
- A reply that finished no longer says "The Bot stopped before it finished" when the page comes back on a slow network. Before, the notice could appear while the saved copy was still catching up.
- A reply no longer stays cut short when the page comes back after the Bot finished and the saved copy is still catching up. The reply fills in as the saved copy catches up.
- **Fixed: the message box says when your next message answers a Bot's question.** While a Bot waits on a question in a conversation, the message box now says "Type your answer…", and a screen reader names it the same. Once you answer, it goes back to "Ask anything".
- **A conversation with a very long turn opens again, quickly, without the tab running out of memory.** A turn of thousands of steps, such as reading a week of meeting recordings part by part, used to put every step's result into the page, hidden in its folded line, and the tab could be closed by the browser before the answer showed. A folded step now draws what it holds when it is opened, and the conversation shows its answer straight away.
- **Long answers are easier to read.** A Bot's reply, and the Markdown in an interface it draws, are set with shadcn/typeset: more space between paragraphs and above headings, a longer line height, list markers outside the text, and a quote as a plain rule instead of grey italics. Tables, code blocks and formulas are drawn as before.
- **A document a Bot cites is a link at the size of the sentence.** A Google Doc, Sheet, Slides, Drive file or Notion page was a small bordered pill; it is now underlined like any other link, with a small glyph for its kind in front. Screen readers still hear its kind.
- **A conversation's text is 15px.** The person's messages and the Bot's replies are set at 15px, down from 16px, and so is the message box on a computer: still a size above the 14px of the app's rows and buttons. On a phone or a tablet the message box stays at 16px, so Safari doesn't zoom the page when it's tapped.
- **A Bot keeps a plan on a long job, and the person watches it fill in.** On a job of three or more steps, a Bot whose server offers the `update_plan` tool writes a short checklist and ticks it off as it goes. It is drawn as a quiet list under the question while the job runs, and folds with the rest of the work once the answer is in. Each firing of a routine keeps a plan of its own, and answering a question the Bot asks mid-way carries the same plan on. An app from before this release shows the plan's calls as ordinary steps.
- An open conversation with a Bot that has a computer no longer asks OpenBot every second who is using the computer: it asks only when OpenBot says the computer changed hands.
- **A component published in the Playground is drawn in a conversation.** A Bot calling one was shown "Not shown: … is not available to this Bot" in every conversation, even though the component was published for every Bot and the server allowed the call. It is drawn now, and a Bot held back from a component is still told it is not shown. A refusal names the component by its title.
- **A conversation broken by a tool call with no name works again.** A model could start a tool
  call without a name. It was kept that way, and every later message in that conversation was
  refused by the model, on Claude and on Gemini alike. Such calls are now left out before every
  request, so those conversations answer again with no change to what is stored, and a call with
  no name is never kept again. This holds for built-in Bots and for Bots you connect. (the
  server's #1004)
- **A reply that ends having said nothing says the Bot couldn't answer.** A turn that ended with
  no words and no steps, for example on a damaged image, used to leave nothing under the message.
  It now says the Bot couldn't read the image you attached, or that the model declined the
  message, or "couldn't answer this message. Try sending it again." Routines and tasks are
  unchanged. (the server's #1008)
- **Conversations no longer wait on each other after an approval.** A server carried on one
  approved action at a time, so a long turn in one conversation held up an approved action in
  another, even with another Bot, until it ended. Each conversation is now carried on by itself.
  Approvals in the same conversation still go one after the other. (the server's #1033)
- **An approved step carries on through a busy moment.** When the service that keeps
  conversations was slow or briefly failing, a step you approved could be left turning for good.
  OpenBot now waits up to three minutes for the conversation to be free, and gives back a hold
  its own failed run left behind. If it still can't carry on, the step says so. The action is
  still done once. (the server's #1049)
- **A conversation stops trying to name itself when the model account is out of credit.** Naming
  a new conversation used to ask again every minute, five times, even when the organization's own
  model key was out of credit. Out of credit now stops at the first refusal and is tried again a
  day later. A rate limit waits longer each time, and never less than the provider asks. More of
  the providers' out-of-credit wordings now get OpenBot's billing sentence in a reply too. (the
  server's #1002)

**Bots.**

- **A provider's error part way through an answer is told as the refusal it is.** When Anthropic
  or OpenAI failed in the middle of streaming an answer (overloaded, a rate limit, out of credit,
  an invalid request), the conversation showed the raw error, or on the LangGraph (TypeScript)
  engine only "The Bot stopped before it finished answering". It now ends the way the same refusal
  does when the provider answers it at once: in plain words with the provider's own, and the
  billing sentence when the account is out of credit. This holds for built-in Bots, the LangGraph
  (TypeScript) engine and Bots you connect over AG-UI (the server's #1006).
- **A Bot you connect over AG-UI can use an app's tool it finds part way through a reply.** Before,
  a Bot on the Claude Agent SDK adapter couldn't call a tool its search found until your next
  message.
- **Built-in Bots on a Claude plan spend less on each turn.** Each step of a turn now carries on
  the same conversation with the model instead of starting over, so most of it is read from the
  cache. A Bot that holds many app tools also loads each tool only when it needs it.
- A Bot's group in Needs you no longer says "nothing waiting on you" above a question or an approval that waits on you. It says how long they have waited, or nothing.
- **A Bot you connect reads from apps several at once.** A Bot on OpenBot's LangGraph engine, or
  connected over AG-UI, ran a step's app reads one at a time. They now run together, as a
  built-in Bot's do. Writes, actions on a Bot's computer and components still run one at a time,
  in order, and a read your organization asks about still puts one card in front of you. (the
  server's #1012)
- **A Bot built with Google's Agent Development Kit can make pictures on Gemini.** Gemini turned
  down the picture tool's shape option in the form the kit passed it on. The option is now
  written in a form Gemini takes.

**Security.**

- **The install token stays out of every address OpenBot Desktop and the Recorder open.** Desktop
  opened its own OpenBot, and handed the Recorder an address to open in the person's browser, with
  the install token in it, so the token landed in the browser's history and its sync. Desktop now
  asks the server for a one-use code, good once for a minute, and opens the address with that. With
  a server from before the codes it enters as before, until that server is upgraded.
- **Self-hosted Compose has no published tokens, and a Bot's computer can't reach the supervisor.**
  The computer and supervisor tokens no longer fall back to defaults printed in OpenBot's own
  files. `scripts/start.sh` makes both into `.env` and replaces published ones on the next start,
  making the computers and the supervisor again with every volume kept. The supervisor, which holds
  the Docker socket, now shares a network with the server alone, so a Bot's shell has no route to
  it. OpenBot Desktop and the Helm chart already made their own tokens.
- **The Claude Agent SDK harness no longer writes an internal secret to its log** on every model
  call.
- **A sign-in can only be finished in the browser that started it.** A sign-in through OpenBot
  Cloud is tied to its browser by a signed cookie. A code from another browser, a swapped or
  altered cookie, or one older than an hour lands on "This sign-in has expired" and signs nobody
  in. (the server's #978)
- **SSO becoming required signs out OpenBot Desktop and the command line too.** It used to end
  only browser sign-ins and leave app sign-ins working. (the server's #982)

**The web app.**

- **A page shown again doesn't join a conversation a second time while its Bot is still writing.** A page shown again asks a moment later whether its Bot's run is still going. A run still going used to end that check as if nothing of it could reach the page, so the page joined the conversation again in the middle of the reply. It now waits as it does for any quiet run, and joins again only if nothing arrives in that time.
- **Text is larger and on whole pixels.** The type scale was 15/16 of Tailwind's, so every size
  was a fraction of a pixel. It is now Tailwind's own: rows, names and fields are 14px (were
  13.125px), labels, times and counts 12px (were 11.25px), body text 16px and page titles 24px.
  A row with a description is 2px taller. A conversation's messages keep their size.
- **The line under a row's name is the name's size.** It was a step smaller (12px). It is now
  14px, in a muted color. A row with a description is 4px taller.
- **Changed: an idle tab no longer polls.** An open conversation, the approvals inbox, routines, goals, tasks, memory, components and the rest are read again when OpenBot says they changed, so an idle tab asks OpenBot almost nothing and stays current. A routine's or goal's runs show the newest 20, with Show more for older ones.
- **What would happen opens from an older all-digit Try a change link.** That kind of link showed an error screen. It now opens the page starting from the Audit row's action.

**Running OpenBot.**

- **The management agent fetches a release's manifest once, not every minute.** Every heartbeat
  reply carried the desired release's manifest twice. The agent now says which manifest it already
  holds, and a reply leaves it out while it is unchanged. A new release's manifest still arrives in
  full, and is still checked against its signed digest before it is applied. Management agents from
  earlier releases keep getting the manifest in every reply, as before.
- **Self-hosted Compose: health checks that mean it, and no restart loop.** The computer's and the
  supervisor's health checks now count an error answer as unhealthy, and on Docker Engine 25 or
  newer they check once a minute after a fast start. A server that stops for bad configuration
  says why and waits five minutes before it is started again, instead of restarting at once for
  ever, and `scripts/start.sh` prints its reason straight away.
- **The management agent talks to Kubernetes in-process and stops rewriting unchanged Flux objects every heartbeat.** It no longer starts kubectl (the image no longer carries it): a heartbeat where nothing changed makes a handful of reads and no writes.
- **Allowed email domains hold on every way in.** With `SIGNIN_ALLOWED_EMAIL_DOMAINS` set (the
  chart's `config.allowedEmailDomains`, which now also takes a list), a person at another domain
  is turned away on every sign-in: the OpenBot Cloud sign-in, Google, Microsoft, Okta, Apple and
  company SSO. Sign-ins, API keys and app tokens made before the setting stop working, and an
  address at another domain can't be invited. The refused page says why. Unset, nothing changes.
  (the server's #1003)
- **A log line says what held the memory when a server nears its limit.** The first time a server
  passes 75% of its container's memory limit, it writes one `memory-watchdog` line: its memory,
  the Bot runs in flight with their steps and sizes, and the jobs running. Only ids, counts, sizes
  and durations, never content. `OPENBOT_MEMORY_WATCHDOG_SHARE` and
  `OPENBOT_MEMORY_WATCHDOG_EVERY_MS` set when and how often, and
  `OPENBOT_MEMORY_WATCHDOG_HEAP_SNAPSHOT=1` also writes a heap snapshot. Without a container
  memory limit it never fires. (the server's #1013)
- **New gauges for refusal alerts.** The internal `/metrics` serves
  `openbot_http_server_errors_30m`, the responses of 400 or above in the last 30 minutes by route,
  status and one of 64 caller buckets, so an alert can ask for more than one caller, and
  `openbot_hosted_sign_in_refusals_5m`, the OpenBot Cloud sign-in's refusals in the last 5
  minutes. No caller's id or address is in a label. The OpenBot Cloud sign-in's routes are now
  labelled as themselves, not as `/api/auth/*`. (the server's #998)
- **Metrics say whether an error status is a model provider's.** When the model gateway passes on
  a provider's own answer, such as a 429 from an organization's own provider account, the request
  log says `"statusFrom":"provider"`, and the request metrics carry `openbot_status_from`
  (`provider` or `openbot`), so an alert can leave it out. (the server's #1031)
- **A gauge says which server leads the scheduled work.** `openbot_scheduled_work_leader` on the
  internal `/metrics` is 1 on the server that runs routines and other scheduled work, and 0 on
  the others. (the server's #1035)
- **Refused OpenBot Cloud sign-ins reach the management service.** A managed install's collector
  now sends the sign-in refusal counter, with its step and status, so refused sign-ins are seen
  without waiting for someone to report them. (the server's #981)

**Long tasks.**

- **Claude costs far less on the built-in engines.** The LangGraph (TypeScript) engine, the
  LangGraph (Python) engine and the Mastra Bot now mark the tools, the instructions and the
  conversation for Anthropic's prompt cache, so each step of a long task reads what the step before
  it sent at a tenth of the price instead of paying for all of it again. A proxy in front of Claude
  that refuses the field is asked again without it. Nothing changes for OpenAI or Gemini.
- **A long task on OpenAI or Gemini keeps its cached prefix.** Past 100,000 tokens, old tool
  results are now cleared down to 60,000 at once and then left alone until the conversation grows
  past 100,000 again, instead of one more result on every step, which changed the cached prefix on
  every step.
- **A step of a long task no longer sends the whole conversation back.** The LangGraph
  (TypeScript) engine ended every step with a copy of the whole thread, so a task of many steps
  sent the server the conversation over and over. It now sends only what the step added.
- **A Bot starts every independent part of a job together.** Given a job of many independent
  parts, a built-in Bot started its subagents one to three at a time, and waited for each group
  before the next, so a job of 21 parts took about seven groups in turn. Every Bot is now told to
  start every independent part in one step, since the parts queue and start by themselves as
  places free, so the same job finishes in a fraction of the time.
- **A long task no longer runs the server out of memory.** A task of hundreds or thousands of
  steps, such as reading a week of meeting recordings, could take a server past its memory, and
  every conversation on that server then ended with "the Bot stopped". The server no longer
  copies the whole conversation at every step and every streamed word, and no longer keeps the
  steps a run has already finished. (the server's #995, #1036 and #1039)
- **Subagents start only when the server has room.** Before it starts a subagent, a Bot now waits
  until the server is under 70% of its memory limit with that subagent counted. One always runs,
  so a busy server is slower, never stuck, and the Bots waiting take turns. This holds for every
  Bot, built-in or connected. (the server's #1011)
- **A long task that asks for your approval at each step finishes.** Each stop to wait for you
  stored the whole conversation twice, so a task such as reading thirty meetings and messaging
  each organizer stopped partway with "the Bot stopped". Each stop now stores only what names the
  step. (the server's #1034)

**Less sent over the network.**

- **The web app reads again only what changed, and polls only as often as what it shows.**
  Dismissing a question, connecting an app, turning one on or giving one to a Bot no longer reads
  every list on screen again. A dropped conversation socket reconnects at a random moment, so a
  deploy doesn't bring every tab back at once. A reply already on screen is read once, not three
  times. The browser button polls every second only while a Recorder records. Bot replies read
  your preferences from a visible tab at most every five minutes. Subagent cards share their reads.
  Settings, This computer measures memory every 30 seconds. A call the app stopped waiting for is
  stopped on the server too. Sending a message no longer waits on a model read.
- **A Bot's computer is asked who has the controls less often when nothing moves.** Every open
  view of a Bot's computer, and every open conversation, asked about once a second, all day, even
  from an OpenBot Desktop window that was minimised. It still asks every second while something
  changes, slows to every 10 seconds when nothing does, asks every 30 seconds while the Desktop
  window is behind another app, and not at all while it is out of sight. Any change, any press on
  the page, or the window coming back brings the one-second pace back at once.
- **A step on a Bot's computer no longer uploads the whole conversation.** Where the server offers it (`computerStepsByReference` on `deployment`), the web app and OpenBot Desktop send a step by its run and its call, and the server reads the conversation from what it kept of the run. A step in a long conversation sends a few hundred bytes instead of the whole history, each of the times it is asked again while the computer starts. Against a server that doesn't offer it, or one that kept nothing of the run, the whole conversation goes as before.

**Signing in.**

- **Signing in or renewing a sign-in returns you to a long page with everything on it.** A page
  whose address was long, such as Home with a long question waiting in it or the what-if page with
  its action, lost what was in its address on the way through a sign-in or a renewal, and you
  landed on Home without your words. Such a page now comes back by its path, and what was in its
  address is kept in that tab and put back when you return.
- **A bad or missing network no longer signs anybody out.** In a browser and in OpenBot Desktop, an
  answer that isn't OpenBot's own refusal (no network, a timeout, a 5xx, a 429, a Wi-Fi sign-in page
  or a proxy's error page) keeps the sign-in: one line says "You're offline, or {host} isn't
  answering. OpenBot will reconnect by itself.", the screens keep what they show, and everything is
  asked again when OpenBot answers. Only OpenBot answering 401 (or, in Desktop, refusing the sign-in
  itself) signs out.
- **OpenBot Desktop keeps its sign-in through a refresh whose answer was lost.** It asks again at once
  and keeps asking for up to 110 seconds, inside the two minutes the server (from this release on) answers a repeated refresh the same way. Launched offline, it waits on
  its opening screen and reconnects by itself, with Stop reconnecting as the way out. Its token
  expiry now survives the computer sleeping, a held write is sent once more after a refresh, and it
  refreshes only on a 401 about the token, never on a hosted sign-in that needs renewing. When a
  sign-in truly ends, Desktop says so: "The OpenBot at {host} ended your sign-in. You may have signed
  out somewhere else, or an admin changed your access. Sign in again to keep going."
- **A write interrupted by a hosted sign-in renewal is sent again whatever its body**, JSON, form
  fields or files up to 2 MB, with an Idempotency-Key so it is never done twice.
- **OpenBot can run inside another app's page, signed in by that app.** With `OPENBOT_EMBED_ISSUER`,
  `OPENBOT_EMBED_JWKS_URL`, `OPENBOT_EMBED_AUDIENCE` and `OPENBOT_EMBED_ORIGINS` set, a host page sets
  `window.__OPENBOT_EMBED__` or calls `configureEmbed({ apiBaseUrl, getAssertion, onSignedOut })`.
  The web app then trades the host's short-lived signed token for an OpenBot session instead of
  showing its own sign-in screen. When the session ends, it asks the host for a fresh token once per
  page visit, never on a link hover, and a token OpenBot refuses shows a page that says why, with
  Try again. Signing out inside OpenBot stays signed out until the host page loads again. When the
  host signs a different person into the same browser, the previous person's session and their
  Recorders end. Setup and the token's rules are in docs/configuration.md, "Embedded sign-in".
  Nothing changes for a deployment that doesn't set `OPENBOT_EMBED_ISSUER`.
- **What an admin typed and hadn't saved is still there after a hosted sign-in renewal.** The renewal leaves the page and comes back to it; text typed into the page's fields (a search, a note, the next address to invite) is now put back where it was. Never a password or a one-time code, and never what the interrupted write itself sends again.
- **An OpenBot Cloud sign-in keeps where it lands in a cookie, and a refused one is a page.** Where
  a sign-in through OpenBot Cloud lands is kept in a short-lived cookie, not in the address. A
  browser turned away on its way through gets a page that says "Couldn't sign you in" and how to
  try again, instead of raw text. Programs still get JSON. (the server's #978)
- **Sign-ins last months, renewed each time they are used.** A sign-in in the web app, the phone
  app or OpenBot Desktop now lasts 180 days unused, and starts the 180 days again as it is used.
  An app's sign-in no longer ends when the browser sign-in it was approved in ends. Signing out,
  an admin removing you and deleting your account still end it at once. (the server's #982)
- **The sign-in pages apps open are redesigned.** The page OpenBot Desktop, the command line and
  the phone app open, and the permissions, expired and refused pages after it, are a centered
  card in the web app's typeface over Home's background. On OpenBot Cloud the one main button
  reads "Sign in or create an account", says new accounts start on a free usage-based trial, and
  the page links the terms and privacy policy. How signing in works is unchanged. (the
  server's #988)
- **Signing out of OpenBot Desktop ends on a signed-out page.** The browser used to land on the
  sign-in screen. It now lands on a page that says you're signed out and can close the tab. (the
  server's #984)
- **Turned away for your email domain, you can sign in with another account.** On OpenBot Cloud,
  "Back to sign in" after a refused domain or an unverified address now also signs you out of the
  CopilotKit account that was refused, so the next sign-in asks which account to use. Before, it
  went straight back to the same refusal. (the server's #1046)

**Recorder.**

- **The Recorder stays quiet after Stop, and does less while it records.** After Stop, it no longer
  wakes its background worker every 30 seconds for as long as the tab is open. While it records, it
  sends one request every 30 seconds instead of two (signing the browser out still ends the
  recording), its mark looks at what lies under it only when the page changes, the held steps are
  written to disk about once a second at most (a step you took is still written at once), and the
  popup updates when something changes instead of asking every second.

**The look.**

- **Lighter lines.** Borders and dividers in the web app, OpenBot Desktop and the phone app are the
  text color at 10% in light and 12% in dark, down from 20% and 16%, so cards and rows read less
  boxed. A customer's theme that sets `--border`, `--input` or `--sidebar-border` keeps its own
  value. Checkboxes and radio buttons keep their stronger edge, and the scrollbar's thumb and
  OpenFuse's sheet handle are now drawn in the secondary text color so they stay easy to find.
- **Menu rows are taller.** The rows in the Settings and Admin menus are 36px, up from 32px. The
  app's main sidebar is unchanged.
- **One filled add button beside the page title.** Bots, Skills, Memory, the Vault, Teams, a Bot's Routines, API keys, and Admin's Skills, Apps, Vault, Teams, Boundaries and Identity providers each drew their add button their own way: plain, outlined, large, or in a section lower down. Each is now the same filled button with a plus, beside the page title. Empty states keep their outlined button.
- **Memory says Add fact** on its button and its dialog, and no longer has a "Your memories" heading under the page title.
- **Settings and list pages read as lists, not admin forms.** Rows sit flat, split by thin lines,
  with no box around each list and no icon beside every row. Icons stay where they tell rows apart,
  such as app marks and file kinds. Section titles are small labels, and each page and section
  opens with one short sentence. A longer explanation, such as the full approval rules, is behind
  "Learn more".

**Routines.**

- **Routines shows what is on and what is paused.** Each row has its own on/off switch and says when it runs next, or "Paused" and when it would run. A Bot's group heads with its name and "3 routines".
- **A routine's page is shorter.** The switch and Edit sit beside its title, what it does comes first, Run now is a row, and Delete is at the bottom of the page. Every switch says On or Paused.
- **New routine fits on one screen.** When is one line of controls, and Done when, Posts in and Name are under Advanced settings. Time zones show only when they differ from yours.

**OpenBot Cloud.**

- **The free trial warns before it runs out, and the dialog at the end shows what stopped.** From
  80% used, a line under the message box says how much is used, with Add a card for an owner or an
  admin where OpenBot offers it, and "Ask an admin to add a card" for a member. Once it's used up,
  the dialog shows your own Bots marked Paused, says how many runs were used and that your Bots,
  conversations and memory are all kept, and shows the full bar. An owner or an admin gets the
  price, $5 per member a month, and Not now beside Add a card. A member sees the owners and admins
  to ask, with their roles. Settings, Organization's Plan row says "When it's used up, Bots pause
  until a card is added."

**Artifacts.**

- **A wider gallery, and an artifact opens full page.** The Artifacts gallery is wider, with three
  cards a row on a desktop window, two when the window is narrower and one on a phone. An artifact
  opens full page in the main pane, edge to edge, instead of in a side panel or a sheet, with its
  controls (Back, the title, the tabs, the version, Share, Download, More) in one row. Back, the
  browser's Back and Escape return to the gallery where you left it. Links to an artifact open the
  same full page. The panel beside a conversation is unchanged.

**The conversation list.**

- **New conversation and Search are labeled rows, and the list has Pinned and Recents.** The top of the Conversations panel has New conversation (⇧N), Search (⌘K) and Artifacts. Search opens the command palette, which searches every conversation, so the search box in the panel is gone. Pinned conversations sit under Pinned, the rest under Recents.
- **A working conversation says so where its age goes.** While a Bot works, its row says "Working", "Waiting on Research Bot" or "Running a routine" at the right, and keeps its height. With a mouse, how long ago a conversation was used shows when you point at it; on a touch screen and in a narrow window it always shows.

**Skills.**

- **A skill opens on its own screen, read first.** Every skill someone wrote opens at
  `/skills/<command>`, in both editions and in Admin. The screen shows who wrote it, its one-liner,
  the tools it needs and its instructions. Edit opens the form on the same screen. A workspace skill
  opens the same way, with no Edit. The side panel no longer edits skills, and its old addresses
  open the new screen.
- **Skills lists come first.** Your skills and Workspace skills are above the setting for who else's
  Bots use your skills.

**Vault.**

- **The personal edition's Vault counts your saved logins** in the heading over the list.

**Memory.**

- A fact a Bot formed says where it read it in plain words: "From Google Drive · Nov 13", with the link on the app's name and the day in your locale. "Needs review" is a label of its own.

**Bot pages.**

- **A Bot's pages say what it is doing, and its setup is edited in place.** A Bot's page lists its routines with an on/off switch each, paused ones included: at most five, then All routines with the total. Setup edits the name, title and what the Bot does in place, with one Save. On Activity a routine says Running now, or On and when it runs ("Every weekday at 9:00") in place of "due · 2 weeks ago", and a task's buttons sit on the right. The Computer page starts with whether the Bot's computer is asleep or awake, and Skills counts what it lists. No API or database change.

**Approvals.**

- Settings, Approvals asks "Ask before: Risky changes or Every change" with a select. An organization's locked rule shows its setting in a select you can't change.

**The account menu.**

- **The menu under your name is shorter.** It was eleven rows. Now it starts with your name and
  email, then your current organization, then Admin, Settings and Help, then Sign out. The current
  organization shows its avatar and opens a list of your organizations. Your own one reads
  Personal. Invitations waiting for you and New organization are in that list too. Help holds Get
  the desktop app, Get troubleshooting logs and the version. OpenBot for Business is offered only
  when you aren't working in a shared organization.
- **Teams is in Settings, under Organization.** Organization settings and Teams left the menu.
  Teams' pages are now at `/settings/teams`, and links to `/teams` still open them.

**A Bot's computer.**

- **A task on a Bot's computer starts each step sooner.** Choosing the tools a run needs is now
  done once per message, not again each time a task on the computer carries on. Each repeat cost
  one to two seconds and a model call on the deployment's own key. (the server's #1018)
- **Showing who holds a Bot's computer costs the server less.** Every open window asks often who
  is using a Bot's computer. The server now answers those asks from one shared look at the
  computer, at most two seconds old, instead of up to three looks each time. Your own actions
  still see the computer as it is now. (the server's #1014)

**Admins.**

- **The audit trail opens under long filters.** A long enough filter made the trail's first page
  fail. Its page links now stay short, and a link made before still pages. (the server's #1038)

**Web app and OpenBot Desktop.**

- **Apps.** Your apps groups existing connections in one grid with reconnects first. Browse apps handles discovery. Add custom MCP is visible beside search.
- **Conversations.** The sidebar restores its header action and inline history search, with Artifacts above search.

## 1.2.7

**Before upgrading.**

- **No migrations.** The database stays at `0206_artifacts_collab`, where 1.2.5 left it, so 1.2.5
  and 1.2.6 upgrade to 1.2.7 with their servers rolling one by one, with no downtime. Upgrading from
  1.2.4 or older runs 1.2.5's migrations as well: read 1.2.5's Before upgrading first.
- **No downtime, and nothing new is required.** No setting is added or changed.

**Signing in.**

- **OpenBot Desktop signs in to OpenBot Cloud again.** Since 1.2.5, choosing "Continue with OpenBot
  by CopilotKit" in OpenBot Desktop stopped at once with `[query.returnTo] Too big: expected string
  to have <=2048 characters`. Desktop asks for every permission the server offers, and the artifact
  permissions 1.2.5 added took the address it returns to past that limit. A return address that long
  now stays on the server for up to an hour while the person signs in, and is used once, so the
  sign-in goes through with any number of permissions. It is checked as a return before it is kept
  and again when the person comes back, as before. Desktop needs no update. The web app and the phone
  app were never affected.
- **A refused hosted sign-in is logged.** It writes `hosted-sign-in-refused`, with the step and the
  reason but never the value sent, and counts on `/metrics` as `openbot.hosted_sign_in.refusals`.

## 1.2.6

**Before upgrading.**

- **No migrations.** The database stays at `0206_artifacts_collab`, where 1.2.5 left it, so 1.2.5
  upgrades to 1.2.6 with its servers rolling one by one, with no downtime. Upgrading from 1.2.4 or
  older runs 1.2.5's migrations as well: read 1.2.5's Before upgrading first.
- **No downtime, and nothing new is required.** No setting is added or changed.

**Artifacts.**

- **Artifacts open in apps signed in before 1.2.5.** 1.2.5 gave artifacts permissions of their own,
  and an app's sign-in keeps the permissions it was first given through every refresh. So OpenBot
  Desktop, the phone app and the CLI, signed in before 1.2.5, were refused every artifact, and the
  card in the conversation and the Artifacts page said each new one "was deleted, or it isn't shared
  with you any more". The server now lets such a sign-in open artifacts as it could open the Bots, a
  read for a read and a change for a change, as it does for the other things that got permissions
  of their own later, so they open with no new sign-in and no app update. A browser was never
  affected.
- **A refused sign-in no longer looks like a deleted artifact.** Only "not found" means an artifact
  is gone or isn't the person's now. When a sign-in may not see artifacts, the card, the viewer and
  the Artifacts page say "This sign-in can't see your artifacts. Sign in again." instead.

**Your account.**

- **Deleting your account on OpenBot Cloud finishes.** Since 1.2.4 deleted an account at once, a
  deletion could stop part-way and answer that it couldn't finish (503) when the person's own
  organization was the one made for them when they signed up for OpenBot Cloud, which OpenBot may
  not close. Each try, and each pass of the server's backstop, stopped at the same step. That
  organization now stays with its owner, OpenBot's side of it is deleted with the account, and the
  deletion finishes. A deletion already stopped this way finishes on the person's next try, or on
  the backstop's next pass without them. A failure that may pass, such as the sign-in service out of
  reach, still stops the deletion to be finished later.
- **Deleting your account while you're the only admin of a shared organization tells you first,
  and deletes nothing.** On OpenBot Cloud an organization with other members can't lose its only
  admin, and that was found out only at the last step, after most of the account was already
  deleted, with a 503 on every try. When the person is the only admin of an organization that has
  other members, including members who have never opened OpenBot, Settings now lists it before
  they press anything ("You're its only admin: make someone else an admin."), and asking anyway is
  refused at once ("You're the only admin of <organization>. Make someone else an admin, then try
  again.") with nothing deleted. Once someone else is an admin there, the deletion goes ahead and
  they keep the organization.

**Conversations.**

- **A long conversation opens at its newest message.** Opened again, it could show its history
  partway up, with the scroll-to-end button showing, when its newest turn arrived a moment after
  the rest: a read of its history a moment behind, or a turn asked from another device while it was
  closed. That turn was taken for one just sent and lifted to the top of the view, its answer below
  the fold. Only a message sent in the open conversation is lifted now, so a turn sent from another
  device while the conversation is open here is followed to the end instead.
- **A Bot's wait for a person stops when it can never be carried on.** When a Bot handed its
  browser to a person and the conversation was then deleted, or the person left it, every server
  asked about that wait on every pass, for ever, and logged `person-wait-not-carried-on` each time
  (about 36 times a minute on OpenBot Cloud for three such waits). Such a wait is now given up,
  with the reason kept, and cleared after a week. A wait that may still be carried on, such as one
  whose conversation another server is busy with, waits 30 seconds before it is tried again,
  doubling to 15 minutes, and is given up after about a day. The person sees the same as before:
  once the conversation is free, the turn is carried on with the call answered as it would have
  been.

## 1.2.5

**Before upgrading.**

- **Migrations run at start: three, and all are expands.** The database moves from
  `0203_work_items_announce_due`, where 1.2.4 left it, to `0206_artifacts_collab`. Each adds only
  new, empty tables that no 1.2.4 server reads or writes, so the upgrade rolls its servers one by
  one, with no downtime. Each waits at most 5 seconds for its locks and 60 seconds for a statement,
  and gives up rather than hold reads behind a long transaction. Every new table keeps one
  organization's rows to that organization.
  - `0204_artifacts_store` adds `artifacts`: each artifact's title, kind, owner, audience and the
    conversation it came from. Never its content, which lives in the artifact store (below).
  - `0205_artifacts_share` adds who an artifact is shared with (people and teams, as viewer or
    editor), invitations to people outside the organization (their one-time codes kept only as
    hashes), requests for access, and each organization's artifact policy.
  - `0206_artifacts_collab` adds comment threads and their comments, who has an artifact open, what
    each person allowed a page artifact to use, and the small documents a page keeps.
- **Artifacts need a versioned bucket of their own, and are off until you give them one.** Every
  version of every artifact is kept as a version of one object in that bucket, never in the
  database and never in the files bucket. The server reads `ARTIFACTS_STORE` (`s3`, `gcs` or
  `azure`) and `ARTIFACTS_BUCKET`, with `ARTIFACTS_PREFIX`, `ARTIFACTS_REGION`,
  `ARTIFACTS_ENDPOINT`, `ARTIFACTS_FORCE_PATH_STYLE` and `ARTIFACTS_AZURE_ACCOUNT_URL` beside them.
  Credentials are the artifact store's own (`ARTIFACTS_ACCESS_KEY_ID` and
  `ARTIFACTS_SECRET_ACCESS_KEY`, `ARTIFACTS_GOOGLE_APPLICATION_CREDENTIALS`,
  `ARTIFACTS_AZURE_CONNECTION_STRING`), so the files store's keys never reach it; without them the
  server uses its own identity. With neither `ARTIFACTS_STORE` nor `ARTIFACTS_BUCKET` set, the server
  keeps no artifacts and the artifacts API says so (`ARTIFACTS_UNAVAILABLE`). As it starts, a server
  given a store writes a probe object twice and checks that the bucket kept both versions and
  refused a stale write; if not, it does not start, and says which bucket, which identity and what
  to change. Leave no lifecycle rule that expires old versions on that bucket: they are people's
  history.
- **The artifacts host.** Share links, and every page an artifact draws, are served from a host of
  their own (`ARTIFACTS_PUBLIC_HOST`), never the app's, so a page runs sandboxed on another origin
  and can never reach the app's sign-in. Unset, there is no artifacts host and pages are not
  framed. Behind Cloudflare, `ARTIFACTS_CLOUDFLARE_ZONE_ID` and `ARTIFACTS_CLOUDFLARE_API_TOKEN` (a
  token allowed only Cache Purge on that zone) let the server purge a page from Cloudflare's cache
  as soon as it stops being public; without them it purges nothing.
- **Pages are compiled on the server.** A page artifact is built with OpenBot's design system before
  it is shown, and the packages it names are installed from `https://registry.npmjs.org/`
  (`ARTIFACTS_NPM_REGISTRY` names another registry), so the server needs to reach one.
- **Compose.** `docker-compose.yml` adds `object-storage` (a MinIO build, pinned by digest) and
  `object-storage-init`, which makes the `openbot-artifacts` bucket and switches versioning on at
  every start. Both are on the `data` network only, with no published port; the server starts once
  the bucket is ready. `ARTIFACTS_PORT` publishes the artifacts host on 127.0.0.1 alone, and a
  single-user OpenBot refuses any artifacts host that isn't loopback. Set
  `OBJECT_STORAGE_ACCESS_KEY` and `OBJECT_STORAGE_SECRET_KEY` for a stack you start by hand; OpenBot
  Desktop makes its own for each installation.
- **Kubernetes.** The `openbot` chart's new `artifacts` values are off by default and render nothing
  until set: `artifacts.publicHost`, `artifacts.cloudflare` and `artifacts.objectStorage`, which
  takes a bucket you already made and refuses one unless `versioning: enabled` says versioning is on.
  With an ingress or an HTTPRoute, the artifacts host is routed to the server too; add it to your TLS
  and DNS as you did the app's host. The chart README has a command per cloud to make the bucket and
  turn versioning on.
- **No downtime, and nothing new is required.** The upgrade rolls (`openbot.ai/requires-downtime`
  stays `"false"`). Every new setting is optional; without them a deployment runs as 1.2.4 did, with
  no artifacts.

**Artifacts.**

- **A Bot's work is kept, versioned and shareable.** When a Bot makes a document, a deck, a
  dashboard, a sheet, a diagram or a page, it makes an artifact: a card in the conversation that
  opens beside it, and a page of its own under Artifacts. Documents, decks, dashboards, sheets and
  diagrams are drawn with OpenBot's own components; a page is built with OpenBot's design system,
  and runs sandboxed. Every Bot gets the artifact tools, a Bot connected over AG-UI as much as one
  OpenBot runs.
- **Every version is kept.** Each save is a new version (v1, v2, v3). Step back through them,
  compare two, and restore an older one, which adds a new version rather than losing any. A save
  made on an older version than the current one is refused instead of overwriting someone else's.
  Artifacts can be renamed, duplicated, pinned and deleted.
- **Share it.** An artifact is seen by its owner alone, by everyone in the organization, or by anyone
  with its link. Share it with people and teams as viewers or editors, invite someone outside the
  organization by email with a one-time code, and take any of it back; a viewer who loses access is
  closed at once. People without access can ask for it. Admins decide whether public links, outside
  invitations and pages using connected apps are allowed, and how many days earlier versions are
  kept (for good unless they set it; the latest version is always kept). Turning public links or
  outside invitations off closes the ones already given.
- **Download it as a real file.** A document as PDF, Word or Markdown; a deck as PowerPoint, PDF or
  pictures; a dashboard as PDF or a picture; a sheet as Excel or CSV; a diagram as SVG, a picture or
  PDF; a page as one HTML file, PDF or a picture.
- **Comment on it, and hand a comment to a Bot.** Comment threads sit on a version, on a stretch of
  text or on one part of a page. Send to Bot hands a thread to a Bot, which answers for the person
  who sent it, with their access, and may resolve it. Who has an artifact open shows as their
  pictures, which an admin can turn off. Someone on a public link or an outside invitation sees the
  artifact alone, never its comments or who else is there.
- **Pages that do more ask first.** A page artifact can keep data, ask the model, use the viewer's
  connected apps and know who is viewing, each only after that person says yes.
- **On OpenBot Desktop** artifacts are kept in a versioned store on the computer and served on
  their own port. There are no public links or outside invitations there, because a computer has no
  address anybody else can open.
- **Moving to OpenBot Cloud carries artifacts,** each with every version and the files it uses.

**Security.**

- **The web app turns on Trusted Types** (`require-trusted-types-for 'script'`), so the browser
  refuses to put script into the page except through OpenBot's own policies.

## 1.2.4

**Before upgrading.**

- **Migrations run at start: six, and all are expands.** The database moves from
  `0197_windows_computers`, where 1.2.3 left it, to `0203_work_items_announce_due`. A 1.2.3 server
  works against the new schema, so the upgrade rolls its servers one by one, with no downtime. None
  rewrites a table or fills in rows. Each waits at most 5 seconds for its locks and gives up rather
  than hold reads behind a long transaction.
  - `0198_app_access_request_note` gives a request for an app a nullable note and an urgent flag
    (a constant default, so the table is not rewritten), and lets a request close as superseded
    (below, under Apps). A 1.2.3 server never writes either column, and reads a superseded request
    as one no longer waiting.
  - `0199_account_purges_pseudonym_and_files` adds two nullable columns to the account purges
    table, for deleting an account at once (below, under Your account). The old
    `account_deletions` and `account_deletion_pauses` tables are emptied and no longer used; they
    are dropped in the next release.
  - `0200_app_request_notices` adds one new, empty table: the notices that tell admins someone
    asked for an app. No 1.2.3 server reads or writes it.
  - `0201_audit_secret_scrub` replaces the audit trail's append-only rule with one that also lets
    `openbot scrub-audit-secrets` take secrets out of rows already written (below). It takes no
    lock on the tables, and a 1.2.3 server never asks for it.
  - `0202_work_items_open_index` builds an index on the work queue's unfinished rows, concurrently
    and outside a transaction, so writes carry on while it builds. It gives the build at most 30
    minutes.
  - `0203_work_items_announce_due` adds a trigger that announces work as soon as it is due, so the
    servers look for work when there is some instead of polling for it every second or two.
- **Each server now limits how much one person, API key or organization may ask of it.** On OpenBot
  Cloud one person's open page asked for a heavy read about 800 times a minute and slowed every
  server for everybody. Every signed-in request now counts against its caller, per server: a
  person may have 24 requests in flight and start 3000 a minute (1000 at once), an API key 8 in
  flight and 600 a minute (200 at once), and, where a deployment holds several organizations, an
  organization 64 in flight and 6000 a minute (2000 at once). A deployment of several servers lets
  a caller about that much on each. One more is refused at once with 429, the code `RATE_LIMITED` and a `Retry-After` in
  whole seconds, never queued. A person's requests take at most half of a server's database
  connections and an organization's all but one, and one statement of a request may run 15
  seconds before it is answered 503 with `Retry-After`. Bot runs, routines and the server's own
  work are never limited. On by default. `OPENBOT_REQUEST_LIMITS=off` turns it off;
  `OPENBOT_LIMIT_{PERSON,API_KEY,ORGANIZATION}_{PER_MINUTE,BURST,CONCURRENT}`,
  `OPENBOT_LIMIT_{PERSON,ORGANIZATION}_CONNECTIONS` and `OPENBOT_REQUEST_STATEMENT_TIMEOUT_MS`
  change the numbers, and on Kubernetes the `openbot` chart's `server.requestLimits`. A refusal is
  logged once every 10 seconds per caller and limit. The apps wait and try again quietly (below,
  under Conversations), and the API documents 429 on every signed-in operation.
- **A database session left idle in a transaction ends after 60 seconds.** Every OpenBot session
  sets `idle_in_transaction_session_timeout` to 60 seconds, and nothing holds a transaction open
  across a call to the file store any more.
- **Clear old secrets out of the audit trail after upgrading.** The trail hid a secret only in a
  field named like one, so a key inside a command a Bot ran, or a tool's arguments, was kept as
  written. From this release every value has its secrets taken out before the row is written (see
  Security). For rows written before, run `openbot scrub-audit-secrets` in the server's image: it is
  a dry run that says what it would change, `--apply` changes it, and `--id <row id>` checks one
  row. A changed row keeps every field and is marked with when it was scrubbed.
- **No downtime, and nothing new is required.** The upgrade rolls (`openbot.ai/requires-downtime`
  stays `"false"`), and every new setting is optional.
- **Deprecated.** Each still works, answers with `Deprecation` and `Sunset` headers, and is
  removed no earlier than its sunset, and only once nothing uses it.
  - `POST /api/v2/people/me/account-deletion/cancel`: Sunset 2027-12-01. There is nothing to
    cancel: it always answers 409 `ACCOUNT_DELETION_UNDER_WAY`. Kept for apps from 1.2.1 to 1.2.3.

**Pictures.**

- **Every Bot can make a picture in the conversation.** Ask any Bot, built in or connected over
  AG-UI, for a picture and it makes one with `generate_image`. The card appears at the shape asked
  for while the picture is made, then shows it with what was asked for, the model and the size, and
  opens full size with Download. A Bot can also change a picture already in the conversation. In a
  group conversation and in a task's report the picture comes with the Bot's answer, and when one
  Bot asks another for a picture it sits under that Bot's answer. When no picture is made, the card
  says why in plain words, with the way on where there is one: Connect an image model, Verify your
  organization (OpenAI asks some organizations to verify before they make pictures), a plan's image
  limit with when it resets, or the provider's refusal.
- **Which model makes it.** OpenBot picks the model from the AI connections you have; there is
  nothing to set. An OpenAI API key makes pictures with GPT Image 2. A Google Gemini key makes them
  with Gemini's image models, Nano Banana 2 by default. On OpenBot Cloud and a self-hosted OpenBot, a
  paid ChatGPT plan (Plus, Pro, Business, Enterprise or Edu) makes them with GPT Image 2. Anthropic
  keys, a Claude plan and xAI make none. With more than one, the default is the one from the
  provider you chat on, and your first picture names the others, which you can ask for by name.
- **On OpenBot Desktop, signing in with your ChatGPT plan doesn't make pictures:** OpenAI doesn't
  allow image generation through that sign-in. To make pictures in Desktop, connect an OpenAI API
  key or a Google Gemini key.
- **Each AI provider's page says whether it makes pictures.** Settings → AI providers has an Images
  row on each connection: "Made with GPT Image 2", "Nano Banana 2, when someone asks for it", or
  "Not available with this connection". API: the model catalogue answers `imageModels` and
  `imageModel` (null when there is none).

**Conversations.**

- **See which app the Bot is using, and reopen its steps after it answers.** Running app steps
  show the app and the action. Finished steps fold into one line above the answer. Replies also
  get clearer headings, lighter tables, labeled charts and a Copy button closer to the text.
  Generated charts and tables show their shape while data arrives and fill in as values stream.
- **Going back to a conversation shows it at once.** Each click between conversations drew an
  empty transcript, then every message sliding in again, while the conversation joined its thread
  and read its history. The app now keeps what the conversations opened most recently showed (up
  to 20, up to about 50 MB each and 100 MB in all), in memory only, and draws that while the
  history is read behind it; what is new since comes in when it arrives. A conversation opened for
  the first time since the page loaded, or left while its Bot was still working, loads as before.
  Nothing kept is stored on the computer, and signing out or switching organization lets it go.
- **A conversation opened again reads only what is new.** It used to read its whole history on
  every visit. It now asks for what follows the turns it already has, from the start of its newest
  turn, and keeps the rest. This needs a CopilotKit Intelligence and a CopilotKit runtime that
  understand `after` on a thread's messages; against older ones the whole history is read, as
  before. OpenBot's server now runs on CopilotKit 1.88.1-canary.openbot-thread-after, which is
  1.88.0 with only that change added. AG-UI stays 1.0.2.
- **A long conversation opens with its history.** Its history takes the server several
  seconds to read, and the app gave each read 1.5 seconds before asking again, up to five times on
  one opening. None could answer in time, so a long conversation opened empty with "Couldn't load
  earlier messages" unless one read happened to be quick, and each of those reads still made the
  server build the whole history. Now a conversation asks once as it opens, shows that it is loading
  until the history arrives, and draws it then. The message box works meanwhile, as before. Only a
  read that the server refuses, or that gets no answer in 15 seconds, says the history couldn't be
  loaded.
- **A Bot that finished while its subagents worked says it finished.** A Bot that handed its work
  to subagents went quiet for minutes, and with the server slow to answer meanwhile, the
  conversation said "The Bot stopped before it finished" with Carry on under a run that went on to
  its answer. The app now gives the server a minute to answer instead of 15 seconds, asks again how
  the run ended for about twenty seconds when the server has not written it yet, and follows a run
  still going again rather than calling it stopped. When it does lose touch with a run, it says so
  ("OpenBot lost touch with the Bot") instead of saying the Bot stopped.
- **Carry on keeps every subagent's work.** When a Bot's run failed right after its subagents
  answered (its model turning down the next step), one of the answers was lost, and the others
  were kept as text quoted twice over. Carry on then told the Bot one subagent never
  ran, and the Bot said that part gave nothing. Every answer is now kept, as it came back, and
  Carry on hands all of them to the Bot.
- **One person's subagents no longer slow everybody else on their server.** On OpenBot Cloud a Bot
  that handed its work to five subagents at once made the two servers running it answer other
  organizations in 10 to 30 seconds for minutes. The work in one organization now takes turns for
  the server's database connections, so another request waits only for what is already running,
  and a run's events no longer copy the whole conversation each time, which took most of the
  server's time on a long carried turn.
- **A turn keeps going with the app closed when the Bot shows its work in cards.** A Bot showing
  its progress as a checklist, a table or a notice stopped at its next card once OpenBot Desktop
  was quit, the tab closed or the phone locked, and opening the conversation again did not start
  it. The server now answers those cards in the run, as the page would have, so the turn reaches
  its answer, and Stop still ends it. Decisions that wait on the person still wait for them. Built-in
  and connected AG-UI Bots alike.
- **A command you stopped reads as stopped.** Pressing Stop while a Bot ran a command left its line
  saying "Running a command". It now reads "Run a command, interrupted" and its card "Not
  completed", live and when the conversation is opened again.
- **Over the request limit, the app waits and says so calmly.** A read the server refuses with 429
  is tried again quietly after the wait the server gives, doubled for each refusal in a row, up to a
  minute, and what is on screen stays. A polling read slows down the same way. A write refused 429
  says the server's sentence and is not sent again by itself, and a run refused 429 says so calmly
  instead of reading as a refusal for good. A save that worked says it is saved at once, even when
  the refresh after it is refused, and a conversation whose history read is refused reads it again
  after the wait, keeping what it already shows.
- **Copy, where you need it.** The latest reply's Copy is always shown, an earlier reply's shows
  when you point at it, and your own messages have a Copy beside them on hover. On a touch screen
  they're all shown.
- **The Computer no longer opens by itself while a Bot browses.** It opened beside the
  conversation, or over it on a narrow window, as soon as a Bot used its browser, during the first
  task too, and took the conversation away from whoever was reading it. Now the Computer button
  shows a green dot while the Bot is using it; open it to watch. It still opens when a Bot needs
  you there, to take over or type a password.
- **The scroll-to-latest arrow no longer sits on text.** While you're scrolled up, the conversation
  fades out under it.
- **A conversation moved from another organization no longer asks for tasks that stayed behind.**
  Its task cards asked for their task again and again and read Working for ever. A task that isn't
  here now draws no card, and the Bot's own words stay.
- **Home's / menu opens on the message box.** On a first visit to Home, typing / opened the skills
  menu at the page's bottom right, partly off the screen. It now opens on the box, as in a
  conversation.

**On a phone.**

- **A run catches up a moment after the page is shown again.** In Safari on a phone, switching to
  another app for a few seconds mid-run left the conversation on "Thinking" with Stop up for most
  of a minute after the run had finished, or for good. The page now gives its connection five
  seconds to come back when it is shown again, then asks the server: a finished run is shown
  finished and one still going is joined again. And the server now refuses a connection whose join
  token is spent instead of opening it and closing it, so the page gets a new one within seconds
  rather than trying the spent one hundreds of times.
- **The keyboard goes away once a message is sent.** On a phone the caret stayed in the message box
  after Send, so the keyboard covered the answer. A computer keeps the caret in the box, as before.
- **The notifications offer reads on a 400px phone.** Its sentence was one word to a line beside
  its buttons; the buttons now go under it.

**Bots.**

- **New Bot lets you choose its default model.** A Bot that runs here can start on the model you
  pick when you make it, such as a design Bot on Claude Opus. Leave it alone and the Bot uses your
  default, as before. You can still change it later in the Bot's Setup. API: `createBot` takes
  `defaultModel`, checked as a change to it is.
- **Connect more providers from the model picker.** The plus beside the model search opens
  Settings → AI providers. It shows only to people who can connect one there.
- **A Bot's key can be added, replaced and removed.** A Bot connected to an agent of its own had no
  way to be given a key once it was made, so after a move to OpenBot Cloud every message failed
  with a 401 and nothing led to a fix. Its Setup now has a Key row under Agent URL, saying whether a
  key is set (never the key) and opening a screen to add, replace or remove it. A run refused by the
  Bot's own address with 401 or 403 says so and links to that screen for whoever manages the Bot,
  also after a reload. A move now brings each Bot's key with it; on OpenBot Cloud a bar names any
  Bot a move couldn't bring a key for, each a link to its key. Setup's other text fields (Name,
  Title, What it does, Instructions, Agent URL) open a screen each instead of a dialog. API:
  `removeBotKey`, the run error code `BOT_KEY_REFUSED`, and the move note `bot-key-not-brought`.
- **A new Bot answers on OpenBot Desktop's Claude plan.** Since 1.2.1, a Bot made from New Bot on a
  Claude plan failed its first message with "... can't run because OpenBot's LangGraph engine isn't
  answering." On a Claude plan Desktop runs the plan's own engine, the Claude Agent SDK, and no
  LangGraph engine, but new Bots were still sent to a LangGraph engine nothing was running. A new
  Bot on a Claude plan now runs on the Claude Agent SDK, as one on a ChatGPT plan runs on the OpenAI
  Agents SDK, and says so in the Bot API's `framework`. With an agent of the person's own picked in
  setup, a new Bot now says "... isn't running here" rather than "isn't answering", since there is
  no LangGraph engine to wait for. Where a harness was picked in setup, the server no longer looks
  for Compose's `agent-langgraph-ts` service.
- **A Bot on Gemini 3 or later finishes what it started with a tool, on every engine.** 1.2.2 fixed
  this on the LangGraph engines. On Google ADK, AG2, CrewAI, Langroid, Mastra and Strands, a Bot on a
  Gemini key saved in Settings or OpenBot Desktop, or on OpenBot Cloud's AI connection, still stopped
  once a tool's result came back, with Google's "Function call is missing a thought_signature". CrewAI
  now sends each call back with the signature Gemini gave it, as LangGraph does, and so does ADK when
  the same process answers the result. Where an engine cannot keep it, the call goes with Google's
  documented placeholder for a call whose signature is not available. Requests to every other
  provider and model are sent as before.
- **A Bot asked by a paused Bot doesn't answer.** A hand-off queued just before its asking Bot was
  paused still ran in that Bot's name. It is now dropped, and a Bot's Activity shows a dropped
  hand-off as skipped or failed, not delivered.
- **A run a person started is labeled Manual.** A routine's runs, and a goal's schedules, listed it
  as "Run now", the same words as the button above it; it now reads Manual, beside Scheduled and
  Triggered.

**Apps.**

- **A Bot reads an app's long answer to the end.** A meeting's transcript, a long document or any
  other answer longer than 20,000 characters used to be cut there, with no way for the Bot to read
  the rest: asked to sum up a meeting, a Bot never saw most of it and went looking elsewhere. Now
  the Bot is shown the first part and told how long the whole answer is, which part it holds and
  the exact call that reads the next one, `read_result_part`, which every Bot that holds an app's
  reads is given, a connected one included. Within one run of the Bot the parts come from the
  answer the app already gave, so the app is not asked again; a later run asks the app again,
  through the same permissions, approvals and audit trail as any call. A change's answer is
  still cut at 20,000 characters, since reading the rest would make the change again. One answer
  is kept up to 2,000,000 characters. In the conversation, each part's step shows the app's own
  words and never the note to the Bot, and a step that read on says which answer and which part,
  "Get transcript on Fireflies, part 2 of 3", counted with the app's steps.
- **An app that needs an admin says why, and who to ask.** On a Bot nobody owns, such as the
  assistant an organization shares with everyone in it, the card in a conversation and the Bot's
  Apps page now say "This is a shared Bot. Apps given to it reach everyone who uses it, so an admin
  gives them.", name the admins, and point to your own Bot where that's the way on. The other
  reasons a step is an admin's (somebody else's Bot, an app kept to admins, apps locked down, an
  admin's rule on giving apps to your own Bots) each get their own sentence, and a refusal that
  says the step is an admin's names them too. Admins are named on Apps, Browse apps and Add custom
  MCP wherever they send you to one. With apps open, a request still waiting no longer hides adding
  the app yourself: Connect stays beside Requested. Request access now opens a short note and how
  urgent it is for the admin, who reads both on the request in Admin, Apps, Requests. A request
  nothing is left to answer, because the app was added or given meanwhile, closes by itself. The
  Bots list and a Bot's page say which Bot is yours and which is shared with everyone in the
  organization. API: an app and a refusal carry `restrictedBy`, a request takes `note` and
  `urgent`, and a request's status may be `superseded`.
- **Admins are told when someone asks for an app.** A request waited in Admin, Apps, Requests and
  nothing told an admin it was there. Every admin of the organization is now told when someone asks,
  asks for more, or when a request moves to another step, on every way OpenBot can reach them: the
  phone app and the browser's notifications, email through the deployment's mail server, and Slack,
  Teams and text messages where they use them. Each notice says who asked for which app, the note
  and whether it is urgent, and opens the request in Admin, Apps. Settings → Notifications has
  Requests for apps for admins, one switch per way, all on until they choose. While OpenBot is open,
  Admin's Apps shows how many requests wait. API: notification settings' `routing.appAccessRequest`
  and `appAccessRequestChannels`.
- **The page the sidebar's Apps opens is called Apps.** It was headed Connections, and back
  buttons, the command menu, notices, empty states and the server's own messages sent people to
  Connections. Everything that names it now says Apps. The address stays `/connections`.
- **Disconnect works on an app OpenBot signs you in to.** On a server added by its address that
  signs each person in, or a catalogue app, "Disconnect your account" said "You can't disconnect
  here yet". It now ends the sign-in: the app is asked to end it where it offers that, and OpenBot's
  copy goes whatever the app answers; the page says if the app couldn't be asked. **Whoever added an
  app can remove it** while the organization's apps are open; an admin still can, and while apps are
  locked down only an admin can.
- **Add an MCP server by its host alone.** A server that answers its host with a sign-in for its
  MCP address (`https://mcp.reo.dev`, whose MCP address is `https://mcp.reo.dev/mcp`) was refused
  as signing in for another address. It is now added at the address it names, on the same host,
  with the same checks.
- **Clearer words when an AI key or address is wrong.** A key a provider refuses with a 4xx now says
  the key wasn't accepted, not that OpenBot couldn't reach the provider, so trying again is not
  offered as the fix. A Claude Console key that isn't tied to a workspace says to make one inside a
  workspace, and a billing refusal says it is the account's billing. A typed address for an
  OpenAI-compatible server with a wrong path says the address is wrong, not the key or the model.
  When Privatemode, TrustedRouter, OpenAI or Anthropic doesn't answer while you connect it, OpenBot
  names the provider and says to try again, and only an address you typed is told to check it.
- **The / menu and a Bot's page no longer poll every grant.** The / menus read only the skills each
  Bot offers, one request a Bot, and nothing reads a Bot's grants on a timer: they are read when a
  screen needs them, after a change, and when you come back to the window after a minute. On OpenBot
  Cloud one idle page polling 29 Bots' grants sent 750 to 850 requests a minute. The server also
  reads one page of a Bot's grants at a time, without every action's input schema.

**Your account and signing in.**

- **Deleting your account deletes it straight away.** There is no 14-day wait and nothing to cancel.
  Confirming deletes the account, its files and what the product had only hidden, ends every other
  sign-in, and leaves no column of any table holding your id or address; the name left on rows
  other people keep is drawn at random for each deletion. A deletion that stops part way finishes
  when it is asked again. An app from 1.2.1 to 1.2.3 can still delete an account with Delete now. Its
  Delete in 14 days is refused with "Update OpenBot to delete your account. Deleting is now
  immediate." and deletes nothing.
- **Sign in with Apple.** Where the server offers it, the sign-in screen has Continue with Apple,
  and Admin's sign-in list names it. A self-hosted or Desktop OpenBot offers it once
  `APPLE_OAUTH_CLIENT_ID`, `APPLE_OAUTH_TEAM_ID`, `APPLE_OAUTH_KEY_ID` and `APPLE_OAUTH_PRIVATE_KEY`
  are set ([docs/configuration.md](docs/configuration.md)). Deleting an account signed in with Apple
  takes OpenBot's access back from Apple first.
- **Sign in brings you back to the page you opened.** Opening a page of the app signed out, such as
  Settings → API keys from OpenBot Desktop's Open in browser, landed on Home after signing in. It now
  lands on that page. Only a page of the app itself is taken.

**Admins.**

- **Admin, Computers: choose the programs Bots may use on Windows computers.** Where Windows
  computers are on (they are experimental and off unless `OPENBOT_WINDOWS_COMPUTERS=on`), an admin
  can switch on a list of programs that replaces each computer's own, and every linked computer
  follows it at once. A computer too old for the list is disconnected while it is on, until it is
  updated. API: `settings/windows-allowlist`.
- **Apps can keep up with approvals, tasks, Bots, routines and computers without asking on a
  timer.** The conversation events socket, which said only what happened in a person's
  conversations, now also tells an app that asks for it when something else they see changed:
  their approvals and questions, what needs them, the Bots, what a Bot is doing for them, the
  routines, or who has control of a Bot's computer and whether it is awake. An app reads that again
  when it hears so, rather than every few seconds. API: a socket opened on `conversationEvents` with
  the capability `data-changed` is sent `dataChanged`, which names what changed in `changed`
  (`approvals`, `needsYou`, `bots`, `activity`, `routines`, `computers`, an `x-extensible-enum`: an
  app ignores a kind it doesn't know), the organization, and the Bot when it is about one, at most
  once a second. It is a hint to read again, never the data, and a `resync` covers a missed one. A
  socket opened without the capability is sent nothing new.

**Security.**

- **Secrets are taken out of everything the audit trail keeps.** Before a row is written, every
  value has its secrets taken out, not only fields named like one: vendor key shapes (`sk-ant-`,
  `sk-proj-`, `ghp_`, `xoxb-`, `AKIA` and others), Bearer and Basic values, key-named headers,
  `NAME=value` assignments and query parameters, the password in an address, private key blocks,
  JWTs, and long random-looking tokens, including what a command writes out. A vendor key keeps its
  prefix and a named one its name, so the trail still says what was there. Action Recording, the
  OpenTelemetry export, error reports and the approval cards sent to Slack and Teams use the same
  rules. For rows written before, see Before upgrading.

**OpenBot Desktop.**

- **The restart screens look like the rest of setup.** Starting OpenBot, an update
  this computer has no room for, OpenBot stopped, and OpenBot needing a newer version of the app
  were one column, so the window changed shape when an update stopped. Now each has the sidebar:
  what OpenBot is doing (Updating OpenBot or Starting OpenBot) over its steps, and the page beside
  it. A running update starts at the top of the page, not partway down, and a screen that stopped
  leads with what to do. The Starting screen says everything OpenBot needs runs on your computer,
  and the Shutting down screen that it is stopping everything it runs there.
- **Desktop waits when the server says too many requests.** A 429 on refreshing the sign-in no
  longer signs you out, a 429 on folder access no longer ends folders you approved, and connecting
  to a busy OpenBot says it is busy, never that there is no OpenBot there. Each waits the time the
  server gives before asking again.
- **Desktop confirms only directory apps when its window comes back.** It confirmed every sign-in
  when its window came back to the front, and the server refused that for apps OpenBot signs you in
  to itself, after every one of those sign-ins. It now confirms only apps from the directory, and
  still reads every list again.
- **Move to OpenBot Cloud carries every message.** A move failed its last check, "Checking
  everything arrived", because a tool result with no call id, or a message holding only a picture,
  was dropped on the way. Both now arrive, and a move that failed this way passes when tried again.
- **Usage data counts a connection from the first screen, and the engine setup measured.**
  While you share usage data, signing in to OpenBot Cloud or connecting to your company's OpenBot
  from the first screen says it started, then completed, failed or was cancelled, with how long it
  took, and never the address. Quitting after such a connection no longer counts as setup
  abandoned. Setup on this computer says once what it measured of the engine it
  runs on (CPUs, memory and free disk against what setup needs), not only when the engine is too
  small ([desktop/TELEMETRY.md](desktop/TELEMETRY.md)).

**Moving between organizations.**

- **A move brings every Bot once, however often you press it.** On OpenBot Cloud 1.2.3 a person
  whose Bots had already reached their company's organization from OpenBot Desktop moved them there
  again from their own organization, and found every Bot twice, with its conversations twice. Each
  thing a move brings now remembers where it came from on every move after it, so one that is
  already there is not made again. One move at a time: pressing Move again while a move runs joins
  that move. The bar that offers the move can't be pressed again while it runs, shows a move already
  running as moving, with a spinner, and goes once the Bots are here, staying gone after a reload.
- **A move brings a conversation's tasks.** Task cards in a moved conversation found no task and
  read "Couldn't finish: it never started". Tasks, their runs and how each ended now come with the
  conversation, and the cards open them.
- **Allowing an action works again in a moved conversation.** A Bot in a conversation that came over
  in a move ran under the import's thread id, so an action the person allowed found no conversation
  and read "Not done: … OpenBot couldn't carry on the conversation." It now runs under the
  conversation's own thread.

**Running OpenBot.**

- **Less load on the database.** Only the server holding the scheduled-work lock runs the memory
  sweep and the check-in ping pass, only in organizations with work due, and both back off to every
  five minutes while there is nothing to do. On OpenBot Cloud every server visited every
  organization every minute, most of the shared database's commits. The work queue no longer
  treats rows it gave up on as work, looks for all kinds of work in one statement, and is told when
  work is due instead of polling for it. The organization's enterprise settings are read from the
  server's in-memory copy on each request while it is current.
- **The `openbot-agent` chart places its pods.** Top-level `nodeSelector`, `tolerations` and
  `affinity` go on every pod it runs, apart from the node collector, which runs on every node. Left
  empty, it renders as before.
- **The management agent asks for a little ephemeral storage by default,** so a node short of disk
  evicts it after the pods that declare none.
- **OpenBot's AWS calls carry CopilotKit's AWS Partner marker** in their User-Agent, as the load
  balancers it creates already carried its tag.
- **On OpenBot Cloud, deleting an organization deletes the Composio project made for it,** with its
  connected accounts, and asks again until it is gone.

**Look.**

- **Icons from Hugeicons.** Every icon in the web app, the extension and OpenBot Desktop comes from
  Hugeicons' free set, in place of Tabler.
- **Text in Figtree, in every app.** The web app, OpenBot Desktop and the browser extension set
  their text in Figtree instead of Inter, at the same sizes. Figtree has Latin letters only:
  Cyrillic, Greek and other scripts are drawn in the computer's own face.
- **Charts in OpenBot's own colors.** The five chart colors were grays of slate, so every chart read
  as gray and some series could hardly be seen. They are now the brand blue, amber, teal, rose and
  violet, set for light and dark, each at least 3:1 against the card and kept apart for every kind
  of color vision.
- **Home's background reaches the top of the page,** at every zoom. The soft glow and rings of dots
  behind the message box stopped about 80px down, with a hard edge under a plain band.
- **Menus and dropdowns fit the window.** With little room above and below the Theme setting, as in
  a small or zoomed-in window, the menu cut off Dark; it now moves up or down to show all three, and
  scrolls when the window is too short. A dropdown such as a Bot's Notifications showed a scroll
  arrow that didn't scroll near the window's edge; its arrow, the wheel, a trackpad and the keyboard
  now reach every option.
- **Clearer words in a few places.** Deleting a conversation says that it and its messages go, the
  Bot stays, and it can't be undone. Star on GitHub is a button beside Settings → General's title,
  not the list's last row. The clock beside a conversation's message box that opened New routine is
  gone; a Bot's Routines page and the Routines page still open it.
- **Rounder corners, the same in every skin.** Corners are a touch rounder: 10px on cards, 8px on
  buttons and fields, 14px on menus and dialogs, as OpenBot Desktop's setup window already had.
  OpenDuet, OpenFuse and OpenDots take the same corners instead of their own.
- **One set of colors, skins included.** OpenDuet, OpenFuse and OpenDots keep their own layout and
  wear OpenBot's colors, in light and in dark, so a customer's theme now reaches them too.

## 1.2.3

**Before upgrading.**

- **Migrations run at start: four, and all are expands.** The database moves from
  `0193_ai_connections_privatemode`, where 1.2.2 left it, to `0197_windows_computers`. A 1.2.2
  server works against the new schema, so the upgrade rolls its servers one by one, with no
  downtime. None rewrites a table or fills in rows.
  - `0194_plugin_grants_read_indexes` adds two indexes on the app grants every Bot's run reads: one
    Bot's grants in order, and one organization's grants of one kind. They are built concurrently,
    outside a transaction, so writes carry on while they build. It waits at most 5 seconds for its
    locks and gives up rather than hold reads behind a long transaction, and gives each build at
    most 30 minutes.
  - `0195_custom_server_token_header` adds a nullable column to the MCP servers table, the header a
    server added by its address is sent its key in (below, under Apps). Empty keeps
    `Authorization: Bearer`, and a 1.2.2 server never reads it. It waits at most 5 seconds for the
    table's lock.
  - `0196_bot_computer` adds a nullable column to the Bots table, the computer a Bot works on (below,
    under A Bot's computer). Empty keeps every Bot on its browser computer, and a 1.2.2 server never
    reads it. It waits at most 5 seconds for the table's lock.
  - `0197_windows_computers` adds four new, empty tables for Windows computers: their one-time
    codes, the computers connected with one, the servers running now, and what one server passes to
    another. No 1.2.2 server reads or writes them. Their links to the users table hold its lock for
    a moment, and it waits at most 5 seconds for it.
- **A member can no longer open a Bot that runs on their own server to everybody.** Making such a
  Bot public, publishing it to everyone as a Team Bot, or moving a Bot everybody can use onto such a
  server is now an admin's choice (below, under Security).
  A Bot already open to everybody keeps its audience until its address changes.
- **An app call is given up on only when it goes silent.** A call to an app ended after a flat 60
  seconds, however busy the app was. It now runs as long as it shows a sign of life (progress the
  app reports, or data arriving on the call), and is given up on after 300 seconds of silence.
  `BOT_APP_CALL_SILENCE_SECONDS` changes that window: a whole number from 1 to 86400, or the server
  stops at start.
- **Each app has its own places in a run.** A run's app calls, its subagents' included, shared five
  places in one queue. Each app now has six of its own (`config.appCalls.atOnce` on Kubernetes,
  `BOT_APP_CALLS_AT_ONCE` elsewhere; at least 1), so calls to one app never wait behind another's.
- **Built-in Bots on Claude ask for progress updates.** On Claude Opus 5.5, Sonnet 5.5 and the Fable
  and Mythos 5 models, a Bot someone is watching now asks for its progress updates, which sends an
  Anthropic beta header. A proxy that refuses it is asked again without it, for that model, from
  then on. Each such run logs one `progress-updates` line with how many it showed.
- **No downtime, and nothing new is required.** The upgrade rolls (`openbot.ai/requires-downtime`
  stays `"false"`), every new setting is optional, and the `openbot-bundle` and `openbot-agent`
  charts have no changes of their own.

**Long tasks.**

- **Bots say a line now and then on a long job.** A Bot ran 150 tool calls with nothing in front of
  the person but "Thinking". Every Bot, built in or connected over AG-UI, is now told: a quick job
  gets only its answer, and a job of many steps gets one short line before its first step and a
  line at each milestone, or when ten or so steps go by without a word, never one per step. A
  routine or a check-in still writes nothing until its answer. The steps stay folded.
- **And they are reminded when they go quiet.** After five tool steps in a row with nothing said,
  the next model call is sent a short reminder to say what the Bot is doing, once per silent
  stretch. Only the model sees it: never the conversation, the run's events or its snapshot. This
  holds for the built-in Bots and the LangGraph (TypeScript and Python), CrewAI, Agno, Google ADK,
  LlamaIndex, Pydantic AI, Microsoft Agent Framework, Strands, AG2, Langroid and Mastra engines. On a
  30-step job, Claude Sonnet 5.5 went from none or one line to five. The Langroid Bot also stopped
  dropping the words a model writes alongside a tool call, so they reach the person.
- **Claude's progress updates show.** On Claude Opus 5.5, Sonnet 5.5 and the Fable and Mythos 5
  models, the line a Bot writes between tool calls can come back as a thinking block, empty unless
  asked for, so the person saw nothing. The built-in Bots, the LangGraph (TypeScript and Python)
  engines and the Claude Agent SDK engine now ask for them and show each as the Bot's own words,
  before the step it introduces. Every other model is asked as before.
- **A Bot stops rereading in a loop.** A Bot whose earlier results had been cleared could read them
  back for ever, each reread clearing the one before it: one ran 197 steps with no answer. A reread
  of a result already read back this turn, or the tenth reread in a row, is now answered with what
  to do instead: answer from what it can see, or call the original tool again. It holds for every
  Bot and every tool.
- **A long run keeps showing its work.** A long answer on a phone browser could stop updating a
  minute in, on a step still "In progress", while the server ran it to its answer. A run the server
  says is going, with nothing of it heard here since, is now joined again: what the page missed is
  replayed and the rest streams in. While a turn works, each step under way shows beneath its
  "Working" row, with each subtask's request, its current step and how many it has taken.
- **Working ends when the Bot answers, in every tab.** Only the browser that sent a message ever
  said its run was over, so another tab, a phone, or a page reloaded meanwhile kept saying Working.
  The server now says each run's start and end on the person's conversation, for every Bot.
- **Research moves to another provider when one is at its limit or down.** A General Assistant met
  one search provider's daily limit and said it could not search while it held two more. A research
  call that fails on a rate limit, a usage limit or an outage now answers with the other research
  providers the Bot holds, tried at most once each, unless the person asked for that provider by
  name. A refusal is never routed around. A usage limit is now its own kind of failure for every
  app, where it read as an unknown error.
- **An app that says 429 is waited for, not hammered.** A call turned away with a 429, a timeout or
  an overload is tried again after the wait the app asked for, otherwise after a growing, jittered
  wait, a few tries in all. That app gets half its places for the rest of the answer, given back as
  its calls succeed. A write is sent again only after a 429.
- **A goal's run sees its own history.** Every goal of one Bot in one conversation was sent the
  whole conversation, every other goal's runs included, so each run cost more and one goal's
  findings leaked into another's prompt. A goal's run now leaves out the other goals' turns.
- **A long turn over a big conversation no longer slows the server for everybody.** Each streamed
  piece of a Bot's step copied the whole conversation several times on the thread that answers
  every request, so one server carrying long turns sat at a full core and answered in seconds where
  it took a fifth of one. Only the end of the conversation is copied now, with the same result.

**Conversations.**

- **A Bot's computer work folds into one line.** Its commands and workspace file steps each drew a
  line of their own. They now fold into the line that holds its other steps ("Browsed dev.to, ran 3
  commands and used Gmail"), which names the command while it runs. Opened, each command opens to
  its terminal block. The Computer panel is unchanged.
- **A run of rereads is one line.** When a Bot reads back several earlier results in a row, its
  work shows "Reread 12 earlier results" where it listed "Reread an earlier result" once for each,
  and the folded line counts them the same way. Conversations from before the upgrade read the same
  way when opened again.
- A running step sits close to the Bot's words above it, where it sat about 80 pixels below them,
  and a single step on a line of its own has its icon.
- **Opening a long conversation no longer scrolls through its history.** History arriving after a
  conversation opened was read as a message just sent, and the glide meant for a sent message
  animated the jump to the bottom. Now only a message sent while the conversation is open glides,
  with or without files.
- Long tool results and approval text offer "Show all" again. The button never appeared, so they
  stayed clipped.
- A tool name with an initialism reads as words: `listAPIs` reads "List APIs" and `getHTMLContent`
  "Get HTML content".
- Confirming a character with an input method editor no longer submits a free-text answer to a Bot
  question.
- A relative time that rounds up to the end of its unit reads in the next unit: "1 minute ago", not
  "60 seconds ago", and "yesterday", not "24 hours ago".

**Bots.**

- **Antigravity Bots use only OpenBot's tools.** They were also offered the engine's own shell,
  files, web reading and image tools, running on the machine that runs the engine, and on a long
  job reached for those instead. They are now offered only the tools OpenBot gives them.
- **The LlamaIndex Bot finishes a long job.** Its earlier steps reached the model as text, so after
  two or three steps Claude stopped calling tools and never answered. They now go as real tool calls
  and results.
- **No Bot says "[System: Empty message content sanitised to satisfy protocol]".** A step with
  only a tool call reached Claude through LiteLLM as that line, which Claude then said to the
  person. The Agno, Langroid, Google ADK, CrewAI, Strands and LlamaIndex Bots now send such a step
  as just its tool call, by one shared rule, and take the line out of threads saved before. The Agno
  Bot also no longer shows each of its lines twice when a run pauses on a tool call.
- The CrewAI, Agno, LlamaIndex, Google ADK, Strands and Langroid Bots run on Google. Choosing Google
  failed every message with "LLM Provider NOT provided".
- The Agno Bot runs on Google's Gemini endpoint and other strict OpenAI-compatible endpoints, which
  refused every request that offered it a tool.
- A Mastra Bot on a Gemini model through an OpenAI-compatible endpoint no longer fails when the
  model makes a tool call.

**Apps.**

- **Ask a Bot to add an MCP server by its address.** Asked "Add a custom MCP server at <address>",
  a Bot answered that it couldn't, and to add it on Connections. Every Bot, built in or connected
  over AG-UI, now holds a settings tool that adds it, after the person approves a card naming the
  server, its address and who it reaches, and gives it to that Bot. The same rule decides who may as
  on Add custom MCP: anybody while the organization's apps are open, an admin where they are locked
  down, and a key is typed only on the form, never in a conversation. The card it leaves shows the
  app's live state on the Bot, with Connect for a server that signs each person in, also after a
  reload. Someone who may not add one is told so before any card, with the admins by name, and a
  run nobody asked for adds nothing. A refused card offers Add custom MCP only to somebody who can
  finish there: an admin, or the one person of a personal OpenBot. A Bot also names the page where
  a person adds one as the sidebar does: Apps, then Add custom MCP.
- **Add a custom MCP server that reads its key from its own header.** Some servers read their key
  from a header such as `x-api-key` rather than `Authorization: Bearer`, and could not be connected.
  Once a key is typed, Add custom MCP asks for an optional Key header. Left empty, the key goes as
  `Authorization: Bearer`, as before. A header HTTP or MCP owns is refused, before the key is saved
  or sent. API: `AddAppByAddress` and `ReplaceAppRequest` take an optional `tokenHeader`.

**Security.**

- **Opening a Bot on a member's own server to everybody is an admin's call.** Everyone who talked to
  such a Bot sent that server their conversation and a token that lets it call tools as them. A
  member is now refused, and the refusal is in the audit trail: Activity and Audit read "Share a Bot
  with everyone" and show it as blocked. Members keep full control of their own private remote Bots,
  and can share them with named people or teams.
- **Passphrases stay out of recordings, exports and the audit trail.** A passphrase in a command a
  Bot ran (`gpg --passphrase`, `BORG_PASSPHRASE=`, `openssl -passin pass:`, `ssh-keygen -N`) was kept
  in clear in Action Recording and the copy sent to an OpenTelemetry collector, and a payload field
  named for one was written in clear to the audit trail. All are redacted now. An MCP server address
  carrying `?passphrase=` is refused, and a tool argument named for one is treated as a password is.
- **A Bot's shell can't read its computer's token.** A command could read the computer's token from
  its process environment and call the computer directly, past approvals and the audit trail. The
  computer now drops the token from its environment and closes its process to the programs it runs;
  on Linux, a computer that cannot do both refuses to start.

**A Bot's computer.**

- **A computer starting, or out of reach, says so.** A computer not yet started showed one muted line
  on a grey frame for up to a minute. It now shows "Starting <Bot>'s computer" with a moving progress
  bar, then the live screen. One that can't be reached says so, with Try again, and Open Computers
  for an admin.
- A computer no longer refuses every action after a Cloudflare challenge page with a long return
  address, until it restarted.
- **Windows computer (experimental, off by default).** A person can connect their own Windows
  computer, and every Bot of theirs switched to it on the Bot's Computer page works there instead of
  on its browser computer: it lists windows, opens programs and acts in them, each action through
  the same approvals and audit trail as any other tool. The Windows computer page shows its live
  screen, whole and only to its owner, with Take over and Hand back, and records demonstrations for
  Learning. A take-over left unused goes back to the Bots after ten minutes. The computer connects
  out to OpenBot with a one-time code, so nothing on it listens. Off unless a deployment sets
  `OPENBOT_WINDOWS_COMPUTERS=on`. API: the Windows computer operations, and `Bot.computer`
  (`browser` or `windows`).

**OpenBot Desktop.**

- **Docker Desktop not sharing the OpenBot folder is named.** On a Mac, Start failed with "Something
  went wrong" when Docker Desktop's File sharing left the OpenBot folder out. It now says so at once,
  and where in Docker Desktop's Settings to add it.
- On Windows, a folder you grant a Bot works: every operation on one failed with "is not a valid
  Windows path".
- On Windows, setup that fails because a Windows Subsystem for Linux service is turned off says so,
  and to ask a Windows admin to turn it on.
- **A plan sign-in that ends says what ended it.** A ChatGPT or Claude plan sign-in that ended
  without finishing said the same sentence however it ended. One that took too long, one whose port
  another app took, and one this computer could not listen for each say so now, and the log says
  which.
- When connecting an AI fails in setup, its details show behind Technical details, where the
  sentence promised details that were not there.
- **When Start fails in setup, what went wrong comes first.** On a small screen the card saying
  what went wrong, with Retry, sat below the fold under the finished steps, and the window read as a
  dead end. It now sits at the top, with Retry under its sentence, and the steps that led there
  follow beneath it.

**Recorder.**

- The Recorder keeps capturing requests when one recorded tab can't take its page hook, such as a
  tab closed since or a `chrome://` page. That one tab stopped capture for every tab for the rest of
  the recording.
- A step keeps its save request when the typed text has an apostrophe, as a form posts `Let's` as
  `Let%27s`.
- A page's relative requests are recorded at the address the browser sends them to, also on a site
  that sets `<base href>`, such as many Angular apps.

**Running OpenBot.**

- **An Okta or OpenID Connect sign-in can ask for fewer scopes.** `OKTA_OAUTH_SCOPES` (on
  Kubernetes `config.auth.okta.scopes`), separated by spaces or commas and always including
  `openid`. Unset, sign-in asks for `openid profile email`; set `openid` for a provider that grants
  nothing else and refused every sign-in with `invalid_scope`. A value without `openid`, or set
  without the Okta client, stops the server at start.
- **Sign-in for the native phone app, off by default.** `OPENBOT_SHELL_SIGN_IN` (`config.shellSignIn`)
  lets the iOS and Android app sign a person in through the phone's system sign-in sheet, with a
  single-use ticket. Only for a deployment that serves the app; `OPENBOT_SHELL_IOS_APP_IDS` and
  `OPENBOT_SHELL_ANDROID_APPS` (`config.shellIosAppIds`, `config.shellAndroidApps`) name the apps
  that may claim the hand-off.
- The management agent runs a command once when its id appears twice in one reply, and no longer
  uses up a command's id on one it ignored for any reason but expiry.
- The management agent no longer loses a handled command or a promotion phase when a signed command
  arrives while it writes its upgrade journal, which could leave an install waiting for a person to
  clear the journal by hand.
- The management agent refuses an HTTP management URL at start-up, which sent its heartbeats with no
  client certificate, and stops reading a management answer past the size a real one can have.

## 1.2.2

**Before upgrading.**

- **Migrations run at start: five, and none removes a table or a column.** The database moves from
  `0188_audit_events_redacted_index`, where 1.2.1 left it, to `0193_ai_connections_privatemode`.
  Four are expands and `0190` is a backfill that changes no schema: a 1.2.1 server works against the
  new schema, so the upgrade rolls its servers one by one, with no downtime.
  - `0189_web_push` adds two tables, the deployment's web push key pair and the browsers each person
    turned notifications on in, and a column on the delivery outbox naming the browser a delivery
    goes to. A 1.2.1 server never reads them and never sends a browser push. It waits at most 5
    seconds for its locks, and gives up rather than hold reads behind a long transaction.
  - `0190_sign_in_one_request_per_call_backfill` finds any Bot step with more than one sign-in
    request and keeps one as that step's: the one a turn carries on from, else the newest. The
    others stay as they were, an open form included, but no longer name the step.
  - `0191_sign_in_one_request_per_call` holds a Bot's step to one sign-in request with a unique
    index. It is built concurrently, outside a transaction, so writes carry on while it builds.
    While the upgrade rolls, a second sign-in request for the same step made through a 1.2.1 server
    fails instead of opening a second form; the form already open for it still works.
  - `0192_computer_holds_mining_command` lets a hold on a Bot's computer name one more source. The
    allowed sources grow by one and none is taken away, so every row a 1.2.1 server wrote still
    passes. Re-adding the check locks the table while its few rows are read; it waits at most 5
    seconds for the lock, and gives up rather than hold computer starts behind a long transaction.
  - `0193_ai_connections_privatemode` lets an organization's and a person's AI connections, the
    additional ones included, be Privatemode (below). Every provider allowed before still passes,
    also from a 1.2.1 server. Its checks are re-added the same way, waiting at most 5 seconds for
    their locks.
- **Every member gets their own General Assistant, and an organization's shared one changes once.**
  On by default, also for a release upgraded with `--reuse-values`. The first time somebody in an
  organization opens their Bots after the upgrade, its shared General Assistant is settled, once.
  Where one person is the whole organization, it becomes theirs, with its conversations, routines,
  apps and memory. Where more people share it, or an admin published it, it stays the
  organization's with everything on it, renamed Shared Assistant while it still has its original
  name, and an admin can rename or publish it as any other Bot. Nothing is deleted, and new
  organizations no longer get a shared one. To keep one General Assistant per organization that
  everybody shares and only an admin gives apps, as before, set `config.ownGeneralAssistant: false`
  on Kubernetes, or `OPENBOT_OWN_GENERAL_ASSISTANT=false` elsewhere, before upgrading. Turning it
  off later takes nobody's own away. A value other than `true` or `false` stops the server at start.
- **Each server holds fewer database connections, and gives idle ones back.** Everything a server
  listens for now shares one database connection, where each listener had its own (five or six a
  server), and a pooled connection left unused for 60 seconds is closed; it used to be kept until
  the server stopped. The pools are the same size as before, 10 for requests and 4 for background
  work, and start-up work always leaves one request connection free. So a server holds at most
  `max + systemMax + 2` connections on its database. To fit a database you share with others, set
  them: on Kubernetes `database.pool.max`, `database.pool.systemMax` and
  `database.pool.idleTimeoutSeconds` (`0` keeps an idle connection), elsewhere
  `OPENBOT_DATABASE_POOL_MAX`, `OPENBOT_DATABASE_SYSTEM_POOL_MAX` and
  `OPENBOT_DATABASE_IDLE_SECONDS`. Empty keeps the defaults. A value that isn't a whole number, or a
  pool under 1, stops the server at start and says which. The chart's autoscaling defaults are
  unchanged.
- **Browser notifications need nothing set, and reach out to the browsers' push services.** The
  server makes its web push key pair the first time a browser asks for it, and keeps it in the
  database sealed with the key encryption key. To sign with one pair across several databases, set
  both `secrets.webPushVapidPublicKey` and `secrets.webPushVapidPrivateKey` (keys
  `web-push-vapid-public-key` and `web-push-vapid-private-key` in a Secret of your own), or
  `WEB_PUSH_VAPID_PUBLIC_KEY` and `WEB_PUSH_VAPID_PRIVATE_KEY`, as
  `npx web-push generate-vapid-keys` prints them. One without the other, or a pair that doesn't
  match, stops the server at start. Don't change the pair once browsers have subscribed: each stays
  unreachable until its person opens OpenBot again. `config.webPushSubject` (`WEB_PUSH_SUBJECT`),
  an `https:` URL or a `mailto:` address, is who a push service may contact about your pushes;
  anything else stops the server at start. Pushes go only to the browsers' push services, over
  HTTPS: Google's (`fcm.googleapis.com`), Mozilla's (`*.push.services.mozilla.com`), Apple's
  (`*.push.apple.com`) and Microsoft's (`*.notify.windows.com`). A firewall that limits the
  server's outbound traffic must allow them.
- **An AI connection saved for Unbiased AI stops running.** Unbiased AI stopped serving models,
  and OpenBot no longer offers it. Where it is the organization's default AI, or a person's own,
  Bots on it stop before they start and say to connect another AI; connect another before
  upgrading. Nothing is deleted, and the connection stays listed so it can be removed (below, under
  AI providers).
- **No downtime, and nothing new is required.** The upgrade rolls (`openbot.ai/requires-downtime`
  stays `"false"`), no setting or secret becomes required, and the `openbot-bundle` and
  `openbot-agent` charts have no changes of their own.

**Long tasks.**

- **A Bot's work carries on with the page closed.** Send a message, close the tab or lock the
  phone, and the server now runs the Bot's computer steps itself and carries the turn to the Bot's
  answer, for a built-in Bot and a Bot connected over AG-UI alike. It used to stop at the first
  computer step, waiting for a page to run it. If a server stops partway, another picks the turn
  up. An open page joins the server's run and shows it to its end, instead of saying "The Bot
  stopped before it finished" under a turn the server finished. The conversation reads as working
  the whole time, between runs too, also when it is opened partway, and holds what is typed; every
  open tab is told when the turn is over, so none stays on Stop until a reload. Stop ends the turn
  at any moment, between two of its runs too, and a Stop the server refuses says so. API: a
  conversation's work names the carried turn as `turn` for an app that sends
  `OpenBot-Capabilities: conversation-work-turn`, or opens the events socket with that capability;
  every other app sees the conversation busy, as before.

- **One notice when a carried turn ends.** If nobody has read the conversation, the person is told
  once when the turn ends, with its answer, what went wrong, or the card it waits on, however many
  runs or servers carried it.

- **Take over, type a secret or sign in, and the Bot carries on without the page.** When a Bot needs
  the person at its browser, or a page stops the Bot for a person, the person is now told wherever
  they are (phone, browser, Slack, Teams, text message), as for an approval. Once they hand back,
  type the secret, sign in or say no, the server carries the turn on to the Bot's answer. The same
  step asked twice opens one request, never a second form, and the page no longer puts its own
  answer in the conversation beside the server's.

- **Each computer step runs once.** A step asked for at the same moment by the page, a second tab,
  an older page and the server ran once for each, so a command could run twice. Every step now
  names its conversation and tool call: the first ask runs it and every other is given the same
  answer; one still running is waited for, up to 90 seconds, and one whose server stopped mid-step
  is answered as outcome unknown and never run again. Such a step reads "Didn't run" in the
  conversation, never "Blocked". API: an app lists the newer answers it understands in the
  `OpenBot-Capabilities` header (the events socket takes a `capabilities` query), and only an app
  that sends `computer-step-taken` is told the step was `taken`, or `COMPUTER_STEP_RUNNING` or
  `COMPUTER_STEP_OUTCOME_UNKNOWN`; released apps are answered as they always were. A direct computer
  call can name its `threadId` and `toolCallId`.

- **A long task runs until it is done.** A turn no longer ends at 48 hand-backs, a deadline or a
  step count: it goes on until the Bot answers or somebody presses Stop. The same holds for
  routines, check-ins, tasks and their follow-ups, deliveries, group conversations, subagents,
  goals, and a Bot handing work to another. A routine whose last firing is still running skips the
  next one. A carried turn counts against the computer session limit as any other run does. The
  engines lost their ceilings too: the LangGraph (TypeScript) engine's 40-step budget, whose last
  step was sent with no tools and told to finish, and the LangGraph (Python) harness's 25-step
  limit, which ended a turn at its twelfth tool call with an error.

- **A long run stays inside its model's window.** On every step the server sends the Bot its
  conversation with old tool results cleared, and leaves out the oldest steps once they no longer
  fit; the conversation itself keeps everything. Every run holds a tool, `recall_earlier_results`,
  that reads a cleared result back. The latest results are kept whole only up to 40,000 tokens (the
  latest step's always), and when a model still refuses a request as too long, the server asks
  again with more cleared and keeps that level for the rest of the turn. On the Claude Agent SDK
  harness, a turn of hundreds of steps is cut the same way, keeping the newest 10 results whole and
  never the person's first and latest messages. The Google ADK harness summarises a long session's
  older events past 100,000 prompt tokens, keeping the newest 20 as they were.

- **A Bot handed work by another uses the person's computer and runs to its answer.** It had no
  computer, so asked to run commands it answered "OK." having run nothing, and it stopped at 48
  hand-backs. It now holds the person's computer, as the person's own run does (only a Bot they may
  drive, only what the deployment allows), and runs on until it answers. When it needs the person at
  the browser it says so in words, so the Bot that handed the work on can ask them in their own
  conversation.

**Conversations.**

- **A new conversation's first message is never lost to a closed page.** It is sent the moment it
  shows, instead of a moment later, and kept in the browser until the server has it. If the page
  closed, reloaded or crashed first and the server never got it, opening the conversation again puts
  the words and files back in its message box to send. They are never sent again by themselves.

- **"Thinking" shows from the moment you send.** A first message from Home or a new conversation,
  a starter task clicked on Home, and a first message to two or more Bots now show the message with
  "Thinking" under it at once, until the Bot's first words. They used to sit on an emptied box, or a
  greyed-out row, while OpenBot picked the Bot and made the conversation. A starter task that can't
  start comes back to Home with its reason under the box, and what was typed there stays.

- **A new conversation with nobody in To: can pick its model**, as Home does. The pick is saved
  with the conversation of the Bot OpenBot picks, before the first message runs; a Bot that picks
  its own model says so.

- **A file a Bot sent opens from the link in its reply.** A Bot that linked a file by its place on
  its computer showed "[blocked]" after the link's words, under a card that downloaded fine. Such a
  link now downloads the stored file, under its name. Any other link the chat can't open shows as
  its words; `javascript:`, `data:`, `file:` and `vbscript:` are still never links.

- **A Bot's "can't run" stays under the message it couldn't answer.** When a Bot on the LangGraph
  engine finds its engine isn't answering, or isn't run here, the sentence that says so stays under
  that message after the next message is answered, and after a reload. It used to go as soon as the
  next turn started, and the message sat in the conversation with nothing under it.
  `listRefusedTurns` gains the code `BOT_ENGINE_UNAVAILABLE`, and the run's RUN_ERROR carries the
  same code.

- **A group conversation keeps its side margins on a phone**, 16px a side as a conversation with one
  Bot has, instead of running to the screen's edges. In a wide window it lines up with one too.

- **On a phone, the Computer no longer covers a card that waits on you.** Its sheet still opens by
  itself while the Bot browses, but a take-over, sign-in or approval card that starts waiting now
  closes it once, and it doesn't open by itself while the card waits. Opened by the person, it
  stays. Beside a wide conversation nothing changes.

- **Hand back on a phone says its whole sentence**, with the reason the Bot handed over, right
  under the Bot's page. It was cut short ("You have control. Click and type on t…") below a blank
  band.

**The app.**

- **The app opens and changes page faster, and holds still.** The checks before every page are
  asked together and the page's code downloads while they run, and somebody signed in last time sees
  the app's frame at once instead of a blank page. Resting the pointer on a link loads its page. A
  page change keeps the old page up for a moment while the new one's data loads, instead of cutting
  to a skeleton, and fades the new one in (not when less motion is asked for). Home's heading and
  box no longer move as the page fills in, and Home scrolls to its last Explore card. A
  conversation shows its stored history at once while it reconnects, instead of after, and reads it
  once instead of up to four times. "Back in a moment" tries again at most once a second and stays
  up until the app is ready.

**Routines.**

- **Routines is one box.** Routines in the main menu opens on a box: say what a Bot should do and
  when ("Every weekday at 9, send me yesterday's new leads"), naming the Bot with @, or leaving
  OpenBot to pick it as Home does. OpenBot makes what the sentence says: a routine, a goal on a
  schedule when you give it an outcome, or a check-in when the Bot should only tell you. The line
  under the box names the Bot that took it, says when it starts, and offers Open and Undo, which
  takes back what was just made. If the sentence leaves out when, which event, or says it is
  something to do once, the line says so and Finish opens New routine with what it read. If it asks
  for what a routine can't do, such as more often than every 15 minutes, the line says why and keeps
  your sentence. Under the box your routines, goals and check-ins are grouped by Bot, one line each
  with the one thing worth knowing: running now, what went wrong, paused, or when it starts next.
  The New routine button on that page is gone (a Bot's own Routines page keeps it), and so is the
  check-ins switch: it is now Check-ins at the top of Settings → Notifications. Behind it,
  `POST /api/v2/organizations/{organizationId}/routines/read` (`readRoutineSentence`) reads a
  sentence as a routine's answers with the deployment's model, and writes nothing. Without a model
  key it answers 503 `MODEL_NOT_CONFIGURED`, "OpenBot needs a model key to read a sentence. Add one
  in the Vault, or use the form."

- **A Bot's page shows its routines under For you.** What is running now and what starts next, up
  to five, in the Routines page's words, with See all to the Bot's Routines. The Activity section
  that listed them is gone; Activity is a row in For you.

**Bots.**

- **Everybody has their own General Assistant.** The first time a member opens their Bots, OpenBot
  makes them a General Assistant of their own, first on their list, so a new conversation starts
  with it. It's theirs: while the organization's apps are open, an app they connect is on for it,
  and they give it apps themselves, with no admin. Knowledge and the install's other Bots stay the
  organization's. Somebody without Use Bots gets none. In the team edition, a Bot nobody owns, such
  as an organization's Shared Assistant, now says only an admin can give it an app, actions or
  skills, never its owner: its app card and its Apps and Skills pages name the admins, and offer a
  member no give button. API: `Bot` gains the read-only `ownerless`; a Bot without it reads as
  owned, as before.

- **A Bot you can't give apps to says who can.** On a Bot shared with you, with apps open, the app
  card told you to connect the app and that the Bot's owner would give it; connecting gave the Bot
  nothing, and then the card offered nothing to press. The card now says only the Bot's owner or an
  admin can give it the app and offers Request access, which asks an admin, with connecting your own
  account beside it where it isn't connected. The same goes for actions of an app the Bot holds but
  wasn't given. The Bot says the same in its words, and a how-to answer no longer walks somebody
  through giving apps to a Bot that isn't theirs. A Bot no longer ends with "then ask again" after
  a card that carries the conversation on by itself.

- **Changing a Bot's apps from a conversation no longer fails on a name or an empty argument.**
  `update_bot_apps` finds a Bot by its name as well as its id, and the settings tools take an
  argument the model left out as `null`, which read "Didn't work" or "couldn't be read". Its card is
  titled with the Bot the call names, never "Your Bot".

- **A connected Bot can take its role and tool guidance as context only.** An AG-UI endpoint whose
  `GET <endpoint>/capabilities` answers `{"custom":{"openbot.runGuidance":{"version":1}}}` is sent
  the Bot's role and tool guidance as the context entries `OpenBot standing role` and `OpenBot
  granted tools guidance`, once each on every request, continuations and a resumed interrupt
  included, and no system message for either. Every other endpoint is sent what it was before.
  OpenBot asks with the Bot's own headers and keeps the answer five minutes (thirty seconds when
  nothing answers). A built-in Bot on the engine is asked and sent the same way, and the bundled
  Mastra Bot now declares it, reading its role and tool guidance from each request and keeping
  them out of its memory. The published `@ag-ui/mastra` 2.1.0 and `ag-ui-langgraph` 0.1.0
  receivers take it, and give it full weight only to a caller they trust: one presenting a key, or
  one on a listener only it can reach. New Bot's address step says so for LangChain, Mastra and "An
  agent you already run", and links that framework's setup; `docs/agent-frameworks.md` gains "Give
  OpenBot a trusted path" and the setups for those two releases.

- **Bots on Gemini 3 no longer stop at their second tool step.** Google refused the second step of
  a task with "Function call is missing a thought_signature in functionCall parts". On the LangGraph
  (TypeScript) engine this happened through OpenBot Cloud's AI connection or a key saved as Google's
  OpenAI-compatible endpoint; on the LangGraph (Python) harness, at that endpoint, which is how
  OpenBot Desktop reaches Gemini. Both now keep the thought signature Gemini gave each tool call and
  send it back with the call, to a Gemini model only. A conversation that already lost one goes on:
  the call is sent with Google's documented placeholder for calls it didn't make.

- **The Google default model is `gemini-3.8-flash`.** It was `gemini-2.5-flash`, which Google no
  longer serves to new keys ("This model models/gemini-2.5-flash is no longer available to new
  users"), so a run nobody picked a model for failed on a new Gemini key. It applies where a Bot,
  `BOT_MODEL` or `BOT_PROVIDER=google` names no model.

- **Switching to another provider's model mid-conversation gets an answer.** On the LangGraph
  (Python) harness, a switch from Claude to an OpenAI model sent Anthropic's sealed reasoning to
  OpenAI, which refused the request; reasoning from earlier turns is no longer sent to the model. On
  the LangGraph (TypeScript) engine, Claude Opus 5 and 5.5 at Extra high or Max stopped with no
  answer; they now answer.

**Apps.**

- **Browse apps fills in faster, without rows moving.** Every page of the app directory read the
  whole directory to answer, whatever the page held, and with nothing typed Browse apps read every
  page before it drew a row. A page now takes a few milliseconds, and Browse apps shows the first 50
  as soon as they come and the next as you scroll, still saying how many apps there are in all. A
  page that fails keeps what is shown and offers to try again. The wider directory comes in the
  order the screens show it, apps you sign in to first, then apps that take a key, each by name,
  and every page says how many entries the whole list holds (`listAppDirectory`'s `total`).
  Released apps sort what they read and are answered as before.

- **An app's sign-in keeps the organization you picked.** For a person in several organizations,
  an app's token used with no `OpenBot-Organization` header worked in their own organization,
  whatever they picked as they signed the app in. It now works in the organization they were
  working in when they said yes to the app (on OpenBot Cloud, the one picked at sign-in), after a
  refresh too, while they are still a member of it; else in their own, as before.
  `listOrganizations` marks that one active, and the consent page asks once for each organization.
  OpenBot Desktop signed in again at the same address no longer names the organization its switcher
  had before the sign-out, so it opens where you picked, until you pick another in the switcher.

- **The admin inbox says what approving a request gives.** It told every grant and turn-on request
  "Approving gives {bot} only {app}'s read-only actions", which holds only while apps are locked
  down. While apps are open, the default, it now says "Approving gives {bot} every {app} action.
  Choose fewer on the Bot's page under {app}." Requests for named actions are unchanged.

**AI providers.**

- **An AI sign-in connects as soon as it succeeds.** A successful sign-in showed "Signed in to
  Anthropic." with Connect under it, and nothing was saved until Connect was pressed, so leaving the
  page lost it. ChatGPT and Claude plans and xAI, in a person's own list and the organization's, and
  OpenBot Desktop's plan sign-in, now connect at once. A refused connect says why, and Connect tries
  again. Sharing an admin's own sign-in with the organization still waits for its own button.

- **A TrustedRouter connection names TrustedRouter and says why it refused.** Every refusal read
  "Your model provider turned down the request." Not enough credit for a request now says the
  account doesn't have enough credit for this request and to add credit; a model nothing serves
  right now says "TrustedRouter can't run this model right now. Choose another model."; a model that
  can't hold a conversation says "TrustedRouter can't use this model for conversations. Choose
  another model." Saving a connection refuses those two models with
  `AI_CONNECTION_MODEL_UNAVAILABLE`, where they used to save and fail at the first message. A 402
  from any provider is now read as the account's credit.

- **Privatemode is an AI provider choice.** OpenBot Desktop's setup, Settings and Admin AI
  providers offer Privatemode, for models run in confidential computing. Enter a Privatemode API
  key and OpenBot fills in `https://proxyless-api.privatemode.ai/v1` and the `glm-latest` model,
  with a link to get a key. A model whose provider listing says it can't both chat and call tools is
  no longer offered, from any provider, though a model the person running OpenBot named stays the
  default. API: the AI connection writes take `provider: privatemode` with `login: endpoint`, and
  `AiConnectionProviderAnswer` can name it; `signIns` keeps the values it had, since Privatemode
  has no sign-in.

- **Unbiased AI is gone from OpenBot.** It stopped serving models, and nothing in OpenBot offers
  it: not OpenBot Desktop's setup, Settings or Admin AI providers, Connect another AI, or the
  conversation and Bot model pickers. OpenBot Desktop's Sign in with Unbiased AI is gone, and the
  server no longer runs its sign-in. A connection saved for it before is still listed, in the
  organization's list, a person's own and the model list, never ready and with no models, under
  the new problem `provider-retired`: "OpenBot no longer offers this AI provider. Remove it and
  connect another AI.", or for a member, "OpenBot no longer offers your organization's AI
  provider. An admin has to connect another one." Its page in AI providers says "No longer
  offered" and offers Connect another AI (the organization's default changes to it in place) and
  Disconnect, which also revokes its saved key, never Replace key, Sign in again or Make default.
  It never runs: a Bot picked onto it, or an organization whose default it is, stops before the run
  starts, nothing is sent to its address, and the notice under the conversation offers Remove it,
  to that page. No picker offers it, a pick on it is shown by its id with the warning mark, and a
  Bot's default model is saved only when its connection lists it. OpenBot Desktop no longer
  carries one in from its setup, and its setup window sets up another AI instead. The API no
  longer takes `unbiased` as a provider; a released app that still names it gets the answers it
  got before, in the same order, and then a refusal, and shows `provider-retired` by the server's
  sentence, as any problem it doesn't know.

**Notifications.**

- **Notifications in the browser, with OpenBot closed.** Settings, Notifications has a new switch,
  Notifications in this browser. Turned on, every notice (replies, questions, approvals, away
  notices, sign-in and take-over requests) also goes to that browser as a push notification, in
  that organization, as "Where updates go" routes push, and a click opens the conversation. A
  browser its push service says is gone is removed, and away notices are now worked out on every
  deployment, since a browser can always be told. On iPhone and iPad it works once OpenBot is added
  to the Home Screen, on iOS 16.4 or later, and the screen says so there. The app's manifest now
  opens OpenBot from a Home Screen as an app of its own (`display: standalone`). Signing out turns
  notifications off in that browser. Enable notifications in a conversation and Turn on on a Bot's
  page do the same as the switch: they used to allow only the notices a page shows while it is
  open. On an iPhone or iPad in Safari, both say to add OpenBot to the Home Screen first instead of
  offering a button that can't work. API: `getWebPushKey`, `saveWebPushSubscription` and
  `deleteWebPushSubscription`.

- **An approval's notice says "Review it in OpenBot."** On phones, browsers, Slack, Teams and text
  messages it said "Open the Bot's page in OpenBot to review it.", where a tap never went.

**A Bot's computer.**

- **The address bar names the address a tab failed to load**, where it sometimes showed
  `chrome-error://chromewebdata/`.

**OpenBot Desktop.**

- **A command the local sandbox stopped for memory says so.** On Docker with cgroup v2, some
  commands the memory limit killed were told they had run out of time, after half a second. A
  command killed before the time limit is up is now always told it used too much memory.

**Running OpenBot.**

- **A slow answer behind a load balancer is no longer a 502.** The server closed an HTTP connection
  that had carried nothing for 10 seconds, and counted a request whose answer had not started yet as
  nothing. Behind a load balancer that keeps connections open longer, an answer over 10 seconds
  reached the person as a 502, and so did a request sent on a connection the server had just closed.
  The server now leaves closing an idle connection to whatever is in front of it. A route with a
  time limit of its own keeps it, and sockets keep their 60 seconds.

- **A server serves as soon as it starts.** It ran four upgrade passes in every organization, one
  organization after another, before it listened, so its start grew with the organizations (over
  three minutes with 200). They now run once it listens, two organizations at a time, and once a
  release: a later server of the same release skips an organization already done, and runs again
  one left unfinished. An organization's starting Bots, apps and skills are given the first time
  they are read. The log says `start-up-passes-finished`, or `start-up-passes-unfinished` naming the
  organization and why. The personal edition still runs its passes before it listens.

- **`/metrics` says how loaded each server is, and which endpoint each request was for.** The
  server's internal `/metrics` (on Kubernetes, `server.internalStatus.enabled`, off by default) adds
  CPU time, memory, start time, open files and the event loop's lag over the last minute, under
  prom-client's names (`process_cpu_seconds_total`, `process_resident_memory_bytes`,
  `nodejs_eventloop_lag_p99_seconds` and so on), with `http_server_active_requests`,
  `openbot_server_pending_requests` and `openbot_server_open_websockets`. `http_route` now names the
  endpoint as registered; it was `/*` for every GET, so a dashboard grouped by it splits out by
  endpoint from this release. A request that matched no endpoint has no route.

- **A failed sign-in query is logged without its values.** A sign-in or an app's token refresh that
  failed in the database was printed twice, with its parameters (a token's hash and ids). It is now
  logged once, with the table, constraint and code the database named, and no values.

## 1.2.1

**Before upgrading.**

- **Migrations run at start: six, and none removes a table or a column.** The database moves from
  `0182_withdraw_default_source_imports`, where 1.2.0 left it, to `0188_audit_events_redacted_index`.
  Every one is an expand except `0185`, a backfill that changes no schema: a 1.2.0 server works against
  the new schema, so the upgrade rolls its servers one by one, with no downtime.
  - `0183_bot_run_thread` keeps the conversation each Bot run ran in, so the app can ask how a run
    ended (below).
  - `0184_brokered_reconnect` keeps a Reconnect in progress on a person's connection, so the account
    the new sign-in adds replaces the one that stopped working (below).
  - `0185_delete_google_model_sign_ins` deletes every saved Google sign-in for Gemini (the next item).
  - `0186_account_deletions` keeps each request to delete an account, and what it paused (below).
  - `0187_account_purges_and_deleted_people` keeps each deletion's progress, so one stopped part way
    finishes. A deleted person's messages and files in a conversation others are still in are kept,
    with no sender, and read "Deleted user". The audit trail may now replace a deleted person's id with
    a pseudonym and strip their name and address, and delete such an entry 180 days later; it is
    otherwise as append-only as before.
  - `0188_audit_events_redacted_index` adds an index for that 180-day pass. It is built concurrently,
    outside a transaction, so writes carry on while it builds, but on a large audit trail it can take
    a while, and the upgrade waits for it.
- **Google sign-in for Gemini has ended, and the upgrade deletes what was saved.** Gemini connects with
  a Gemini API key only. Every Google sign-in a person or an organization saved for Gemini is deleted at
  upgrade, and OpenBot Desktop deletes the one it kept on the computer at its next launch. The
  connection itself stays, under the same name: it reads "Google sign-in for Gemini has ended" with one
  button, Add a Gemini API key, and a key saved there carries on every Bot that used it. Signing in to
  OpenBot itself with Google is unchanged. On Kubernetes, `config.googleModelSignIn` and
  `secrets.googleModelOAuthClientSecret` are no longer read; a release that still sets them upgrades
  unchanged.
- **The LangGraph engine is on by default, and a new Bot never quietly runs anywhere else.** New Bots
  are made on the LangGraph (TypeScript) engine. Where a run of one can't reach the engine, the person
  reads why where the answer would be ("... can't run because OpenBot's LangGraph engine isn't running
  here. Ask an admin to turn it on."), and the server logs it at error level, instead of running it on
  the built-in agent with nothing said. Bots made before, and every Bot once an admin sets
  `OPENBOT_DEFAULT_BOT_ENGINE=built-in`, run on the built-in agent.
  - **Kubernetes:** `engine.langgraphTs.enabled` is on by default, also for a release upgraded with
    `--reuse-values`. An install that brings its own secrets, from a secret store (`externalSecrets`)
    or a Secret of its own (`secrets.existingSecret`), must add the engine's two tokens before
    upgrading: `managed-agent-token` and `model-gateway-token`, each `openssl rand -hex 32`. `helm
    upgrade` refuses before it changes anything and names the missing keys. The chart no longer makes
    or reads `agent-tool-token`; a release that still sets `secrets.agentToolToken` upgrades unchanged.
    To run without the engine, set `engine.langgraphTs.enabled=false` and, so new Bots still run,
    `OPENBOT_DEFAULT_BOT_ENGINE=built-in` in `config.extraEnv`.
  - **One container:** the image now runs the engine beside the server, on the container's loopback
    (port 4215, not exposed), restarted if it stops, with the tokens it shares with the server made at
    start unless you set them. `EMBEDDED_ENGINE=off` turns it off; then set `LANGGRAPH_TS_AG_UI_URL` to
    an engine elsewhere, or `OPENBOT_DEFAULT_BOT_ENGINE=built-in`.
  - **Compose:** the engine starts with a plain `docker compose up`, in every edition, and the server
    always knows where it is. `scripts/start.sh` starts it in the personal edition too.
- **OpenBot Desktop: a ChatGPT plan signs in again, once.** Desktop now signs in to a ChatGPT plan with
  OpenAI's own Sign in with ChatGPT and runs new Bots on the plan's own engine, OpenAI's Agents SDK.
  A sign-in saved by an earlier version is no longer offered: the AI step says "ChatGPT's sign-in has
  changed. Sign in to ChatGPT again to keep using your plan." OpenBot Cloud and an OpenBot a company runs
  itself keep their ChatGPT plan sign-in as it was.
- **Managed updates take only a signed instruction and a signed chart.** The management agent acts only
  on a signed desired state (the version, the window and the pause, signed for that install, expiring
  after an hour, never replayed) and never installs a release older than one it accepted. The
  `openbot-agent` chart checks the product chart's signature by default, with OpenBot's release key
  shipped in the chart, and the agent has Flux verify the chart a new version names before it records
  an install, stops the server, takes a backup or moves Flux. A chart that is unsigned or signed with
  another key is refused with nothing changed, the agent's status says which chart and why, and it is
  not pulled again for 30 minutes. Before, the check ran only once Flux was moved, after the server was
  stopped and backed up. A mirror whose charts carry no signature copies them with `cosign copy`, or
  sets `product.verify.enabled: false`.
- **A Bot you connect over AG-UI is offered OpenBot's app tools under new names.** An app's tool goes out
  as `<app>__<tool>`, no longer `mcp__<app>__<tool>`, which some providers refuse. A call under the old
  name still works, and everything OpenBot stores and shows keeps the old name, so older conversations
  carry on.
- **A Bot is told the person's memory as quoted data, never as its instructions.** Every Bot, built-in
  or connected, gets the person's memory as the AG-UI context entry `OpenBot personal memory` alone,
  quoted as untrusted data, and no longer also as a system message. A `system` or `developer` message a
  request carries reaches the Bot as quoted conversation, so a page can't speak as the Bot's role. A
  connected Bot is sent its role first and once on every request, and is no longer sent
  `forwardedProps.openbotSystemPrompt`.

**Delete your account.**

- **Anybody can delete their own account, from Settings, General.** Delete account lists any
  organization that must be dealt with first (one you're the only owner of: make someone else an owner or
  delete it; one you own beside others: leave it), then asks for your email and the words "delete my
  account". Delete in 14 days or Delete now. It asks you to sign in again if you signed in more than ten
  minutes ago.
- **While it waits, nothing runs for you.** Every sign-in, API key and app token ends at once, your
  saved logins are forgotten, your routines, check-ins and goals are paused, your own Bots stop working
  for you (others using a shared Bot carry on), and what you connected is retired. Signing in shows only
  "Your account will be deleted on ..." with Cancel deletion, which resumes exactly what was paused.
  Other members see you as "Deactivated" in member lists and the people picker.
- **Then everything of yours goes:** memories, Learning space, threads, solo conversations, files, your
  computer and its saved copies, Bots nobody else uses, skills and routines, and your own organization if
  nobody else is in it. Bots others use go to the organization's owner. A conversation others are still in
  keeps your messages as "Deleted user". The audit trail keeps its entries with a pseudonym in place of you
  for 180 days. On an OpenBot a company runs itself, the address can sign up again afterwards. On OpenBot
  Cloud, the last step removes your Cloud sign-in; until Cloud's sign-in service is updated for this
  release, that step waits and is retried, and everything else is already gone.
- **API:** `getAccountDeletion`, `requestAccountDeletion` and `cancelAccountDeletion` under
  `/api/v2/people/me/account-deletion`, with the problem types `account-deletion-blocked`,
  `reauthenticate`, `account-deletion-not-confirmed`, `account-deletion-under-way` and
  `account-pending-deletion`. A session or an app's sign-in only; an API key is refused.

**Conversations.**

- **A finished answer is shown finished when its end never reached the screen.** A phone that slept
  through a long answer, or a socket that dropped, showed a finished answer with "The Bot stopped before
  it finished" and Carry on. The app now asks how that run ended and shows a finished one whole, with no
  notice. API: `getConversationRun`.
- **A run that ended on a computer step the page missed carries on by itself.** On the web, when a
  run ends on a step for the Bot's computer that the page never heard (a phone that was asleep, say),
  the conversation now carries on by itself once, instead of showing "The Bot stopped before it
  finished". A second time in the same turn still shows it, with Carry on. A step nothing answered
  before the Bot went on reads "Didn't run a command", no longer "Blocked" in red.
- **An answered approval stays in the conversation as one line**, such as "Allowed once: Create event on
  Google Calendar", which opens to the card as it was answered. It does in every conversation, however
  old, through the new `listConversationApprovals`; before, only the person's last hundred approvals had
  their line.
- **A Bot can connect another account at an app from the conversation.** Asked to connect a second
  account ("my personal email as well"), the Bot puts up one card that starts the sign-in for one more
  account, says which account Bots use once it's listed, and offers Make default. A how-to answer now
  names only the job asked.
- **Browse steps name the field and the button**: "Filled in field Email address", "Clicked on page
  Sign in". What was typed is never shown.
- **A drawing that drew nothing reads "Didn't draw an interface".** Its step read "Drew an interface"
  for an interface nobody saw. Folded with other steps it reads "Draw an interface" beside "Didn't
  work".
- **A Bot that draws now says what it drew.** A Bot that ended its turn on a drawing is asked again with
  what was drawn, so its sentence after the drawing arrives in the same turn. It waits until every call
  the turn made is answered first, so no call is made twice.
- **A connected LangChain or LangGraph Bot carries on after it draws an interface**, instead of ending
  its turn in an error. The drawing stays in the browser and is never sent back to the agent.
- **A Bot told its gallery call was wrong can fix it.** A chart, card, table or decision called with
  arguments it doesn't take is no longer drawn empty: the Bot is told what was wrong, field by field,
  and calls again. A connected Bot whose stream breaks reads "The Bot sent something OpenBot couldn't
  read, so its turn ended. Ask it to carry on." with Carry on.
- **An answer shows once** when a connected Bot hands it back under a new id at the end of its turn, on
  screen and in what is stored. A connected Bot that asks you something and draws in the same step shows
  each once.
- **A table in a reply sets its cells at the top of their row.**
- **On a phone, Return starts a new line in the message box**; the send button sends. A computer is
  unchanged (Enter sends, Shift+Enter starts a line). In Safari, the Enter that confirms a composed
  character no longer sends.

**Bots.**

- **A Bot's instructions take up to 5000 characters**, up from 1000: New Bot's Instructions, a Bot's
  What it does on its Setup page, the starter Bot's Instructions and the API. New Bot used to stop taking
  text at 1000 without saying so. Longer than 5000 is refused with the same message as before.
- **A long task on the LangGraph engine runs to its last step.** It used to end in an error at its 31st
  tool step, before the engine's own last-step answer at step 40.
- **An approved app call is carried out exactly as it was asked about.** A connected Bot that sent a
  number as text ("2") was asked about 2, then refused after Allow once with "its details changed".
  Every app call now reads its arguments in the types the app names before anything compares them.
- **A connected Bot carries on after an approval.** After Allow once, a stock AG-UI agent was sent a
  resume it never asked for and stopped with no answer; it is now sent the approved result only.
- **A connected Bot's reply is stored once**, under the id it was streamed under.
- **A connected Bot's Setup no longer says it "can't use tools" without a key.** A Bot at an address
  uses OpenBot's tools without one; the key is only for an agent that calls OpenBot's tools itself.
- **What a connected agent is sent is documented**, and how a LangGraph agent reads its role
  (`docs/coworkers.md`), with a snippet per framework. A Bot connected as LangChain is also sent its
  role as the context entry `OpenBot standing role`, which its adapter would otherwise drop. The
  LangGraph engine and harness tell the model the role and the tool guidance once each.

**Apps.**

- **Reconnect is one press for every app, from every screen.** A key app opens its key form over the
  account that stands; an app that signs in starts its sign-in from the press, from a Bot's Apps row, a
  card in a conversation, the app's page or Admin's page. A withdrawn sign-in reads "Your <app>
  connection needs reconnecting." instead of Connected. The screen no longer blanks while it works, and
  Connect no longer looks finished before the sign-in opens.
- **Reconnect replaces the account that stopped working.** The account the new sign-in adds becomes the
  one calls use, and the old one is ended; your other accounts at the app are untouched. A new key typed
  over a refused one does the same.
- **An app already added is taken as added** on every screen that adds from the directory, so a moved
  app reconnects instead of failing as a duplicate.

**AI providers.**

- **Settings and Admin call the place you connect your AI "AI providers".** It was "Providers", which
  didn't say what it provides. Its pages, their Back links and the model picker's provider list say the
  same. The addresses stay `/settings/providers` and `/admin/providers`.
- **A provider's sign-in asks for no model name.** Signing in to xAI or Unbiased AI no longer asks for a
  model name typed in; the model picker offers the models the provider lists for that sign-in. A sign-in
  that already names a model keeps it, also when signed in to again.
- **Connect another AI goes back to its list**, with a check on what was connected, as onboarding's
  Connect your AI does. Done leaves the list. Changing a connection still goes back to that
  connection's page.
- **OpenBot Desktop's ChatGPT plan runs the model picked in OpenBot** when the account lists it, and the
  picker offers every model the plan lists.

**OpenBot Desktop.**

- **Setup has new layouts**: a sidebar and an inset panel for setup, Cloud start-up, updating and
  shutdown, the first window at 1120 by 860 (or the screen's work area), later launches at your size.
- **On a Mac, the password prompt comes only after Continue.** When OpenBot installs the software it
  runs on, a card says your Mac will ask for your password and why, and macOS's prompt comes up only
  once you choose Continue. Before, it came up by itself, and on a new Mac it covered the browser's
  sign-in page before anybody had read why it was there.
- **Finishing setup waits for Open OpenBot on a first run**, so the diagnostics choice can be read and
  changed. A return or an update still opens OpenBot by itself.
- **Desktop counts opens and bookings of the OpenBot for Business calendar**, with the place it was
  opened from and nothing else, under the same usage-data choice as every other Desktop event.

**OpenBot Cloud.**

- **The account menu offers Get the desktop app**, in a browser only. It opens the download page for
  Mac and Windows in a new tab.
- **The hosted sign-in page's buttons wrap their labels on a narrow phone** or with larger text.

**Everywhere.**

- **OpenBot's icon** in a browser tab, on a phone's home screen and as an installed app's icon. Added to
  an iPhone's home screen it used to show a grey square with a letter in it.
- **Run now on a routine says it started**, with a link to its conversation.
- A booking made inside OpenBot says which screen it came from.

## 1.2.0

**Before upgrading.**

- **Migrations run at start: twenty-nine, and none removes a table or a column.** The database moves
  from `0151_sign_up_switch`, where 1.1.3 left it, to `0182_withdraw_default_source_imports`, from
  `0164_schedules_held_by_move`, where 1.2.0-rc.4 left it, through the last eighteen, and from
  `0181_organization_ai_sign_in_credentials`, where 1.2.0-rc.5 left it, through the last one. Every
  one but the last is an expand, and the last is a backfill that changes no schema: a 1.1.3 or any
  1.2.0 candidate's server works against the new schema, so each upgrades with its servers rolling
  one by one, with no downtime. There is no `0154` or `0155`.
  - `0152_bot_run_client_and_outcome` keeps, for each Bot run, which app asked for it (web,
    Desktop, the API or another) and how it ended.
  - `0153_personal_ai_connections` keeps a person's own AI connection (below), sealed with the
    vault's key and never in an organization's vault.
  - `0156_service_terms_acceptances` keeps which version of OpenBot Cloud's terms each person agreed
    to, and when.
  - `0157_moving_to_cloud` keeps the exports and imports of a move to OpenBot Cloud (below).
  - `0158_computer_holds` keeps an operator's stop on an organization's, a person's or one
    computer's computers.
  - `0159_personal_ai_sign_in_logins` lets a person's own AI connection be a provider sign-in. Its
    check is added without reading the table.
  - `0160_ai_connection_disconnected` lets an organization keep no AI connection, once an admin
    disconnects it (below). A 1.1.3 server reading such a row reads the deployment's environment, as
    it does with no row.
  - `0161_ai_connection_shared_sign_in` keeps whose sign-in an organization's AI is, where an admin
    shares their own (below).
  - `0162_computer_restores` keeps each restore of a computer from a saved copy (below): who asked,
    which copy, and how it ended.
  - `0163_ai_connections_trustedrouter` lets an organization's AI and a person's own be
    TrustedRouter (below).
  - `0164_schedules_held_by_move` keeps which move to OpenBot Cloud holds a routine, check-in or
    goal it brought, until the move is checked (below).
  - `0165_team_models` keeps the models a team's people may run, for each team that sets a list
    (below).
  - `0166_refused_turns` keeps a person's turns refused before they ran, so the conversation still
    shows them (below).
  - `0167_shard_directory` keeps which database each organization is on, for an OpenBot that spreads
    its organizations over several (`database.shards`, below). An organization with no row is on the
    first, so nothing is filled in, and an install with one database never writes to it.
  - `0168_cross_database_changes` keeps a move of an organization between those databases, and the
    making or deleting of an organization while it is under way, so one stopped halfway finishes. An
    organization's audit trail may now be deleted only from the database it moved away from, in the
    move itself; the trail is otherwise as append-only as before.
  - `0169_shard_outbox` keeps a copy one of those databases couldn't take while it was down, to write
    once it is back.
  - `0170_intelligence_organization_holders` keeps which organization holds each CopilotKit
    Intelligence organization, so no two organizations hold the same one whichever database they are
    on. It is filled from the organizations already bound.
  - `0171_intelligence_holders_authority` adds to it which sign-in organization each one is, so a
    hosted sign-in reads it there. Filled the same way.
  - `0172_free_runs` keeps how many free runs each person has used on OpenBot Cloud (below). Everybody
    starts at zero.
  - `0173_memory_source_added_by` keeps who made each memory source: OpenBot, for an app the person
    connected, or the person (below). A source from before this is worked out at its next sync.
  - `0174_app_access_request_actions` keeps the actions a request for an app asks a Bot be given
    (below). Earlier requests read as naming none.
  - `0175_move_imports_from_organization` keeps which of a person's organizations a move on OpenBot
    Cloud takes their Bots from (below).
  - `0176_copilotkit_employee` keeps whether each person is a CopilotKit employee, from the verified
    address of their last hosted sign-in. Nobody is, until their next sign-in.
  - `0177_bot_app_defaults` keeps which of its owner's connected apps OpenBot gave a Bot by itself,
    or its owner took away, and whether an admin gave an app to every Bot (below).
  - `0178_free_run_takes` keeps which run took each free run, and whether a failure gave it back.
  - `0179_additional_ai_connections` keeps an organization's and a person's other AI connections
    beside the default, one per provider (below).
  - `0180_ai_connection_problem` marks an AI connection whose key the provider refused, so every
    server sees it.
  - `0181_organization_ai_sign_in_credentials` keeps, sealed, what a provider hands back when an
    admin signs the organization in to it (below).
  - `0182_withdraw_default_source_imports` withdraws what the memory sources OpenBot made by itself
    imported (the next item).
- **OpenBot no longer makes an app a memory source by itself, and the upgrade withdraws what those
  sources imported.** Memory holds facts about the person: what they tell their Bots, and what a Bot
  notices about them. Before, each app a person connected became a memory source for the Bots they
  talked to, and every page, file or issue its list returned became a memory waiting for review
  ("Imported · needs review"), such as a Notion page called "Cycle 62". Now an app's records reach
  memory only from a source a person adds on a Bot's Memory page, and a Bot reads an app when the
  work needs it. The migration, run once in every organization: every import from those sources
  that nobody reviewed is deleted; one the person confirmed or rewrote is kept as that Bot's own
  memory, still recalled while the Bot holds the app; and the sources are switched off, so they read
  nothing more, and a person can switch one on again. Sources a person added, forgotten memories,
  facts a person added or asked a Bot to remember, and what a Bot noticed are untouched.
  `config.memory.sourceDefaults: true` (`OPENBOT_MEMORY_SOURCE_DEFAULTS=true`) brings back the old
  default for new connections; the migration runs either way.
- **Product analytics are on by default.** While an install is connected to CopilotKit management,
  it sends a daily rollup of counts with its health metrics: how many people, organizations and Bots
  there are, how many people are active, how many come back, and how many Bot runs there were. It is
  never an email, a name, an id or any text. An install that isn't connected sends nothing.
  `config.productAnalytics: false` (on the bundle, `openbot.config.productAnalytics: false`) turns it
  off, whatever else is set.
- **An empty model allowlist no longer narrows anything.** People pick from, and Bots run on, every
  model the AI connection lists until an admin narrows it: Only allowed models on and at least one
  model allowed. Before, an organization with Only allowed models off offered only its default model
  and showed no model picker, and one with it on and nothing allowed refused every run. An
  organization that has allowed models is unchanged.
- **Self-hosted OpenBot keeps one shared organization.** Since 1.1.3, an install on the bundle chart
  gave everybody who signed in an organization of their own, and only `INITIAL_ADMIN_EMAILS` joined
  `default`. Now everybody who signs in joins `default`, and nobody is given an organization of
  their own. Anybody may still create another organization, and people join it by invitation. At
  its first start, an install that gave people their own makes each of them a member of `default`
  (an admin there if they are an admin of the install). They keep their own as an ordinary
  organization they own, with its Bots and everything else, to switch to or delete. Nobody removed
  from `default` or turned away is put back, and it runs once: somebody who leaves `default` later
  isn't added again at the next start. `config.organizations.ownOrganizations: true`
  (`OPENBOT_OWN_ORGANIZATIONS=true`) gives everybody their own instead. OpenBot Cloud is unchanged.
- **Apps are open by default, and the upgrade opens each organization's apps once.** In the team
  edition, OpenBot Cloud included:
  - A person's connected apps are on for every Bot they own, Bots made later included, with every
    action, and nobody presses anything. A Bot somebody else owns never gets them, and a teammate
    using a Bot uses their own account, never its owner's. A shared team account, once an admin
    connects it, is on for every Bot, and anybody who can use a Bot uses it through that Bot with
    nothing to approve; a run steered by email, Slack or a webhook still needs an approval for it.
    Connecting a shared account stays an admin's. Any member adds an app the organization hasn't
    added, unless it needs a key or something only an admin can enter, or Only approved connectors
    leaves it out, and a Bot's owner connects an app and gives it to their Bot in one press (#2174,
    #2175).
  - One press of give, the card's Connect and give it to, or approving a request that names no
    actions gives every action of the app, not only the ones that read. Actions that change
    something still ask first where the approval rules say so.
  - Every app is open to Bot owners unless an admin closes it.
  - Parallel Search, Exa Search and Firecrawl, which need no key or sign-in, are added and given to
    every Bot, so a Bot can search the web with nothing set up. Its searches, and the addresses of
    the pages it reads with them, go to those services. OpenBot Personal adds Exa Search and
    Firecrawl beside Parallel Search, in the background.
  - At each organization's first start its apps are opened: an app an admin kept to admins is
    opened to Bot owners, and every Bot that holds part of an app is given the rest of it. Earlier
    limits on one Bot or one app are not kept. The audit trail records it once per organization.
  Admin, Apps, Open apps locks apps down again (below). That changes what giving does from then on.
  It doesn't put back what the upgrade opened, and its take-back box removes only what OpenBot gave
  by itself from connected apps and the no-sign-in apps. To keep a Bot to an app's reads, take the
  other actions from that Bot. To keep an app to admins, close it on the app's page. What an admin
  takes from a Bot stays taken across restarts and reconnects. (#2160, #2163)
- **Removing somebody deletes the logins they saved in that organization.** When it starts, and once
  a day after, OpenBot also deletes the saved logins of anybody already removed, so the first start
  of this release deletes those of people removed before it. Logins a person saved in another
  organization they're still in stay. Restoring somebody doesn't bring theirs back.
- Nothing in a Helm values file has to change. Every new chart value (under Kubernetes) is off or
  empty by default, except `config.productAnalytics` (above).

### Your own AI on OpenBot Cloud

- **Connect your AI.** OpenBot Cloud brings no AI of its own, so each person connects theirs, and it
  is theirs alone: it follows them into every organization they are in, is never shared with an
  organization, and comes ahead of the organization's AI on their runs. A new person meets a Connect
  your AI step right after Welcome, only where the organization has no AI. Its button waits until
  they connect, and the step offers Sign out and, as the other way out, only those of their other
  organizations that have an AI set up for everyone. Picking one goes on with onboarding there, or
  opens OpenBot there when nothing is left to do. An organization whose AI was removed meanwhile
  holds them at Connect your AI, never on a blank page. The gate
  sends anybody in that state there from anywhere, including after switching to an organization
  with no AI. A run refused for want of an AI says "Connect your AI to use Bots. An admin can also
  set one up for everyone in your organization." with a Connect your AI button. Self-hosted
  OpenBot and OpenBot (Self-Contained) are unchanged.
- **Sign in to ChatGPT, Claude, Google or xAI, or use a key.** Each provider's sign-in comes first,
  as OpenBot Desktop's setup window offers it, with Use an API key (or an address) as the
  alternative. On the web, ChatGPT signs in with a code first. Turn on device code sign-in in
  ChatGPT's security settings (the step links there; on a Team or Enterprise workspace its admin
  turns it on), then enter the code OpenBot shows on OpenAI's page, and the sign-in finishes by
  itself. Where OpenAI's page says the setting is off, the step links to it again with Get a new
  code, and where ChatGPT gives no code at all, it says the setting is probably off. Copy an address
  instead signs in in the browser: the steps say first that the browser ends on a page that can't
  load, and that page's address is pasted back, by keyboard or the Paste button. A wrong address
  keeps the box open with the reason. OpenBot Desktop's setup window still signs in to ChatGPT in
  the browser first. A Claude plan finishes with the code Claude's page shows. Google,
  xAI and Unbiased AI finish by themselves. Wherever a code is shown to enter on the provider's
  page (ChatGPT's code sign-in, xAI and Unbiased AI), a Copy button sits beside it. Inside OpenBot
  Desktop, Claude and ChatGPT finish by themselves too, with nothing to paste: Desktop catches the
  browser's return on your computer and OpenBot finishes the sign-in. There, ChatGPT signs in in the
  browser first, with the code sign-in as the other way. An older Desktop, or a port Desktop can't
  use, falls back to the paste or the code. The server runs each sign-in, keeps what the provider
  hands back sealed for that person, renews it itself, and never sends it to the browser. Every
  model call of the person's runs goes through the model gateway with their credential.
- **Your own AI offers every model it lists.** A person on their own Claude or ChatGPT plan, Google
  or xAI sign-in, or key picks from everything it lists, as OpenBot Desktop does. The organization's
  allowlist narrows what people on the organization's AI pick from, and applies to a person's own
  AI only once an admin narrows it.
- **Several AIs connected at once, one per provider.** Keep a Claude plan, a ChatGPT plan and a few
  keys connected together and pick a model from any of them in a conversation, instead of switching
  one connection that moves every Bot and conversation. Settings, Providers is its own screen (it
  was a section of Settings, General) and lists each connection, with a Default tag once there are
  two; Admin, Providers lists the organization's the same way. Each row opens that provider's page,
  with Make default, Change and Disconnect; one that stopped working offers Sign in again or Replace
  key. Connect another AI adds one beside the others, and the first one connected is the default.
  On OpenBot Cloud, Your AI lists a person's own above the Organization's AI, and their own always
  come first for them. This is on OpenBot Cloud and the personal edition; where whoever runs
  OpenBot sets the provider, Providers shows that one connection as before. (#2069)
  - The composer's model picker has a providers rail once two or more are connected, the default
    first, and opens on the one in use. Its search looks through all of them, and a pick stays on
    its provider for that conversation.
  - A Bot's default model applies on any of a person's connections of its kind.
  - Onboarding's Connect your AI on OpenBot Cloud connects several the same way: each one goes
    back to the provider list with a check, and one is enough to go on. Connect another AI marks
    what is connected the same way, with Default among several and Reconnect on one that stopped.
  - A turn whose picked connection stopped working says why under the message, with Reconnect for
    whoever can fix it and Choose another model. With connections and no default, it says so with
    Choose a default.
  - On OpenBot (Self-Contained), a Claude or ChatGPT plan connected beside the default runs only
    while it is the default, and says so.
- **An admin can share their own sign-in as the organization's AI.** In Admin, Providers, the
  organization's AI chooser offers each provider's sign-in first, as Connect your AI does. Signing in
  connects the organization on that admin's sign-in, and an admin whose own AI is already such a
  sign-in shares it in one press. Bots then run on it for everybody with no AI of their own. The
  Providers row says whose sign-in it is and, once it stops working, that it needs a new sign-in or
  another provider; runs are then refused with a sentence that says the shared sign-in ended.

### OpenBot Cloud

- **OpenBot Cloud's sign-in screen: sign in, or OpenBot for Business.** Signed out, OpenBot Cloud
  offers Sign in or create an account, through its own sign-in, which makes an account for somebody
  new, and OpenBot for Business, your own cloud or on-prem, with the same words and Book a demo as
  OpenBot Desktop's first screen. Under them, "Already have OpenBot at work?" takes your company's
  OpenBot address and sends the browser there to sign in. Nothing offers OpenBot (Self-Contained) or
  installing OpenBot on a computer. Every other OpenBot keeps its sign-in screen.
- **Agree to the terms before using OpenBot Cloud.** The signed-in gate sends a person who has to
  agree to the Terms of Service and Acceptable Use Policy to a terms screen, before onboarding, and
  again whenever their version changes, then returns them to where they were headed. Continue waits
  for the box naming both documents. Terms that changed meanwhile show the new version unticked. A
  failed read holds the person on the screen with Try again, never past it. Self-hosted OpenBot and
  the personal edition have no terms and never see the screen.
- **Sign out signs the browser out of OpenBot by CopilotKit too.** Before, the browser stayed
  signed in there, so the next person to choose Continue with OpenBot by CopilotKit in that browser,
  or OpenBot Desktop's next sign-in through it, came back as the person who had just signed out.
  Sign out on a hosted OpenBot now ends that session too and returns to the sign-in screen, instead
  of "Couldn't find that organization."
- **An invitation's email brings the person back to OpenBot.** Its button opens `/accept-invite`,
  which signs the person in, or up, with the invitation and lands them working in the organization
  they were invited to, even from a browser that was working in another one. An invitation the
  sign-in already accepted signs them straight in. Somebody invited who has no account yet now
  creates one from the invitation, asked only for a name and a password (the address is the one
  invited), and lands in the organization as a member. Before, they reached a sign-in that said
  "User not found. If you don't have an account, sign up first to accept this invitation." with no
  way to sign up. (#2187)
- **OpenBot Cloud's version is on screen.** It sits under your avatar at the foot of the strip on
  every page, as well as in the account menu, so a screenshot says which release it was taken on.
  A long build version wraps inside the strip, which keeps its width. OpenBot Desktop signed in to
  OpenBot Cloud shows it too; self-hosted OpenBot and the personal edition don't. (#2197)
- **Settings, Setup's AI model row is about your own AI.** On OpenBot Cloud it said "Needs setup.
  Without a model key, OpenBot can't answer" in every organization while Bots answered. It now
  reads Ready when the AI your runs use can answer: "Lets OpenBot answer you, with your own AI." for
  yours, or "Lets OpenBot answer you." for the organization's. With neither, or with your own that
  stopped working, it says Needs setup with Providers, in the words a refused run uses. A check that
  fails says it couldn't check. Every other OpenBot keeps the row as it was. (#2185)
- The phone app can sign in to OpenBot Cloud and register for push notifications there.
- **Computers on OpenBot Cloud have limits.** Each computer is held to 2 CPUs, 4 GiB of memory and a
  disk limit above what its root filesystem can hold, and one session runs at most 4 hours before it
  is restarted at a moment no run is using it (below). An operator can stop the computers of an
  organization, a person or one computer; a routine of a stopped scope fails saying so, and is never
  switched off.
- **A saved copy of each computer every day, and restoring one when you ask.** OpenBot Cloud saves
  every computer's files and browser sign-ins once a day and keeps the last 7. A Bot's Computer page
  lists them under Saved copies, newest first, with Restore on each for the person whose computer it
  is when they own the Bot, and for an admin. Restore says what it does before it starts: every file
  and sign-in on that computer goes back to that day for every Bot on it, OpenBot saves the computer
  as it is now first (listed as "Before restore", kept 7 days) so it can be undone, and the computer
  restarts while routines wait. Nothing is ever restored unless somebody asks. On the same page, an
  admin sees Restore… on each other person's row under Its computer, for that person's copies.
  Self-hosted OpenBot keeps copies once `computers.sandbox.snapshots` is on (below).
- **OpenBot Cloud's free trial is counted in Bot runs, not days.** Each person gets a number of free
  Bot runs, counted across every organization they're in, and a new account goes straight into the
  app with no card. Settings, Organization's Plan row shows "Free trial" with a bar and how much is
  used ("42% used"), never the count. Once it's used up, a dialog says "Your free trial was 500 Bot
  runs, and they're all used. From now on, OpenBot is $5 a month for each member of this
  organization.", with Add a card for an owner or an admin, and for a member "Ask an admin of this
  organization to add a card." It opens by itself once, then each time you try something that runs a
  Bot (sending a message, Run now, Work on it, Try again, Carry on, a voice call), and nothing is
  sent: what you typed stays in the box. A run OpenBot fails before doing any work (its computer
  didn't start, the Bot couldn't be reached, the model provider was down) gives its free run back.
  One that failed on your own AI (a refused key, no credit, a rate limit) or that you stopped keeps
  it. A routine, Slack, Teams or text message refused once the trial is used up is kept in its
  conversation with the reason, and the routine stays on. The sign-in screen, OpenBot Desktop's
  OpenBot Cloud choice and Move to OpenBot Cloud say "Free usage-based trial". Before, the trial
  counted days. Self-hosted OpenBot and OpenBot (Self-Contained) count nothing. (#2108, #2112)
- A CopilotKit employee on OpenBot Cloud is never stopped for want of a plan. They get the same free
  trial, counted the same way, and once it's used up their own runs go on, in any organization, a
  failed payment included. The used-up dialog opens once with a thank-you in place of Add a card.
  It goes by a verified copilotkit.ai address, checked at each sign-in. The organization still pays
  for everyone else: an employee who is an owner or an admin gets Add a card on the Plan row once a
  member who isn't an employee needs one. (#2156, #2157)
- **A move of your organization, or a brief outage, is said calmly and clears by itself.** While
  OpenBot moves an organization between its databases, or that organization's database is briefly
  out of reach, OpenBot answers "OpenBot is moving this organization. Try again in a moment." or
  "This organization is unavailable right now. Try again in a moment." Every page, dialog, button
  and toast now says that sentence once, in muted text, never in red, and never with an empty state
  such as "No Bots yet" in its place. A page that can't load at all shows "Back in a moment" with the
  sentence and Try again, instead of "Something went wrong" and a stack trace. OpenBot asks again
  after each wait the server gives, for as long as the hold lasts, so the page fills in by itself
  once the organization is back. A message sent meanwhile shows the sentence and keeps what you
  wrote, and the sentence goes as soon as the organization answers. It used to say "OpenBot
  couldn't reach its backend, so your message wasn't sent." in red. The terms and Connect your AI
  steps wait too: coming back during an outage could land somebody who agreed long ago on "Agree to
  the terms". A real failure still shows in red. This happens on OpenBot Cloud, and on an OpenBot
  that spreads its organizations over several databases (`database.shards`, below). (#2111, #2148,
  #2151, #2152, #2162)
- **Move your Bots into another of your organizations.** The bar that says your moved Bots are in
  another of your organizations now offers Move them to, naming that organization, beside Switch
  to. It brings your Bots, conversations, memories, routines, skills and files into the
  organization you're working in, checks everything arrived, and only then removes them from the
  other one. A conversation other people are in stays there for them. Where the organization doesn't
  let you use Bots, the bar says you can't move them there, and to ask an admin to let you use Bots
  there. The bar now follows your newest move. (#2139)
- A Bot on an OpenBot Cloud computer refuses to mine cryptocurrency, scan ports or networks, send
  bulk or unsolicited messages, flood a site, run a proxy, VPN or tunnel, brute-force logins, get
  around the computer's limits, or host malware. It says it isn't allowed on OpenBot Cloud computers,
  names the rule, and offers what it can do instead. Self-hosted OpenBot is unchanged.
- On OpenBot Cloud the account menu offers OpenBot for Business before Settings, opening the same
  dialog with Book a demo. A company's own OpenBot doesn't show it. (#2144)

### OpenBot Desktop

- **Get Troubleshooting Logs… is back while the app is connected to an OpenBot elsewhere**, such as
  OpenBot Cloud, in the tray and the OpenBot menu beside Open Log Folder. Its file says what the app
  saw of that OpenBot: its address, whether it answers, its release, and the account and
  organization ids; the app's own recent problems, recorded as they happen (requests that failed or
  got no answer, each with the request id that finds it in the server's logs, errors on its pages,
  and runs that failed); the relay's recent lines; and the end of the app's log. Keys, tokens,
  passwords, cookies and email addresses are taken out, and nothing anybody wrote is recorded.
  Before, the item was gone while connected, and the log held only the relay's lines.
- **Get troubleshooting logs in the web app too**, in the menu under your name. In a browser it
  downloads one file of the last 30 minutes: the app's address and version, the release OpenBot
  runs, your account and organization ids, and the problems the app met in that time, each failed
  request with its request id. Keys, tokens, passwords, cookies and email addresses are removed with
  the same rules OpenBot Desktop uses, and it says so once the file is saved. Inside OpenBot Desktop
  the same item saves Desktop's own file and shows it.
- **OpenBot Cloud, first on the first screen.** "Set up OpenBot" opens on OpenBot Cloud: this app on
  your computer, connected to OpenBot Cloud, where your Bots run. Sign in to OpenBot Cloud opens
  your browser to sign in at my.open.bot, or to create an account, then comes straight back to the
  app, which shows the same organizations, Bots and conversations as the web app. OpenBot's
  backend isn't set up on the computer. OpenBot for Business comes next, on your own cloud or
  on-prem with a demo to book, and so does connecting to your company's OpenBot by its address.
  The address field asks for your company's OpenBot address and says who has it. OpenBot
  (Self-Contained), everything on this computer, is a line at the foot of the screen, which opens
  what the computer needs and Install. Release and candidate installers are built with OpenBot
  Cloud on; a build made with `VITE_OPENBOT_CLOUD_ENABLED=false` keeps the first screen without it.
  - The app checks, signs in and calls OpenBot Cloud at api.open.bot, which bot protection never
    challenges, while what you read and open in a browser stays my.open.bot.
  - Connecting to an OpenBot now follows an authorization endpoint on a sibling name of its address
    (the same parent domain, https and port). The token and revocation endpoints must still be on
    the address itself.
- **Move OpenBot (Self-Contained) to OpenBot Cloud.** After the update, a computer that runs OpenBot
  (Self-Contained) is asked once whether to move to OpenBot Cloud, and Settings offers Move to
  OpenBot Cloud until it has moved. The question comes as Desktop opens, before OpenBot
  (Self-Contained) updates or starts, and doesn't wait for OpenBot's files to be measured. Asked
  before OpenBot starts, it gives no figure, and the next screen says how much of OpenBot's files the
  move removes, measured once OpenBot is updated, so the two screens never give different figures.
  Asked while OpenBot runs, both say the same figure. Between OpenBot Cloud and
  keeping OpenBot here, the question offers OpenBot for Business, with the same words and Book a
  demo as the first screen; picking it moves nothing and keeps nothing. Choosing OpenBot Cloud
  updates and starts it behind the move's own screen, which shows what moves once it can read it;
  keeping it here runs the update as before. The move lists
  what moves (Bots, skills, conversations, memories, routines, goals, check-ins and files) and the
  apps you'll sign in to again (apps connected with a key come across connected, below). Only apps
  you connected are listed: an app a
  Bot could use but nobody connected, such as Gmail on a new install, isn't. Your AI key comes
  along, sealed so only your OpenBot Cloud account can read it, unless you untick it. Desktop signs
  in to OpenBot Cloud, packs everything up, sends it part by part, has OpenBot Cloud add it and
  check it, and only once OpenBot Cloud's counts match removes OpenBot from this computer, its
  volumes and images included.
  The result says how much it removed, counted as the move screen counted it. When the disk shows
  much less of that free so far (a Mac can keep deleted files in a local snapshot for a while), it
  says that too. Any failure before that removes nothing. A moved person skips first-run setup in
  OpenBot Cloud; the terms and their own AI still ask. When OpenBot Cloud still needs your AI, the
  result asks you to connect it first and names the apps as the next step. OpenBot Cloud then keeps
  a Reconnect list of the apps that moved, and Connections points to it while any is left. One
  press of an app's Reconnect connects it: an app you sign in to goes straight to its sign-in, and
  an app that takes a key opens with its key form, with no second Connect to press. Connecting it
  brings you back to the list with the app marked reconnected. An app you don't want can be dismissed, on every device. Onboarding and Connect your
  AI now keep where you were headed, and take you there once they're done. On Windows, the Podman
  that OpenBot installed is removed too when nothing else uses it; a Podman you installed or use
  stays. While the move runs, the window stays on it: bringing the window back, from the Dock or
  anywhere else, no longer opens the OpenBot on this computer that the move is about to remove.
  When the move ends, the window opens the OpenBot now chosen. Keep OpenBot on this computer is
  remembered and never asked again at launch, unless it was chosen after a move that didn't finish:
  then the move is offered once more at the first launch of the next release, and a second Keep
  sticks.
  - **Choose where your Bots go.** Someone in more than one OpenBot Cloud organization is asked
    "Where should your Bots go?" after signing in, with their own organization picked first. One
    that doesn't let them use Bots is listed but can't be picked, and says why. Someone in one
    organization isn't asked, and the result names the organization chosen. Before, everything went
    into their own organization. (#2139)
  - **Apps connected with a key come across connected.** Each app you connected with a key arrives
    in OpenBot Cloud connected, its key sealed so only your OpenBot Cloud account can read it, and
    its Bots hold it there. Only apps you sign in to are left to reconnect. The preview and the
    result list them apart ("Sign-ins can't move, so you'll sign in to each one again.", "These apps
    come across connected"), and an app OpenBot Cloud couldn't take shows its reason. On the
    Reconnect list one press works for every kind of app: a directory app opens its sign-in, a
    catalogue app is added or opens its own form where it needs a token, and a server added by its
    address opens Add custom MCP with its name filled in. Settings' "Move to OpenBot Cloud?" says
    "Apps connected with a key come across connected. You'll sign in to the rest again in OpenBot
    Cloud." (#2138, #2155)
  - **A move no longer leaves two General Assistants.** A starter Bot you move lands on the one your
    OpenBot Cloud organization already has, with its conversations, memories and routines, and an
    organization's own starter keeps the organization's instructions. Copies an earlier move left
    beside it are folded into it when OpenBot starts.
  - A file sent in a conversation keeps its name when it moves to OpenBot Cloud. Before, every move
    showed it as "Untitled file". Its size still doesn't come across.
  - **What a move brings to run waits for its check.** Routines, check-ins and goals a move brings
    arrive in OpenBot Cloud held, and run there on their own only once the move's check passes, so a
    move that fails its check leaves them running on this computer alone. A person's own Run now
    still runs. Moving again first holds what an earlier move left running in OpenBot Cloud. Before,
    a failed move left the same routines running in both places.
  - **A long history moves.** OpenBot Cloud's check counts each conversation's messages as OpenBot
    Cloud lists them. A Bot's thinking moves with the answer it came with, and a turn cut off before
    its first word holds nothing and is left out. Before, a long history failed the check on its
    messages the same way on every try.
  - **Moving again brings what was said since, wherever it was said.** A conversation an earlier,
    failed move already brought to OpenBot Cloud is brought again with what was said on this
    computer since. One that was also carried on in OpenBot Cloud keeps both: it goes onto a new
    thread holding this computer's history and then what was said only in OpenBot Cloud, in order,
    and the conversation, with any goal or check-in on it, moves to that thread. Nothing said in
    OpenBot Cloud is overwritten. The move stops on a conversation only while a Bot is answering in
    it in OpenBot Cloud, and says to start again once it's done. Before, every try stopped on a
    conversation carried on in OpenBot Cloud.
  - **A failed move says why, and its buttons stay in view.** When OpenBot Cloud stops the import for
    a reason of its own, the screen shows that reason and says you can keep using OpenBot here. It
    no longer says to try again. Try again and Keep OpenBot on this computer stay at the foot of the
    window at every size, with Technical details scrolling above them.
- **Sign-out ends the browser's session at a hosted OpenBot.** A connected Desktop signs in through
  the system browser, which stayed signed in after sign-out, so the next sign-in on that computer
  came back as the previous person. Desktop now opens the OpenBot's `end_session_endpoint`, where it
  publishes one, after every sign-out.
- **A Claude plan's sign-in finishes on its own.** Approve in the browser and you're done, in the
  setup window and in Settings alike: the browser comes back to Desktop, with no code to copy and
  paste. The sign-in runs in Desktop itself, so it no longer downloads the Claude Agent SDK image
  or starts a container first. That image still downloads when a Claude plan's Bot first starts.
  An app page from before this keeps its paste box and still finishes from the code.
- **The setup window never stays blank.** A screen that fails to draw shows "OpenBot hit a
  problem", with Reload and the troubleshooting logs, and the error goes to Desktop's log. A setup
  window on screen that draws nothing, or stops answering, is reloaded once; still stuck, a message
  says it still isn't updating, with Restart and Get logs.
- **On Windows, WSL 1 stays your default.** Setup stopped where WSL's default version was 1, and
  its fix switched the default to 2, which OpenBot doesn't need: its Podman machine and Docker
  Desktop run on WSL 2 either way. It no longer asks. Where WSL 2 isn't installed yet, the screen
  says OpenBot needs WSL 2 and that distributions you run on WSL 1 stay as they are.
- **Start puts back a missing image list.** When OpenBot (Self-Contained)'s list of images on this
  computer was missing or couldn't be read, Start said this version of OpenBot doesn't include the
  Bot you picked, and every Retry failed. Start now finds an installation that needs laying out
  again, downloads the list, and starts. Only a Bot the release really lacks still gets that
  sentence, in Start and in Change AI connection.
- **On a Mac, the window moves from its whole top strip.** Dragging the top of the page beside the
  sidebar, or the bars over the page such as the one about apps to reconnect, used to do nothing.
  The window now moves from anywhere along the top of the sidebar and the page, in the app, Admin
  and Settings, with the sidebar shown, folded or hidden. A double-click there zooms the window,
  and buttons in it, such as Reconnect and Dismiss, still work. Windows is unchanged. (#2146)

### OpenBot settings in a conversation

- **Ask a Bot to change your settings, and see the change before it's made.** Every Bot now has
  OpenBot settings, an app that is always on. Through it a Bot reads your settings and your Bots, and
  changes what you could change on those screens yourself: your name, standing instructions, skin,
  check-ins, Narration, where updates go, notifications and approval preferences, and a Bot's name,
  title, description, instructions, default model and visibility. It never touches keys, passwords,
  sign-ins or AI connections. An admin's Bot also changes the organization: its settings and
  permissions, inviting people, making somebody an admin or a member, removing them, and creating,
  renaming and moving teams and changing who is in them. No Bot changes who owns the organization,
  and a member's Bot is never offered the organization's settings: it says only an admin can change
  them.
  - Each change is a card in the conversation: every setting before and after, in the words of the
    screen it lives on, who it reaches, and a link to that screen. Its approval says what it does
    ("Change your settings", "Change Scout's settings", "Change your organization's settings",
    "Invite someone to your organization"), and a declined change reads "You declined it." A
    settings approval in Slack or Teams shows the same before and after and who it reaches. (#2098,
    #2105)
  - A change to the organization, or to what a Bot can use in an app, happens only when somebody
    asks for it in a conversation, and asks them every time. A routine, goal, check-in or hand-off
    can't make one. A change to your own settings or Bots follows your approval settings when you ask
    for it, and asks you every time when nobody asked in a conversation, saying so on the card.
  - **A Bot knows OpenBot's screens.** Asked how to do something, it answers with numbered steps,
    screen by screen, a link to open the screen, and "Or ask your Bot to do it for you." where it
    can. It used to say it couldn't see OpenBot's screens. A member asking about an admin's job is
    told which part only an admin can do. It knows Admin, Apps' Open apps switch, to lock apps down
    or open them to members, and an app's Every Bot switch. (#2158)
  - **A Bot changes what another Bot can use in an app**, where you may: an admin for any Bot, a
    Bot's owner for apps that are theirs to give. The card names the Bot and the app, and each action
    before and after ("Send email: Off to On"), with Open Apps. (#2158)
  - Every change is on the audit trail with its before and after.
- The phone app's approvals say what the Bot wants to do, in the web card's words ("General
  Assistant wants to change your organization's settings"), with each setting before and after and
  who it reaches. Any other action's details read as labelled lines, and Always allow is offered
  only where OpenBot takes it. It used to show the Bot's and the tool's ids and the arguments as
  JSON. (#2118)

### Conversations

- **A Bot's work is folded, and the answer comes first.** Every step a Bot takes is now one line
  saying what it did, which you open for the detail. New: a command on its computer ("Ran a command"
  with the command, opening to the terminal block), and a coding harness's command, file edit, new
  file and plan ("Edited a file greet.py +1 −1", "Updated the to-dos 2 of 4 done"), beside the
  searches, page reads, app calls and browsing that already folded. A failed or blocked step says so
  on its line. The reply, approvals, sign-in and connect cards, questions, a sent file, settings
  cards and gallery components stay in view. A line you open stays open while the page is open; a
  reload or a replayed conversation starts folded. Before, a command drew every line it printed, so
  the answer sat below a screen of output. A running step's line has a soft band of light sweeping
  across it, which stops when the step is done and doesn't move under reduced motion; it replaces
  the slow pulse, "Thinking" included. (#2201)
- **A conversation's row says Working for as long as its Bot works.** In the Conversations list, and
  under each Bot in the Bots panel, a row whose Bot is answering keeps Working when the list is read
  again mid-turn, as giving an app, a rename, a pin or a new conversation makes it. A conversation
  whose Bot handed part of its work to a task reads Working until that task is done, across a reload
  too. Before, a Bot running three subtasks showed "Working on 3 subtasks…" in the conversation while
  its row said "1m", as if it were done. (#2204)
- **A long task keeps going instead of stopping as too long.** A Bot on a task of a few hundred
  steps used to stop with "…turned down the request because this conversation is too long for the
  model. Start a new conversation, then try again.", because every earlier app result was sent with
  every step. Now, once what a step would send passes about 100,000 tokens, each earlier tool result
  but the last 10 is replaced, in what that step sends, by a note naming it, as long as that frees
  at least 20,000. On Claude, Anthropic does this itself (its context editing); on every other model
  OpenBot does it before the call. Tool search's results are never set aside, and the conversation
  keeps every result whole. A Bot that needs one back rereads it, by the note's id or by words, and
  its line says "Reread an earlier result". A step the model still refuses as too long is tried
  again with more set aside, up to three times. Only a latest message too long on its own still
  stops the run, saying "…turned down the request because the latest message is too long for the
  model. Shorten it or send it in parts, then try again." This is on built-in Bots and Bots on the
  LangGraph (TypeScript) engine. (#2184)
- **Your phone tells you when a Bot finishes while you're away.** Ask a Bot something in the
  browser or OpenBot Desktop and walk away: when the run ends with a reply, a failure, or a card
  waiting on you (an approval, a choice or a form), and the conversation is still unread 45 seconds
  later, your phones get a push, following your notification settings and the Bot's. A reply comes
  in the Bot's name, and a card's push opens its conversation. A run you stopped, or one nobody
  asked for, sends nothing. This needs push set up (`config.push`). For it, a conversation is now
  marked read only while OpenBot is in front of you: one open in a window behind others, or in
  OpenBot Desktop while you're away from the computer, stays unread until you come back. A run that
  ends while you watch marks it read however it ended, a failure or a task's thread included.
  (#2192)
- **A refused turn stays under its message.** When OpenBot refuses a turn before it runs (a model
  your teams don't allow, a switch an admin turned off, no plan, or an AI connection that stopped
  working), the conversation keeps your message and puts the reason under it as a notice with its
  icon and any button beside it, where it was plain red text that went away. Each refused message
  keeps its own notice, and they come back after a reload or on another device; a routine's reads
  "Routine didn't run." with its instruction. A later message that is refused stays sent and the
  box empties, as a refused first message does; a turn that failed any other way still hands its
  words back. (#2086)
- **An action you allow inside a hand-off now happens.** When a Bot handed work to another Bot and
  that Bot stopped to ask you, Allow once ended "Not done: That conversation is no longer available
  to this Bot and person." It now runs as you while the hand-off is still open, and only you can
  answer it. What came of it shows in the conversation you asked in, under the Bot that did the work:
  its reply and the action's card, or "Not done. You declined it." A second approval in the same
  hand-off works the same way, and the first one's card then says "Done. The next step needs your
  approval."
- A Bot asks only what it can't go on without. Asked to check in on your todos every day, a Bot put
  up a card of several questions, the time among them; it now picks a time, says which, and asks
  nothing. A question card asks at most two things, and the Bot no longer repeats it in its reply.
- **Replies start sooner for Bots that hold many app actions.** Before each run OpenBot prepares the
  Bot's tools. It used to prepare every Bot the person had for each message, and to check whether
  the Bot is published once for every app action it holds. It now prepares only the Bot the message
  is for, and checks once. In our tests, with nineteen Bots holding about 1,100 actions each, this
  took about 0.9 seconds off every message and every conversation opened, and cut the memory a
  message needs from about 3.5 GB to under 0.2 GB, which had stopped servers on OpenBot Cloud.
- **An unsent message stays with its conversation.** Type a reply, attach a file, then open another
  conversation and come back, or reload: the words, their `@` and `/` chips and the files are back in
  the message box. Home and a new conversation keep theirs too. Sending clears it. The draft is kept
  in this browser, for the person and organization it was written in, and is dropped 30 days after
  it was last changed. A file attached more than a day ago is no longer kept by OpenBot, so the box
  names it and says it "was removed after a day without being sent. Attach it again." Before,
  switching conversations or reloading emptied the box without a word. (#2168)
- **Copy under every finished reply.** In a conversation, each Bot reply now has the Copy button a
  Bot's own chat page has, once the reply has finished. It copies the reply's words as Markdown,
  without the cards between them. Before, a reply in a conversation couldn't be copied. (#2170)
- **A table keeps its links when downloaded or copied** from its own buttons. Markdown keeps
  `[words](address)`, and CSV and TSV write `words (address)`. A link to a page of OpenBot gets its
  full address, so it still works from a saved file. Before, only the link's words were kept. (#2169)
- **A new conversation works like Home.** Pressing + puts the cursor in the message, and To: reads
  "OpenBot picks the right Bot, or choose one…". Send with nobody in To: and the conversation starts
  with the Bot OpenBot picks, or the default Bot when it can't pick. Before, + opened the Bot menu,
  and sending with nobody picked said "Choose a Bot first.", which now shows only when there is no
  Bot at all. (#2125)
- **Start a conversation with a Bot from the Bots panel.** A Bot with no conversations says "No
  conversations with this Bot yet. Start one.", and a Bot with some has New conversation first
  under it. Both open a new conversation with that Bot. Before, the only way in was the Bot's page,
  then Message. (#2093)
- **A slow Bot is no longer reported as lost.** When a run goes quiet, as a slow app call can make
  it, OpenBot asks whether it is still going. One unanswered question used to end the turn with
  "OpenBot lost touch with the Bot before it finished. Carry on once OpenBot is back." while the run
  went on and finished. OpenBot now asks again, and says so only after three questions in a row go
  unanswered. A file save cut short when a run stopped now says the file wasn't saved, where it used
  to say it was. (#2161)
- **A page in a Bot's computer that asks for a passkey says what to do, and takes your clicks.** A
  passkey on your own device, in a password manager or on your phone, can't be used in a Bot's
  computer. When a page there asks for one, as Google's sign-in can, the Bot asks for you: "This
  page is asking for a passkey. A passkey on your own device can't be used in the Bot's computer, so
  take control and choose Try another way on the page to sign in with a password or a code." While
  you have control, the line under "You have control." says the same. Before, the browser opened its
  own passkey window out of sight, and the page took no clicks or typing, Try another way included.
  A Bot using the Chrome on your own computer is unchanged, and your passkeys work there. (#2167)
- **Memory is about you, not an app's pages.** OpenBot no longer turns an app you connect into a
  memory source by itself (Before upgrading). The Memory page says what your Bots remember: facts
  about you, like your role and how you like to work, used in every conversation; facts you add or
  ask a Bot to remember reach all your Bots, and one a Bot notices by itself stays with that Bot for
  you to confirm or forget. A Bot's Memory page says a source copies an app's records into that
  Bot's memory, to add only for records it should always have at hand, and its empty state says to
  use Add source. Before, connecting Notion could fill the Memory page with its pages, each waiting
  for review. (#2196)
- **Imported memories read as words, and say where they came from.** A memory source no longer reads
  an app's accounts, users, teams or settings, and nothing is imported as raw JSON any more: each
  record becomes its title and its readable fields, with its own link as Open record. Earlier
  imports are rewritten at the source's next sync, with nothing to do. On the Memory page, each
  imported memory says "Read in by" the Bot and its source, with Turn off or remove this source,
  which opens that Bot's Memory page. (#2123)
- The message box's text is now the size of the conversation's, 16px instead of 14px, and still
  opens two lines tall. At 125% zoom in Safari and OpenBot Desktop, a draft no longer scrolls
  sideways. (#2165)

### Admin

- **Open apps, and giving an app to every Bot.** Admin, Apps has a Giving apps section with one
  switch, Open apps, on by default: "People's connected apps are on for their own Bots, with every
  action. Turn this off to lock apps down." Turning it off asks first, in "Lock apps down?". From
  then on an admin approves each request for an app, one press gives only an app's read-only
  actions, an app that doesn't run on each person's own account is open to Bot owners only once an
  admin opens it, and nothing is given by itself. Bots keep what they have unless "Also take back
  what OpenBot gave Bots while apps were open" is ticked. That takes back each person's connected
  apps on their own Bots and the no-sign-in apps on every Bot. What anybody gave by hand stays.
  Turning the switch back on asks nothing. What an admin sets on one app or one Bot holds either
  way, and an admin's Bot can change the switch through OpenBot settings, behind its approval
  card. Each app's page also has an Every Bot row: its switch gives the app to every Bot in the
  organization, Bots made later too ("Every Bot in this organization can use it, Bots made later
  too."). Turning it off takes back only what it gave. Where each person connects their own account,
  every Bot uses the account of whoever is asking. A Bot's card shown to somebody who doesn't own
  the Bot reads "This Bot hasn't been given Gmail. Its owner can give it, or an admin.", and "Only
  an admin can give it." only where an admin kept the app to admins. The personal edition is always
  open and has neither switch. (#2160, #2163)
- **An app that lists its tools only once someone signs in.** Some apps' own servers, such as
  Sanity, Fireflies, PostHog and Notion, list their tools only to a person who has signed in. Admin,
  Apps no longer shows such an app in red telling the admin to connect their own account. Its row,
  its page and its page for one Bot say "Sanity lists its tools once someone connects their
  account." Approving a member's request for one no longer needs the admin to connect anything: it
  is approved, and the member's card and the Bot's Apps row say to connect their own account. A
  task waiting on it reads "This needs you: connect your Sanity". Once they connect, the Bot gets the
  app's actions: every action while apps are open, the reads where they're locked down. Removing the
  app ends the wait. An app nobody can connect yet says it can't be connected on this OpenBot yet,
  and why. (#2145)
- **Models per team.** A team's page has a Models row: "Everything the organization allows", or
  the models an owner or an admin ticks for the team from what the organization allows. Someone in
  several teams can run any model one of their teams allows, a team's list also holds the people
  of the teams under it, and it is always within the organization's allowlist. Admins and owners
  are held to their teams' lists too; everybody else only reads the row. The model picker offers
  each person only what they may run, and a Bot on a model their teams leave out is refused before
  it runs, routines included, saying "…which your team's models don't include. Ask an admin to
  change your team's models." A model on a team's list that the organization no longer allows
  shows greyed, saying why, and comes off on save. Providers names the teams that have their own
  list, each linking to its team. (#2084, #2086)
- In Activity, a run refused for its model reads Blocked, with a line naming the model and saying
  it "isn't on" a team's list or "isn't one the organization allows"; it read as Allowed. A change
  to a team's models says its models before and after by name, and every team event names its
  team. Usage counts "refused" runs and says "set in OpenBot". Providers' Allowed models, Usage,
  In conversations and both models dialogs name each model as the provider lists it (such as
  GPT-4.1 Mini), not by its id. Deleting a team no longer flashes "Couldn't find that team." (#2086)
- **Providers changes, disconnects and connects the organization's AI.** It showed Connected with
  no way to change it, and on OpenBot Cloud it could show an admin's own plan as the organization's.
  It now lists the organization's connections, each opening its own page with Make default, Change
  and a new Disconnect, which stops the organization's Bots using it and revokes its key while keeping the
  keys of other connections for a later switch. Where whoever runs OpenBot sets the provider, the
  row says so and opens nothing. Activity names the disconnect.
- **The model allowlist says what it does.** In conversations says "Every listed model" until the
  allowlist narrows anything, and Only allowed models says what each state does. On OpenBot Cloud
  with no organization AI, it says each person picks from their own AI's models.
- **Managed updates after turning management off with Helm.** `management.enabled=false` removes
  the agent the chart installed along with OpenBot's own release. Managed updates now says so, with
  no `helm uninstall openbot-agent` command (there is no such release to uninstall), and Disconnect
  finishes at once. Before, Disconnect was refused for up to five minutes. An agent installed as its
  own release still shows the uninstall command.
- People, Remove says the person keeps their account and any other organization they're in. It no
  longer promises an organization of their own (Before upgrading).
- **An admin gives a Bot an app from its card in one press.** Asked for Notion, a Bot drew a card
  that told its admin "Only an admin can give it", and Give it answered "Notion has no tools to give
  yet". An app that has listed none of its tools yet is asked again once you've signed in, and the
  press stopped before your sign-in. The card's Connect and give it to now adds the app where nobody
  has, opens your sign-in, and gives the app to the Bot once you're in, with every action while apps
  are open. On OpenBot Cloud that is the admin of their own organization. A card or
  a Bot's Apps row shown to an admin says what is missing, never to ask an admin. Where the press
  still can't go on, the card says "Couldn't get Notion ready for this Bot. Try again in a moment."
- When an admin asks a Bot for an app it can't use yet, the Bot names the step the admin's own app
  card offers, such as Give it to or Set it up. It used to tell them to ask an administrator, even
  when they were the organization's only one.
- **A Bot that needs more of an app it holds puts up that app's card.** Asked to recolour events, a
  Bot that could only read Google Calendar said an admin could give it more, and the admin had to
  find the Bot's settings and tick the actions by name. The card now says what the Bot can't do yet.
  An admin, or the Bot's owner where they may give it, gives exactly those actions in one press, and
  the conversation carries on. Anybody else is told its owner can give it that. Where apps are
  locked down, or an admin kept the app to admins, they press Request access, and the admin's
  Requests list names the actions asked for. (#2175)
- **Delete the saved logins nobody may use.** Admin, Permissions has Saved logins nobody may use,
  under the Password manager switch. Delete counts them first, then asks with the numbers: those of
  people Password manager is off for, and those of people no longer in the organization, with their
  passwords, which can't be undone. Somebody a team or directory group turns the switch back on for
  keeps their logins. The row then says how many it deleted of each, and Activity records it.
  (#2166, #2173)
- The Password manager switch says what it does: "People may save logins, and sign a Bot in with a
  login they saved." Turning it off counts the logins saved or used, no longer sign-ins people typed
  or took over. With it off, a Bot working on its own no longer asks a person for a login. With
  saved logins turned off, the Vault still lists your logins, each with its delete button, under
  "Saved logins are off. An admin turned them off. These logins won't be offered or used. You can
  delete them." It used to show only that they were off. The form where you type a login for a
  Bot's browser lets your own password manager fill it. (#2166)
- Opening the audit log's Bot, Person, App, Tool or Rule filter while its choices couldn't load no
  longer takes the page down to "Something went wrong". The menu says "Couldn't load the choices.
  Try again in a moment.", and opening it again tries again. (#2162)
- **A member told only an admin can do something is told who the admins are.** An app's card, a
  Bot's Apps row, an app's page under Connections and Reconnect your apps name the organization's
  owners and admins, by name and email, up to three and then how many more. After Request access,
  Requested says who it was sent to. An admin never sees the list. While apps are open, a sentence
  about a step that is now the member's, or the Bot owner's, names nobody. (#2175)
- **Add custom MCP, on Connections and on Admin, Apps.** Adding an MCP server by its address was only
  on Connections, and admins looked for it under Admin, Apps. Both now have Add custom MCP (it was
  Add server), which opens the same form. From Admin, Back and Cancel return to Apps, and a server
  added there is listed under Connected. A server added by its address is added for everyone in the
  organization. Where apps are locked down, only an owner or admin sees it on Connections, and
  anybody else who opens the form reads "Only an admin can add a server, because it's added for
  everyone in the organization. Ask an admin to add it." While they're open, a member sees it too,
  with no Key field, because a key typed there would be every Bot's. Admin, Apps offers it only to an
  owner or admin, and the personal edition to its one person. (#2126, #2175)
- Admin, Apps: the MCP servers section is now Connectors, and its switches say what each app can do.
  While Only approved connectors is off, every app can be used and its switch can't be changed.
  Turning it on starts with your added apps approved, an app an admin adds is approved in the same
  press, and turning one app off no longer takes the others off the list with it.
- **Only an owner removes another owner.** An admin could remove a co-owner, though they couldn't
  change one's role. That is now refused with "Only an owner of this organization can remove
  another owner." The last owner still can't be removed. In Organization settings, Members offers
  Remove on an owner's row only to an owner.
- **On a hosted OpenBot, a role changed under People stays changed.** The switch now reaches the
  sign-in of OpenBot by CopilotKit first, so the next sign-in no longer puts the old role back. If
  that change is refused, nothing changes here. When the last owner is demoted or removed there,
  ownership passes to the admin here who joined first. With no admin here to take it, a demoted
  last owner stays owner, and an organization left with no owner makes the next admin the sign-in
  confirms its owner.
- **Find any app from Connections, in the team edition too.** Connections listed only the apps
  already added, its search filtered only those, and the wider directory was reachable only through
  Admin, then Apps, then More apps. Connections now has Browse apps, and its search asks the
  directory, showing apps nobody has added under Connect an app. An owner or admin of the
  organization, which on OpenBot Cloud is usually you, adds the app and connects their own account
  in one press (a sign-in, a key form, or nothing for an app with no account), from Connections and
  from Admin's Browse apps alike. While apps are open, a member's press does the same, and
  Connections also shows tiles for OpenBot's own apps that connect in one press. Where apps are
  locked down, a member's press asks an admin to add it, and the request reads "Add Slack for
  everyone" in the admin's requests (#2175). An owner or admin also turns an app off for
  everyone from its own page under Connections, with "On for everyone", so adding and removing
  never need Admin. A member isn't shown it.

### Organizations and teams

- **Invite says when a seat is needed.** On OpenBot Cloud's per-member plan, inviting someone when
  every paid seat is taken says "Each member is $5 a month. Add a seat to invite someone.", and an
  owner or an admin gets Add a seat in place of Invite. Back from adding it, the Invite dialog opens
  again with the address and role as they were. Before, it said "That couldn't be done just now.
  Try again." every time. (#2133, #2135)
- When you're removed from the organization you're working in, OpenBot moves you to one you're
  still in and says so in a bar: "You're no longer a member of" the organization, and which one
  you're now working in. Before, its pages said "Couldn't find that organization." and nothing you
  could act on. (#2111)
- **Activity records team changes and an organization's deletion**: Create a team, Change a team,
  Delete a team, Add a person to a team, Change a person's role in a team, Remove a person from a
  team, and Delete an organization. Team changes your company directory or a company sign-in's
  groups make are recorded too, by "Directory sync" or "SSO sync".
- **Every list of people pages and searches, as People does.** Organization settings' Members and
  Invitations, the Teams list and a team's people show a page at a time with Show more, and a
  search box above them that asks the server: Members and a team's people by name or address,
  Invitations by address, Teams by name. "sar" finds Sarah, Sara and Sarita anywhere in the name or
  address, whatever the case, and a search that finds nobody says No matches. They used to read
  every page before drawing anything. A team's people, and its count, no longer include anybody
  removed from the organization; restored, they are back. (#2096, #2099)
- **People are picked from the organization only.** Adding somebody to a group conversation, and
  choosing who a Bot is published to, find members of the organization as you type, as Add person on
  a team does. The email box and the comma-separated addresses are gone, and nobody outside the
  organization is ever found or shown. Inviting somebody new is still a plain email box. (#2099)

### API

- **Every answer carries `X-Request-Id`, and the server logs each failed request by it.** The spec
  says so on every response (`RequestId`), and the addresses outside /api/v2, the chat runtime
  among them, carry it too. A problem's `requestId` is the same id. Each answer of 400 or more is
  one line in the server's log, `api-request-failed`, with the id, the method, the path and the
  status, never a query string, a body or a credential, so a failure an app reports can be found.
- **Anybody signed in searches the app directory, and asks for an app with no Bot named.**
  `listAppDirectory` answers the wider directory (`source=directory`) to every member, not only to
  an admin. Only an admin adds from it where apps are locked down (below). `createAppAccessRequest` takes `botId` as optional: left out,
  the request is to add an app nobody has added yet, for everyone, its `kind` is `enable` and its
  `botId` is null. `appId` is then the directory entry's slug.
- **TrustedRouter as an AI connection, and the AI provider in answers can gain values.**
  `replaceAiConnection` and `replacePersonalAiConnection` take `provider: trustedrouter` with
  `login: endpoint`, an address and a key, like `unbiased`. In answers, the provider is now declared
  open (`x-extensible-enum`, `AiConnectionProviderAnswer`): the organization's and a person's AI
  connection, a person's `signIns`, and a sign-in. A script that reads one should show a provider it
  doesn't know by its id rather than fail. A request still names one of the closed
  `AiConnectionProvider` list.
- **A person's own AI connection.** `getPersonalAiConnection`, `replacePersonalAiConnection` and
  `deletePersonalAiConnection` under `people/{personId}/ai-connection`, own only, on the new scopes
  `personal-ai-connection:read` and `personal-ai-connection:write`. The answer says which AI the
  person's runs use (`personal`, `organization` or none), whether one is required, whether they can
  set their own, and which provider sign-ins the server runs (`signIns`).
  `startPersonalAiSignIn`, `getPersonalAiSignIn` and `finishPersonalAiSignIn` run those sign-ins:
  `finish` says whether one finishes by polling or with a code, and `method` (`browser`, the
  default, or `device`) chooses ChatGPT's. `replacePersonalAiConnection` takes `login: plan`
  (openai, anthropic) and `login: oauth` (google, xai) once that sign-in is approved.
  `startPersonalAiSignIn` also takes an optional `loopbackPort` (1024 to 65535): for Claude, the
  server then sends the browser to `http://localhost:{loopbackPort}/callback`, where OpenBot Desktop
  listens, instead of Claude's page with a code to copy. Every other provider ignores it.
- **Several AI connections at once.** One per provider, for the organization (admin only) and for a
  person (own only, where `available` is true), on the existing scopes. `listAiConnections`,
  `connectAiConnection`, `removeAiConnection` and `makeAiConnectionDefault` under `ai-connections`,
  and `listPersonalAiConnections`, `connectPersonalAiConnection`, `removePersonalAiConnection` and
  `makePersonalAiConnectionDefault` under `people/{personId}/ai-connections`. A connection's id is
  its provider's, unique within its list only. Connecting a provider that already has a connection
  replaces it and keeps its id; the first connection is the default, a later one isn't. The server
  moves the default only when a removal leaves exactly one connection; removing the default with
  more left leaves none until one is made default. `makeAiConnectionDefault` refuses a connection
  that can't run now with 409 `AI_CONNECTION_NOT_READY`, and an unknown id is 404
  `AI_CONNECTION_NOT_FOUND`. Where whoever runs OpenBot sets the provider, the list holds that one
  connection and connecting or removing one is 409 `AI_CONNECTION_FIXED`. `startAiSignIn`,
  `getAiSignIn` and `finishAiSignIn` under `ai-connection-sign-ins` sign the organization in to a
  provider the way a person's sign-in does, on OpenBot Cloud and the personal edition; where
  whoever runs OpenBot sets the provider, and on the OpenBot that OpenBot Desktop runs, they answer
  409 `AI_CONNECTION_FIXED`. Only the admin who started a sign-in reads or finishes it. The
  single-connection operations keep their meaning and describe the default: replacing it makes the
  connection saved the default and keeps a default of another provider beside it, the
  organization's disconnect leaves the others connected (the one left becomes the default where
  exactly one is left), and a person's removes all of theirs. A run whose picked connection can't
  run, or that has no pick and no default, is refused before it starts with `AI_CONNECTION_STOPPED`
  and kept as a refused turn, and on OpenBot Cloud it spends no free run; a default connection that
  can't run still fails the run as before. `ModelCatalogue` gains `connections` (each connection's
  own models, `owner`, `source`, `isDefault`, `ready` and `problem`), `ModelChoice` gains
  `connection` and `stopped`, `ModelChoiceInput` gains `connection`, and a Bot's `defaultModel`
  input gains `source`. Each change is on the trail (`ai_connection.default_changed`,
  `ai_connection.signed_in` and their personal twins). All optional: an older client sends and
  reads what it did. (#2069)
- **Disconnect the organization's AI.** `deleteAiConnection`
  (`DELETE /api/v2/organizations/{organizationId}/ai-connection`), admin only, refused with
  `AI_CONNECTION_FIXED` where whoever runs OpenBot sets the provider, and recorded on the trail.
- **Share an admin's sign-in as the organization's AI.** On OpenBot Cloud `replaceAiConnection`
  takes `login: plan` or `oauth` from an admin who signed in to that provider through OpenBot, and
  `AiConnection` carries `sharedSignIn`: whose sign-in it is and whether it still works.
- **The terms a person agrees to.** `getServiceTerms` and `acceptServiceTerms` under
  `people/{personId}/terms`, own only. Agreeing to a version that isn't current is refused with
  `SERVICE_TERMS_CHANGED`, and agreeing where there are no terms with `SERVICE_TERMS_NONE`. A
  self-hosted OpenBot has none: `current` is null and `acceptanceNeeded` false.
- **Moving to OpenBot Cloud.** On the person's own computer, `getExportEstimate`, `createExport`,
  `getExport`, `deleteExport` and `downloadExportPart` (resumable with `Range`), on `exports:read`
  and `exports:write`. On OpenBot Cloud only, `createImport`, `listImports`, `getImport`,
  `uploadImportPart`, `applyImport` and `getImportVerification`, on `imports:read` and
  `imports:write`: a per-import key a model key is sealed to, parts in any order, applied in the
  background, and a verification that counts what arrived by kind, files by bytes. A busy move
  answers 429 `RATE_LIMITED`. An app connected with a key moves connected: `recipientKey` also seals
  app keys, with or without `includeModelKeys`, and `ExportEstimate`, `Export`, `Import` and
  `ImportVerification` carry `carried` (`CarriedApp`), the apps that come across connected.
  `ReconnectApp.reason` says why one still needs connecting. Sign-in connections stay on
  `reconnect` (#2138).
- **A hosted OpenBot's sign-out and invitations.** `GET /api/auth/hosted/sign-out` ends the browser's
  OpenBot session and its OpenBot by CopilotKit session, and the hosted authorization server
  metadata names it as `end_session_endpoint`. `GET /api/auth/hosted/sign-in` takes
  `invitationTicket` and `organizationId`, and `invitationSignUp=true` (only with a ticket) for an
  invited address with no account yet, which then signs up with the invitation. (#2187)
- **The setup checklist on OpenBot Cloud.** `getSetupChecklist`'s model row there is the reader's:
  ready when the AI their runs use, their own or else the organization's, can answer. The response
  is unchanged. (#2185)
- **A computer's saved copies, and restoring one.** `getWorkspaceSnapshots` lists the copies of the
  computer a Bot runs on, newest first, with the latest restore, `available` (false where this
  OpenBot keeps none) and `canRestore`. `restoreComputer` starts a restore from one (202), with an
  `Idempotency-Key`; one runs at a time per computer (409 `COMPUTER_RESTORE_RUNNING`). An admin may
  name another person's computer with `computer`. A Bot's action on a computer being restored is
  answered 503 `COMPUTER_RESTORING`, worth retrying. Both are recorded on the trail.
- **Which models a team's people may run.** `getTeamModels`, `replaceTeamModels` and
  `deleteTeamModels` under `teams/{teamId}/models`. Any member reads a team's list; only an owner or
  an admin sets or clears it, as provider/model names the organization's catalogue offers (400
  naming a model it doesn't, 403 for anyone else). A person in teams with lists, or under a parent
  team with one, runs only a model one of those lists names, within what the organization allows;
  a team with no list sets nothing, and admins are held to it too. `getModelCatalogue` is narrowed
  for the caller the same way, and a change is recorded on the trail as `team.models_changed`. A
  model a person or a Bot's default chose that their teams don't allow is refused before the run
  with `MODEL_NOT_ALLOWED`, saying their team's models leave it out, in routines and other turns
  nobody started from the browser too, never swapped for another. (#2084)
- **The model catalogue offers only what can run.** With Only allowed models on, the
  organization's default model is offered only when it is on the list; otherwise the default is
  the newest allowed model. Before, it was offered and every run on it was refused. A model a
  person or a Bot chose that the organization's allowlist leaves out is refused before the run
  too, never swapped for the default.
- **Refused turns stay in the conversation.** `listRefusedTurns`
  (`conversations/{conversationId}/refused-turns`) lists, newest first, the caller's own turns
  refused before they ran: a model they may not run (`MODEL_NOT_ALLOWED`), a permission they lack
  (`CAPABILITY_REQUIRED`), no plan (`PLAN_REQUIRED`), or an AI connection that can't run or no
  default to run on (`AI_CONNECTION_STOPPED`). Each has the message it was for (the person's, or
  what a routine or a task asked), who started it (`initiator`), where it came in the thread
  (`afterMessageId`) and the refusal's code and words; `botId` narrows it to one Bot. Nothing of a
  refused turn reaches the thread itself. (#2084)
- **Search invitations, teams and a team's people.** `listOrganizationInvitations`, `listTeams`
  and `listTeamMembers` take an optional `search`, which narrows each list to the invitations
  whose address holds it, the teams whose name holds it, or the people whose name or address holds
  it, ignoring case. Each finds only that organization's own, and a cursor belongs to the search
  that made it. A team's people, and its `memberCount`, leave out anybody removed from the
  organization until they are restored.
- The model catalogue's `exposure` and its description say an empty allowlist means every model.
- `ManagementEnrollment` carries `agentRemovedWithChart`, true only while OpenBot is connected
  through the agent its own chart installed after the chart turned management off. Optional, and
  absent in every other state.
- The introduction and the descriptions of `createOrganization`, `revokePersonAccess` and
  `restorePersonAccess` no longer say everybody has an organization of their own.
- **A free allowance of runs on an organization's plan.** `OrganizationPlan.status` can be `free`:
  the organization isn't on the plan and the person reading has free runs left. `none` still means
  a card is needed. `freeRunsUsedPercent` (0 to 100) says how much of the reading person's own
  allowance is used, while a plan is required and the organization is neither `active` nor
  `trialing`. `freeRunsAllowance`, the allowance's size, is sent only once it is used up. Both are
  optional. 402 `PLAN_REQUIRED` is now declared on every operation that starts a run: `runRoutine`,
  `runCheckIn`, `startCheckInItem`, `workOnCheckInItem`, `runGoal`, `startVoiceCall` and
  `retryTask`, besides `sendConversationMessage`. The plan's descriptions no longer say 30-day trial.
- **Inviting into an organization that pays for each member.** `createOrganizationInvitation` can
  answer 402 `SEAT_REQUIRED` when every seat the organization paid for is taken. The problem
  carries `addSeatUrl`, where an owner or an admin adds a seat in the browser; nothing is invited.
  `addSeatUrl` is an optional problem property.
- **Open or lock down an organization's apps.** `getAppsSetting` and `updateAppsSetting`
  (`/api/v2/organizations/{organizationId}/settings/apps`) read and set `lockedDown`, false by
  default. Every member reads it and only an admin changes it. `takeBackWhatOpenGave: true` sent with
  `lockedDown: true` also takes back what OpenBot gave by itself while apps were open. The switch is
  not in the organization's settings answer, so a client that reads that answer strictly is
  unaffected. `updateApp` takes `everyBot`, and every app answers it: true gives the app to every
  Bot, Bots made later included; false takes back what that gave, and is refused (403) for Routines
  and OpenBot settings. While apps are open, `giveBotApp`, `approveBotApp` and
  `approveAppAccessRequest` with no actions named give every action of the app, and
  `ownerGrants: null` means open to Bot owners for every app. (#2160, #2163)
- **While apps are open, any member adds an app, and a shared account needs no approval.** Any
  member adds an app with `createApp`, from the catalogue, the directory or by address, recorded in
  their name. A member is still refused an add that carries a `token`, one whose server needs a key,
  one that needs what only an admin can enter, and one Only approved connectors leaves out
  (`APP_NOT_APPROVED`); a member's add never approves anything. A Bot's owner may `approveBotApp`
  on their own Bot, as their own grant. `shared_not_approved` and `needsApproval` happen only where
  apps are locked down, except for a run steered by outside input. (#2174, #2175)
- **An app offered as a sign-in can still be added with its key.** In `listAppDirectory`, an entry
  offered as a sign-in in place of its key carries `keyVersion`: the app it was added as with its
  key (or null), its title once added, and how many actions it offers. `createApp` from the
  directory takes `connectsWith: key`, which adds that key version as an app of its own. It is
  refused (400) for a catalogue entry and for an app with no key. (#2120)
- **Give a Bot exactly the actions a task needs.** `getBotApp` takes `actions` (written
  `<app id>/<action name>`, up to 50): a Bot that holds the app but not all of them reads
  `not_granted`, or `owner_grantable` where the caller may give them, with `requestKind: grant`. An
  action the app doesn't offer is left out. `approveBotApp` and `giveBotApp` take an optional body,
  `{ actions }`, and give exactly those, also to a Bot that already holds some of the app; an action
  the app doesn't offer is refused with `VALIDATION_ERROR`. `createAppAccessRequest` takes `actions`
  (with `botId`), and asking again while it waits adds the new ones. `AppAccessRequest` now always
  carries `actions`, empty for a request that names none, and approving a request without `actions`
  gives the ones it names. (#2127)
- **Count and delete the saved logins nobody may use.** `getUnusableSavedLogins`
  (`GET /api/v2/organizations/{organizationId}/saved-logins/unusable`) counts what a purge would
  delete now, as `switchedOff` and `removed`, and deletes nothing. `purgeSavedLogins`
  (`POST .../saved-logins/purge`, no body, `Idempotency-Key`) deletes them and answers `deleted`
  with the same two counts. Admin only (403 `AdminOnly`); the personal edition answers 404. On the
  existing `saved-logins:read` and `saved-logins:write` scopes. (#2166)
- **Move Bots between a person's organizations.** On OpenBot Cloud `createImport` takes
  `fromOrganizationId`, another organization the caller is in: OpenBot packs up what they have
  there, imports it with the same verification as a move from a computer, and removes it there only
  once the check matches. `Import.fromOrganizationId` echoes it. Each organization in the caller's
  list carries `canMoveIn`, and `createImport` answers 403 `MOVE_NOT_ALLOWED` where the organization
  doesn't let the caller use Bots. All additive. (#2132)
- `OrganizationPlan.copilotKitEmployee` (optional) is true while a plan is required and the reading
  person is a CopilotKit employee, by a verified `copilotkit.ai` address. Their own runs are never
  refused for want of a plan. `status` stays the organization's own, except that `none` reads
  `free`. (#2156)
- `updateOrganizationSettings` saves all or nothing: a refused setting leaves every other setting in
  the request unsaved, where the ones before it used to be saved. `context` is refused as read-only.
- Twenty operations (notifications, team grants, app errors, management enrollment) now take the
  scope the spec names, and still take the one they needed before. The seven notification scopes
  (`devices:read`, `devices:write`, `destinations:read`, `destinations:write`, `deliveries:read`,
  `notification-settings:read`, `notification-settings:write`) can now be asked for.
- **A page that asks for a passkey in a Bot's computer is named.** `ComputerChallenge.kind` and
  `ComputerControlRequest.source` gain `passkey`, and `ComputerControlRequest.passkey` (optional)
  names the site that asked (`host`) and when (`askedAt`). Both enums are now declared open
  (`x-extensible-enum`), so a client should show a value it doesn't know rather than fail. Nothing
  a client sends changes. (#2147)
- **A Bot's screen viewer can ask for frames at the size it draws them.** On the screen socket,
  `ScreenHello.viewSize` says the computer takes a size, and `ScreenViewSize`
  (`{"type":"view-size","width","height"}`, in the viewer's device pixels) asks for frames that
  large, up to twice the screen. A viewer that is only watching may send it too. `ScreenFrame`'s
  `width` and `height` stay the screen's own size, which clicks are measured in. A viewer that sends
  nothing gets frames as before. (#2150)

### Kubernetes

- **Computers are replaced when they can no longer work.** In sandbox mode both of a computer's
  probes ask `/health/working`, which starts a shell in the workspace and checks every Bot's folder,
  the home folder and the browser are there; a new liveness probe restarts a broken computer from
  its image within about a minute, keeping its volumes. When a call to a computer fails, the server
  asks the same question and replaces a broken one at once, then sends the call once more. Before, a
  computer wiped from inside stayed Ready and failed every command until its next suspend.
- **`computers.sandbox.maxSessionAfter`** (empty, no limit, by default) sets the longest one session
  of a computer runs, used or not. Past it the computer is restarted when no routine, check-in, goal
  or recent action is using it, or at the latest 30 minutes later; its volumes stay, the trail
  records it, and the Bot's next action on it is told so.
- **`computers.dnsPolicy` and `computers.dnsConfig`** pass a computer's name resolution through as
  written, checked at install.
- **`config.googleModelSignIn`** (with `secrets.googleModelOAuthClientSecret`) lets people sign in to
  Google for their own AI through a Google web client. Off with an empty `clientId`.
- **`abuseWatch`** (off) watches each computer for CPU pinned at its limit and lookups its resolver
  refused, as gauges on the internal `/metrics`, and can suspend the one computer a crypto-mining
  finding traces to. With it on, `/metrics` also says, for each flagged computer over the last 10
  minutes, why its connections were blocked and the destination blocked most, which list its refused
  lookups were on and the name refused most, and whose it is (`openbot_computer_owner`, with the
  organization's name and the owner's email) while anything is flagged.
- **`computers.sandbox.snapshots`** (off) keeps a daily copy of each computer's two volumes as CSI
  VolumeSnapshots, the newest `keepDaily` (7), and lets people restore one (above). It needs the
  snapshot controller and its CRDs in the cluster (on EKS, the `snapshot-controller` add-on) and a
  VolumeSnapshotClass of the volumes' CSI driver named `className` (`openbot-workspace`). Without
  them the server logs `computer-snapshots-unavailable` once and keeps no copies. The
  openbot-agent chart's `openbot-deployer` holds the VolumeSnapshot rights the server's Role
  grants, so a managed upgrade that turns copies on no longer fails at that Role with "attempting
  to grant RBAC permissions not currently held".
- **`config.organizations.ownOrganizations`** (false) gives everybody who signs in an organization of
  their own on the `intelligence-platform` organization authority (Before upgrading). Anything but
  `true` or `false` is refused at install and at start.
- **`config.productAnalytics`** (on) is the product analytics switch (Before upgrading).
- **`config.memory.sourceDefaults`** is now off (it was on): only `true` makes each app a person
  connected a memory source (Before upgrading). Under `--reuse-values` an absent value is off too.
- **`config.cloudAnalytics`** (off) is OpenBot Cloud's own counts for CopilotKit's staff console.
  Leave it off.
- **An upgrade that stops the server first waits for its runs to drain.** Before a backup, the
  management agent (and `bun scripts/update.ts kubernetes`) scales the server to zero and waits for
  its pods to go. That wait ended at the upgrade's own timeout (15 minutes on the management agent),
  so a server whose termination grace period is longer, still draining a long run, had its upgrade
  undone and the agent tried again 30 minutes later, after the server had served nothing meanwhile.
  The wait now lasts the server's own termination grace period plus a minute, and never less than
  that timeout. (#2171)
- **The backup before an upgrade covers every database.** With `database.shards` set, the management
  agent's pre-upgrade backup dumps each further database beside the first (`<id>.shard-<shard>.dump`
  next to `<id>.dump`), all or nothing: if any dump fails or reads back wrong, none of that backup is
  kept, and a name already used is refused before anything is written. Only each database's server,
  port and name are read from the shard list; the backup signs in with its own login. With one
  database it takes the one dump it always did. A new `openbot-database-restore` command in the same
  image puts every database of a backup back into empty databases, then gives back every privilege
  OpenBot's migrations grant its two roles, which a restore used to leave out, so the server could
  read nothing until somebody granted them by hand.
- **`database.shards`** (off) spreads organizations over more PostgreSQL databases. Name a Secret
  (`database.shards.existingSecret`) whose key (`shards`) holds a JSON list of each further
  database's id and address. The database above stays the global one and the first shard, the
  server migrates every one as it starts, and `database.shards.placement` (`fewest-organizations`,
  or `shard:<id>`) chooses where a new organization goes. One database that can't be reached stops
  only its own organizations, which see "This organization is unavailable right now." within about
  a second and a half. With none set, nothing changes. Compose takes `OPENBOT_SHARDS` and
  `OPENBOT_SHARD_PLACEMENT`.
- **A long answer outlives a server going away.** When a server stops for a rollout or a scale-down,
  a Bot's answer still going past `server.shutdown.drainSeconds` is ended with what it said kept, and
  the conversation shows "The Bot stopped part way because OpenBot restarted. Ask the Bot to carry
  on." with Carry on. Before, it was stopped as if you had pressed Stop, with no notice.

### Smaller changes

- **A call booked inside OpenBot says which screen it came from.** The OpenBot for Business
  calendar, in the app and in OpenBot Desktop, now adds `utm_content` to the `utm_source` and
  `utm_medium` it already carried: the account menu, the home page, an Admin page, a Bot's computer
  line, the self-hosting bar, OpenBot Cloud's sign-in screen, onboarding, or Desktop's first screen
  or Move to Cloud. Calendly keeps it on the booking. Desktop's setup window didn't listen for a
  booking before; it now counts its booker opened and a call booked in it, by place and nothing
  else, while you share usage data ([desktop/TELEMETRY.md](desktop/TELEMETRY.md)).
- **A sharper look, at the same sizes.** Corners come from one 8px radius, cards are flat with a
  hairline border you can see in both themes, and shadows show only on what floats: menus and
  popovers, then dialogs and sheets over the app. The grays are slate, a quiet blue-gray in dark,
  with CopilotKit's lavender kept for the focus ring and the selected sidebar row. The message box
  glows while you type in it. On Home, OpenBot's orb sits behind the message box as a pale field
  with rings of dots that brighten as you type, and the page rises in on the first Home of a visit.
  Nothing moves when your system asks for less motion. Skins keep their own look. OpenBot
  Desktop's setup window and the phone app take the same grays.
- **New icons, the same in every app.** The web app, the browser extension and OpenBot Desktop draw
  their icons from Hugeicons' free set instead of Tabler: rounder, with a slightly lighter line, at
  the same sizes and in the same places. Each icon keeps its meaning, and the skins take them too.
- **Product telemetry says which kind of install sent it.** An event's `environment` was read from
  `NODE_ENV`, which a Compose install and OpenBot Desktop leave empty, so every event said
  `unknown`. It now comes from the build: a release, a release candidate or an internal build says
  `production`; a development server or a local image build says `development`. Nothing else in the
  events changes. `docs/TELEMETRY.md` says how older events are read.
- **A Bot's screen is sharp on a high-resolution display.** On a Retina Mac, the Bot's browser in
  the full-size view looked soft, because the screen showed the page at its own size and the display
  stretched it. The screen now tells the Bot's computer how large it is drawn, and the computer sends
  the page at that size, up to 2560 by 1600. A computer from before this release sends the page as
  it did.
- **An app's Connect card shows once.** A reply that called two tools of an app you haven't
  connected showed the same card twice. It now shows one card per app. When a later reply asks for
  the same app again, its card moves down to that reply.
- The composer's model picker names every model whole. On a phone, OpenBot's own model beside its
  Default tag was cut to "GPT-6…"; a name and its Default tag now wrap together, onto a second line
  only when they don't fit.
- **After a move to OpenBot Cloud you can tell where everything went.** OpenBot Desktop stays on the
  move's screens until you move or keep OpenBot here: coming back to the window from the Dock while
  OpenBot got ready for the move used to show the OpenBot on this computer instead, and the move
  never started. The result names the account and organization the move went into, says where
  OpenBot Cloud is in a browser and opens it there. Settings → Computer names the account the app
  is signed in as. In OpenBot Cloud, a bar says when your moved Bots are in another of your
  organizations than the one you're working in, with a way to switch to it, or to move them into the
  one you're working in (above).
- **Warnings and successes are drawn with the theme's colors.** What waits on a person, or may not go
  as they expect, is the new `--warning` token, and what worked is `--success`, in place of Tailwind's
  amber and green. A skin's `--success` now colors them too, and a theme in `brand.yaml`'s
  `skin.stylesheet` may set `--success`, `--warning` and `--empty-pattern-color`. The light warning
  is a darker amber than before, easier to read on white.
- **No more Agents pages.** A person has Bots and picks their model. `/agents` goes to the Bots (it
  went home), and `/bots/<id>/agents` to the Bot's page. A Bot that runs inside OpenBot has no
  Connection section on Setup and no "Built in"; only a Bot connected at an address shows its Agent
  URL. Connecting your own AG-UI agent stays in New Bot, under Bring your own agent. A model picked
  for a Bot that chooses its own now says the Bot picks its own model, so it doesn't use the one
  you picked.
- A Bot you make no longer has the same avatar colors as the General Assistant or the Personal
  Assistant. One whose colors matched theirs gets other colors.
- **TrustedRouter is an AI provider.** It is listed between Unbiased AI and the custom endpoint
  wherever an AI is chosen: OpenBot Desktop's setup window and Settings; Connect your AI; Settings,
  Providers; and Admin, Providers. TrustedRouter is an OpenAI-compatible gateway in front of many
  providers, so its row asks only for an API key: OpenBot fills in
  `https://api.trustedrouter.com/v1` and the model `anthropic/claude-sonnet-5.5`, which can be
  changed to any name the gateway lists.
- A long name in Organization settings' Members, or a long address in its Invitations, is cut short
  in its own column instead of running under the row's Role and Remove buttons. On a phone, those
  buttons sit on a line under the name.
- **A Bot's answer reads as written after you switch conversations.** Coming back to a conversation
  while its Bot was still answering could draw the answer as scraps of itself, and it stayed that
  way. The answer now reads as OpenBot stored it.
- **A part of the app that didn't download loads again.** After a release replaced the app's files,
  going back to a conversation could leave OpenBot Desktop's window on "Something went wrong!" with
  "Importing a module script failed." The app now loads the page again, once, to get the files
  OpenBot serves now. Failing that, it shows OpenBot's own error screen: what failed, Reload, the
  details to copy into a bug report and, in OpenBot Desktop, its log folder.
- **Connecting an app is one press everywhere.** For an app nobody had turned on yet, a Bot's card
  offered Turn on, and pressing it only swapped in a second Connect. Turning an app on and then
  connecting it are now one step: Connect adds the app and carries straight on. A sign-in opens in a
  new tab, a key app opens its key form, and an app that needs a token, its instance or a sign-in
  client opens that form first. This works on a Bot's card, on Connections, on an app's page under
  Admin, and in Admin's Browse apps, which used to stop at Add with a second Connect after it. An
  admin's card button reads "Connect and give it to" and the Bot's name, where it said Turn on and
  give it to. An added app's page keeps a switch, "On for everyone", to turn it off for everyone,
  where it showed "Enable for this organization" ahead of any Connect. Explore apps says "Not
  connected" where it said "Not added". Where apps are locked down, a member's step is still
  Request access. While they're open, a member's Connect adds the app and connects their own
  account, and the Bot's owner gets Connect and give it to. (#2153, #2175)
- **Apps added by their address work with MCP servers on the newest protocol.** OpenBot talks to a
  server on MCP's 2026-07-28 revision as well as to the 2025 ones, choosing for each server. Adding
  a server that speaks only the newest revision used to be refused as not an MCP server; it is now
  found, open or asking you to sign in.
- **Connecting several apps a Bot asked for carries the task on once.** A Bot that needs several
  apps for one task puts up a card for each. Connecting the first used to send "Notion is ready
  now. Please carry on." by itself, so the Bot moved on and connecting the others told it nothing.
  Now nothing is sent until the last is ready, then one message names them all: "Notion, Slack and
  Fireflies are ready now. Please carry on." While some still wait, Continue under the last ready
  card carries on with what is ready. An app connected with its key on its own page counts too.
  (#2159)
- **A Bot with no search app searches with its own browser.** It opens a search engine (DuckDuckGo
  first, then Bing or Google), reads the results and the pages that answer the question, and tries
  another engine past a cookie wall or a CAPTCHA. It never says an admin has to add a search app.
  It used to answer from what it knew, or say it could open Google "but I'm set up not to". (#2160)
- **Notion connects through Notion's own server.** Notion is offered again in every edition, as
  Notion's own server, which signs you in as yourself. A Bot now searches page text as well as
  titles, sees your private pages, and can make a private page. The directory lists one Notion.
  Pressing it on Connections, in Browse apps, in Admin, on a Bot's card or from a member's request
  adds it and opens Notion's sign-in in the same press. A Notion connected through the directory
  keeps working for the Bots that hold it, and reads "Your Notion connection needs reconnecting."
  with Reconnect. The first sign-in moves each of those Bots onto Notion's own server: with every
  Notion action while apps are open, and where they're locked down, Notion's reads plus its writes
  where the Bot could write before.
- A Bot no longer says an app's tools are ready before the app is connected.
- Connecting an app that asked for a key now takes you to a sign-in where there is one: the maker's
  own, for PostHog, Fireflies and over a hundred others, or else the directory's version of the app
  that signs in through its maker. An app already added with its key keeps working as it is. The key
  is still one press away for whoever may add apps. Browse apps and the sign-in's own app page offer
  "Connect with a key instead", with how many actions the key version has. That press adds the key
  version as an app of its own, named such as "PostHog (key)", and opens its key form. Once it is
  added, the line reads "Also added with a key as PostHog (key)." (#2121)
- The built-in Google Drive, and the key versions of Parallel Search, Exa Search and Firecrawl, are
  no longer offered, in any edition. Find them in the directory or add a server by its address. One
  already added keeps working. Notion is offered again, as Notion's own server (above). The keyless
  Parallel Search, Exa Search and Firecrawl are on for every Bot (Before upgrading): in OpenBot
  Personal in the background, out of every list, and in the team edition in Admin, Apps. There an
  admin can turn one off for good, and turn it on again from Explore apps.
- Signing in to an app's own server works with servers that identify OpenBot by its published
  client document, not only by registration. Where a server offers both, OpenBot Cloud uses its
  document and every other OpenBot registers.
- With thousands of app tools, a Bot finds the right one: Claude uses Anthropic's own tool loading,
  and OpenBot's search finds tools by exact name, by a required word, or within one app.
- GPT-5.4 and later on OpenAI's own API search for tools with OpenAI's own tool search, and keep what
  they found across turns. Anywhere else, OpenBot's own search works as before.
- Claude on Anthropic's own API with a key now reuses cached prompts across a run's steps, which cut
  the cost of a multi-step task by about three quarters in our tests. A gateway or a Claude plan is
  sent what it was before.
- **A Bot asked for an app it doesn't hold puts up that app's card first.** Asked to find a
  Fireflies recording, a Bot that held only Gmail and Slack searched them for Fireflies' emails and
  said it couldn't reach Fireflies, and showed the Fireflies card only when asked why. Any app the
  Bot doesn't hold, including one the person names, now gets its card first, and the Bot no longer
  says it can't reach it.
- **A Bot answers in words.** In a conversation a Bot is no longer offered reactions, so it never
  answers a greeting, a thank-you or an "ok" with only an emoji. Reactions already in a
  conversation still show.
- A request that gets no answer says "Couldn't reach OpenBot. Check your connection and try
  again." instead of the browser's own "Load failed" or "Failed to fetch".
- The terms screen lets a person past only where OpenBot has no terms at all. Any other failed read
  keeps them at the terms. While OpenBot is moving the organization or its database is out of reach,
  it shows "Back in a moment" instead, and goes on by itself.
- A message sent from Slack, Microsoft Teams or a text while its Bot is still answering in that
  conversation now waits for it, for up to about two minutes, instead of failing. If the Bot is
  still busy then, it says "The Bot was still busy in this conversation after about 2 minutes, so
  your message never reached it and nothing was done. Send it again once the Bot has answered."
- **A public Bot is for everyone in your organization, and the words say so.** Sharing, Setup's
  Visibility, New Bot and the Sharing row said everyone on OpenBot could use a public Bot. They now
  name the organization ("Everyone in" it "can find and use it."), and say only you can where you're
  its only member. The Bots an organization starts with are listed under "Included with OpenBot",
  not "Shared with you". On OpenBot Cloud, Isolated says "OpenBot Cloud gives each person one
  computer, not one per Bot." with a link to OpenBot for Business, in Setup, New Bot and Admin.
  (#2130)
- OpenBot for Business, in OpenBot Desktop and the app, lists where it runs first ("Deploy in your
  own VPC on AWS, Azure or GCP, on-prem, or on OpenBot Cloud"), adds deploying custom agents built
  with any agent stack or your own harness, and leads In control with governance and the audit
  trail. (#2137)
- On Routines, the strip lights Routines, and Routines' icon brings its section back after another
  one, such as Bots, was opened there.
- After connecting an app from a Bot's card, a Bot's page or Browse apps, you're back where you
  pressed Connect. The sign-in's tab closes once the app is connected, or, where the browser won't
  close it, goes back to where Connect was pressed. It used to stay on the app's page under Connections.
- **About OpenBot in OpenBot Desktop says where OpenBot runs.** Beside the version, it says OpenBot
  (Self-Contained) or OpenBot Cloud, and on OpenBot Cloud the email you're signed in with. Connected
  to another OpenBot, it names that OpenBot's address and your email there.
- **A Bot on a harness takes its orders from OpenBot only, not from extra fields on a run.** A run's
  sender could add fields the harness's framework obeyed. On the Claude Agent SDK harness: loading
  another saved conversation (`resume`), a model the organization never allowed (`model`,
  `fallback_model`), beta features, and turn and budget limits. On the LangGraph harness:
  `nodeName`, which started the run past the model, so a call left in the thread ran with the
  arguments it carried. On the ADK and Strands harnesses: `injectA2UITool`, which added a tool and
  could take a granted one away. Each harness now ignores them.
- **OpenBot Desktop has Reload.** View → Reload, or Command-R on a Mac (Ctrl+R on Linux), loads
  OpenBot's page again, on OpenBot (Self-Contained) and on OpenBot Cloud. It never reloads the setup
  screens, and while a field holds something you typed, it leaves the page as it is.
- **A Bot's command is no longer refused as "not saved", and the Bot gets what it printed.** Every
  command a Bot runs is checked against its conversation first, and that check read only the saved
  copy, which can trail the conversation on screen by several seconds on a busy day. Every command
  checked too soon was refused with "That unanswered tool call is not saved in this conversation":
  its card said Didn't run, and the Bot told its person it had no command access. The server now
  keeps each command as the Bot's run streams it, so the check passes at once, on any server, however
  far the saved copy trails. A command the stream doesn't hold as sent is still checked against the
  saved copy, for up to 20 seconds, and the server's log says when it waited
  (`computer-step-call-saved-late`). One that still can't be confirmed tells the Bot that nothing was
  done and that it can try again, rather than reading as a computer it can't reach.
- A command, a click or any other change a Bot makes on a computer that is still starting waits for
  it, up to three minutes, as the Bot's other computer calls already did. Its card used to say the
  computer was starting, and the Bot was told to try again.
- Activity no longer says "Ran … Exit 0" about a command that didn't run. It says Didn't run, with
  why, as the command's card in the conversation does.
- **A model that goes quiet while it works no longer has its answer cut off.** OpenBot's model
  gateway closed an answer that sent nothing for 10 seconds, so a model that thought for longer
  before its next words (a large prompt, a long think) ended the turn with a raw `ECONNRESET` error.
  The gateway now keeps the answer open for as long as the model works.
- **A turn whose connection is cut says the Bot stopped, and offers Carry on.** The fetch's own
  words (`ECONNRESET: The socket connection was closed unexpectedly…`) are never shown. The turn
  reads "The Bot stopped before it finished because OpenBot's backend stopped answering. What it
  saved is shown here." with Carry on, and a built-in Bot whose model connection drops names the
  provider: "The connection to Anthropic dropped. Ask the Bot to carry on." A turn that offers
  Carry on keeps its message sent, so nothing is put back in the box to send again.
- **A Bot on a Claude plan ends its Claude Code process when each run ends**, including a run that
  was stopped, stopped twice, or whose request closed. Before, such a run could leave one running,
  about 0.1 GiB each, until the machine running it ran out of memory and OpenBot stopped mid-task.
- A Bot's step waits up to three minutes for its computer to start, up from 45 seconds, in a
  conversation, a task and a routine alike. A computer that took a minute and a half to come up used
  to answer the step "The computer is still starting", and a task's next step then read "Not done. A
  step before it didn't work." The Computer panel keeps saying the computer is starting for as long
  as the step waits.
- **A reopened conversation keeps its history in order.** A conversation moved to OpenBot Cloud and
  carried on there could open with its last turns under its first one, when the history arrived
  slower than usual. The stored history lists a Bot's thinking with the turn that sent it back, and
  a piece listed out of place no longer decides where the rest goes.
- The memory sweep asks Intelligence whether memory is available only when it has something to
  mirror, and waits longer after each failed answer (up to 30 minutes), so an organization whose
  entitlement never becomes ready is no longer asked every minute on every replica.
- Admin asks for managed updates only where they can apply, in the organization `default` of an
  OpenBot a company runs itself, and the page names an empty icon, so a browser no longer asks for
  `/favicon.ico`. On OpenBot Cloud, every Admin page used to log two failed requests. Nothing on
  screen changes. (#2186)

## 1.1.3

**Before upgrading.**

- **Migrations run at start: fourteen, and none removes anything.** The database moves from
  `0137_ai_connections`, where 1.1.2 left it, to `0151_sign_up_switch`. A 1.1.2 server
  works against the new schema, so 1.1.2 upgrades with its servers rolling one by one, with no
  downtime, and goes back to 1.1.2 the same way.
  - `0138_management_enrollment` keeps the connection to managed updates (below).
  - `0139_organization_intelligence` binds each organization to its own Intelligence organization,
    project and key.
  - `0140_hosted_organization_authority` records who each person is at a hosted OpenBot's
    organization authority.
  - `0141_person_spaces_per_organization` keeps a person's own Learning space under one id in every
    organization.
  - `0142_deployment_audit_events` adds the installation's own audit trail.
  - `0143_crossorg_data` gives what crossed organizations its organization: the phones registered
    for push, a person's preferences and onboarding, and calls to the vendor accounts the deployment
    shares.
  - `0144_crossorg_data_keys` and `0147_member_search_indexes` build their indexes concurrently,
    outside a transaction, so writes go on while they build.
  - `0145_retired_tables_recopy` copies into their new homes the rows an older replica wrote to the
    fourteen tables `0096_data_model_copy` folded, after that copy ran, and stops the start if any
    of them cannot arrive. Nothing is dropped.
  - `0146_pg_trgm` creates PostgreSQL's `pg_trgm` extension, for member search. It is a trusted
    extension, so the role that owns OpenBot's database creates it without a superuser.
  - `0148_recorder_capture_passes` keeps the passes that let a Recorder's socket through the
    gateway relay.
  - `0149_bot_default_model` keeps a Bot's default model, and the default each conversation started
    with (below).
  - `0150_management_auto_connect` keeps how managed updates connected, whether an admin turned them
    off, the install's own id, its maintenance window, whether upgrades are set up, and which refusal
    the last error was.
  - `0151_sign_up_switch` keeps whether a hosted OpenBot takes new people.
- **An `openbot-agent` release that runs your upgrades needs `managedUpgrades=true`.** The chart
  now runs upgrades, and installs Flux beside the agent, only with it set (it is `false` by
  default). A release installed from 1.1.2's chart and upgraded without it stays connected and
  reporting, but its Flux controllers are removed and it upgrades nothing. See
  [docs/managed-upgrades.md](docs/managed-upgrades.md).
- **`OPENBOT_MULTIPLE_ORGANIZATIONS` is no longer read: `OPENBOT_ORGANIZATION_AUTHORITY` says
  how many organizations an OpenBot holds.** A self-hosted OpenBot that held more than one with
  `OPENBOT_MULTIPLE_ORGANIZATIONS=true` sets `OPENBOT_ORGANIZATION_AUTHORITY=intelligence-platform`
  and `INTELLIGENCE_PLATFORM_TOKEN` (or `INTELLIGENCE_PLATFORM_TOKEN_FILE`), the platform service
  token its Intelligence was given, before upgrading. At the first start each organization it held
  other than `default` is given an Intelligence organization of its own and starts fresh there:
  its earlier conversation history, Learning and memory stay with `default` and aren't moved,
  while its members, Bots and settings are kept. Left as it was, or with the old setting removed
  and no authority named, it refuses to start before migrating, naming the organizations and what
  to set: on `local` their Bots could not answer. An OpenBot that only ever held one organization
  changes nothing, and keeps it. See [configuration](docs/configuration.md#general-variables).
- **Deprecated.** Each still works, answers with `Deprecation` and `Sunset` headers, and is
  removed no earlier than its sunset, and only once nothing uses it.
  - `PATCH /api/v2/organizations/{organizationId}/people/{personId} body role`: Sunset 2028-05-19.
    Change a member's role with `PATCH /api/v2/organizations/{organizationId}/members/{personId}`
    (`updateOrganizationMember`) instead.

### API

- **Delete an organization.** `DELETE /api/v2/organizations/{organizationId}/profile`
  (`deleteOrganization`) deletes an organization and what is in it, for an owner of it. A person's
  own organization and `default` stay, refused with 409 `CONFLICT`.
- **An API key acts in the organization it was made in.** A key made in one organization is refused
  in any other, as if that organization did not exist. A key in an answer carries `organizationId`.
  A key made before this release acts in `default`.
- **An organization's own OAuth client for a server-to-server app.** `createCredential` takes
  `kind: mcp_oauth_client` with the app's slug as `provider`, `keyId: server-to-server`, the
  client's id as `metadata.clientId` and its secret as `secret`. The organization's app connects
  with that client, and the app is offered to the organization once it is kept.
- **The realtime socket at an address that names the organization.**
  `/api/v2/organizations/{organizationId}/realtime/websocket` relays the same socket as
  `/api/intelligence/client/websocket`, for a caller who is a member of that organization.
- **Push notifications per organization.** A phone registered under an organization's address gets
  push notifications from the person's Bots in that organization only.
- **This OpenBot's own audit trail.** `GET /api/v2/organizations/{organizationId}/deployment/audit-events`
  (`listDeploymentAuditEvents`) lists what happened to the installation and to no organization, for
  the admin who runs it. Where OpenBot keeps one organization, those events stay on its trail.
- **Require SSO per organization.** Where OpenBot may keep more than one organization, each one's
  admins require single sign-on of its own members, and saving it signs out only that
  organization's members. Where it keeps one, the rule still holds for everybody.
- **Signing in through the company, per organization.** A member of an organization that requires
  its company sign-in, who hasn't used it, is refused there with 403 `SSO_REQUIRED`.
  `GET /api/v2/organizations/{organizationId}/people/me/company-sign-in` (`getCompanySignIn`) still
  answers them: whether it is required, whether they meet it, and the identity providers they can
  use. In an organization other than `default`, the identity providers list also holds the ones
  registered for the whole OpenBot, marked `deployment`, which can't be removed there (403). They
  count for that organization's Require SSO only while it has no identity provider of its own.
  An app links a company account through `createCompanySignInTicket`
  (`POST .../people/me/company-sign-in/tickets`): a two-minute address, opened once in the system
  browser, that signs in through the chosen provider and links the account there. With
  `returnTo: app`, the browser goes back to the phone app once the account is linked.
- **Members who haven't opened OpenBot yet.** On a hosted OpenBot, an organization's members list
  includes people who are members at OpenBot by CopilotKit and haven't opened OpenBot yet, marked
  `notOpenedYet`. An owner or an admin can remove them; they can't be given another role until they
  open OpenBot.
- **The Recorder can say which organization it records into.** Who a Recorder acts as carries its
  `organization`, with its id and name, and a new Recorder connection carries `organizationName`.
- **Search an organization's members.** `listOrganizationMembers` takes `search`, which narrows the
  list to the members whose name or address starts with it or holds it, ignoring case, best
  matches first. Only that organization's current members are ever listed.
- New optional fields: `organizationId` on a conversation event and on a Recorder connection, and
  `hostedSignIn` on `deployment`, true where people sign in through OpenBot by CopilotKit's own
  sign-in, starting at `/api/auth/hosted/sign-in`.
- **No company sign-in of an organization's own on a hosted OpenBot.** Where `hostedSignIn` is
  true, registering or removing an identity provider, requiring SSO and asking for a company
  sign-in ticket answer 409 with the code `HOSTED_SIGN_IN_ONLY`. `getCompanySignIn` lists no
  providers there, and the deployment's `ssoConfigured` and `ssoRequired` are always false.
- **An organization's plan and trial.** `GET /api/v2/organizations/{organizationId}/plan`
  (`getOrganizationPlan`) says whether this OpenBot runs an organization's Bots only while it is on
  a plan or its free trial, where the organization stands (`trialing`, `active`, `past_due`,
  `none`, `unknown`, or `not_required` where no plan is needed), when the trial ends or the plan
  renews, and where an owner or an admin adds a card. A message sent to an organization with no
  plan or trial is refused with 402 `PLAN_REQUIRED`, which carries `addCardUrl`.
- **A limit on how many organizations one person owns.** `createOrganization` says that an OpenBot
  may limit how many organizations one person owns, their own included: at the limit it answers 403
  saying so, and nothing is made. While another of the caller's requests is creating one, it
  answers 409.
- **Work on a check-in item the way the server takes work.** `workOnCheckInItem`
  (`POST .../check-in-items/{checkInItemId}/work-on`) makes the item a task where task threads are
  on, as `startCheckInItem` does. Where they are off, it starts the item and answers with the
  caller's own conversation with the item's Bot and the message to send there. `startCheckInItem`
  is unchanged.
- **A Bot's default model.** A Bot carries `defaultModel`, its saved model and thinking level, or
  null for OpenBot's default, and whoever may manage the Bot sets it with `updateBot`. A
  conversation's model says the default it started with.
- **Managed updates say more.** `getManagementEnrollment` gains the states `connecting` and
  `opted-out`, `agentInstalledByChart`, `upgrades` (`on` or `not-set-up`), the install's maintenance
  `window`, `installName` while waiting for approval, and `lastErrorCode` (`not-entitled`,
  `invalid-licence` or `unreachable`). `startManagementEnrollment` connects by licence where the
  chart installs the agent, and `cancelManagementEnrollment` records that an admin turned managed
  updates off.
- **One Bot's conversations.** `listConversations` takes `botId` and lists the conversations that
  Bot takes part in, one-Bot and group alike, in the same order and pages. It can't be combined
  with `q`: both together are a 400.
- **When a Bot's latest conversation was.** A Bot from `listBots` carries `lastConversationAt`: the
  caller's latest conversation with it, by its last message or its start, or null when there is
  none.

### The sidebar

- **A strip of sections beside a panel.** Each icon on the strip opens a section; the account is
  the avatar at its foot. Conversations and Bots have a panel beside the strip, and any other
  section folds the panel away so its page takes the width. ⌘B, or the Conversations icon, brings
  the panel back without leaving the page.
- **Compact conversations by default.** Each conversation is one line: a small avatar, the title
  and the time, with the unread and pin marks. Settings, Appearance, Conversation list switches
  back to Detailed, in this browser. Message list emphasis applies to Detailed only.
- **A Bots panel.** Every Bot, ordered by its latest conversation. The top three open with their
  five latest conversations, and Show more lists the next five.
- **Agents are hidden for now.** The Agents page is out of the menu and `/agents` goes home. A
  Bot's page has no Agents row, and `/bots/<id>/agents` goes to the Bot's page.
- **The sidebar drags narrower, and never takes more than two-fifths of the window.** Its edge
  stopped at 220px; a panel now drags down to 180px (228px beside the strip), where every heading
  still reads whole. Zooming in used to leave the sidebar its full width, so it could take more than
  half of the window. It is now drawn no wider than 40% of the window, and the width you chose comes
  back once the window is wide again.

### Organizations in the app

- **An owner can delete an organization.** Settings, Organization has a Delete section for its
  owners, which asks for the organization's name first. A person's own organization and `default`
  can't be deleted, and the dialog says so. Afterwards the person moves to another of theirs.
- **Each API key says where it works.** A key's row names the organization it acts in, and a key
  made before keys belonged to one reads as `default`'s.
- **Require SSO, per organization.** A member an organization holds out until they sign in through
  their company gets a page that says why, with Link your company account (one button per
  provider), Switch organization to their others, and Sign out, where they saw an error box. It
  takes over at once when the rule is turned on while they have OpenBot open. Settings, General
  offers the same link, or says the account is linked. Outside `default`, Identity providers lists
  the organization's own providers, and the ones set up for all of OpenBot read-only; once the
  organization has its own, the others no longer count for its rule, and each says so.
- **Members who haven't opened OpenBot yet** show on Settings, Organization as such, with no role to
  change, and can be removed.
- **A computer refused for good** (an organization at its computer limit) is a calm state with the
  server's sentence and no Try again, on Teach a Bot and on a Bot's screen. An admin gets a link to
  Admin, Computers.
- **Somebody signed in but in no organization** gets a page that says so, with Try again and Sign
  out, on every page.
- **A hosted OpenBot** offers Continue with OpenBot by CopilotKit on the sign-in screen, says an
  invitation arrives by email from OpenBot by CopilotKit, renews its hosted sign-in when an admin
  action needs it and sends that action again once, and no longer offers folders from this
  computer in Admin, Computers. People there sign in with their OpenBot by CopilotKit account, so
  Admin no longer lists Identity providers (an old link to it opens the Admin overview), and
  Settings offers no company sign-in. Admin, Apps and Setup no longer tell an organization's admin
  to set environment variables, read the deployment's logs or restart OpenBot, which only whoever
  runs it can do: they say who sets it up, and Setup sends the admin to the pages its rows link to.
  A company's own OpenBot and OpenBot Desktop read as before.
- **Where Bots run only on a plan or a free trial**, people see where their organization stands. A
  bar over every page gives the days left on the free trial or, while Bots can't run, what to do: an
  owner or an admin gets Add a card or Update card, a member is told to ask an admin. Settings,
  Organization has a read-only Plan row with the same link, and a message refused for want of a
  plan gets the same button beside it, for an owner or an admin. An OpenBot that needs no plan,
  self-hosted or Desktop, shows none of it.
- **Learning** names the organization's own default space where it said "Deployment default", and
  the sidebar takes only the conversation events of the organization the person works in.
- **A person outside `default` signs in with nothing refused on the way**: what OpenBot offers is
  read as anybody until their organization is known.
- **Adding people to a team finds them as you type.** Add person searches the organization's own
  members by name or email from the first letter, best matches first, and completes the best one in
  the box: Tab takes it, Enter adds, the arrow keys move through the list. Several people can be
  added in a row, and somebody already in the team is shown as such.
- **Teams opened from Admin stay in Admin.** Teams in Admin's sidebar went to `/teams`, which closed
  Admin. `/admin/teams`, a team and New team now open inside Admin, and their links stay there.
  `/teams` stays in the app for everybody.
- **A computer refused at a limit is Blocked on Activity, and says which limit.** It showed as
  Allowed. Its row now says whether the organization's limit, the person's limit in it or OpenBot's
  own refused it, how many that limit allows, and when the computer was for the person's own
  browser.
- **A person's computers in two organizations are kept apart.** Outside `default`, a computer's own
  token names its organization, so one can't open the other. In `default` the token is as it was,
  so a computer already running keeps it.

### The phone app

- **It works in one organization at a time.** A person in several picks one on Home, and the pick
  is kept on the phone for that person and that OpenBot. Removed from it, or with it deleted, they
  move to another of theirs, or are told they are in none.
- **Require SSO.** Held out until they sign in through their company, the phone shows why, with Link
  your company account, Switch organization and Sign out. Link opens a single-use address in the
  system browser and comes back to the app once the account is linked.
- Signing out stops push notifications from each of the person's organizations.
- **Start on a check-in item works on it in the person's own conversation** where task threads are
  off, as on the web (below).

### OpenBot Desktop

- **OpenBot Desktop's back end moves to CopilotKit Intelligence 0.17.0-rc.4.** The bundled CLI
  moves to `copilotkit@3e64135`, so an install or update runs Intelligence 0.17.0-rc.4.
- **Setup no longer stops for good after the back end's saved settings were deleted.** With
  OpenBot's Podman machine removed and the back end's folder deleted by hand, but the CopilotKit
  CLI's record of it kept, every setup stopped with "OpenBot can't run on this computer as it's set
  up." until that record was removed by hand. Setup now forgets that back end and sets up a new
  one.
- **A back end that a prune of stopped containers removed is said gone, and set up again.** With its
  cluster gone from Docker Desktop or Podman, or no longer recorded by the CopilotKit CLI, the window
  says your conversations and what your Bots remember are gone from this computer, and that your
  Bots, settings, sign-in and AI connection stay. Set up again makes its cluster again for the same
  back end, without installing OpenBot again. Stop and Quit finish when there is nothing to stop.
- **Install no longer fails every time after an update from an older release.** A Mac whose OpenBot
  folder was still laid out at 1.0.3 under a newer OpenBot Desktop failed Install, and Retry, with
  "OpenBot v1.0.3 does not include agent-langgraph-ts". Install now keeps the Bot the folder
  already has, or takes one its release includes, and Start then moves the folder to the new
  release.
- **OpenBot Desktop leaves a server that stops answering running.** When the container engine
  stalled, the window went to setup after ten seconds and started OpenBot again by itself, which
  ended every Bot turn that was running, and then failed with "OpenBot took too long to set up".
  It now asks the engine about the server: one that is up, restarting or that a slow engine can't
  report on in time is left running, and the window stays on OpenBot. One that stopped and stays
  stopped sends the window to setup, which says what happened and waits for your Start. While
  starting, a slow back end is asked again, and the window says the services are slow to answer.
- **Get Troubleshooting Logs comes back when the container engine is stuck.** It waited on the
  engine with no time limit, so it sat on Gathering Logs and wrote no file until the engine was
  restarted. It now gives the engine 20 seconds, stops whatever is still running then, and writes
  the file with what came back and a What couldn't be collected section.
- **On macOS, the window's buttons no longer cover the top of the sidebar.** The close, minimise
  and zoom buttons sat over the strip's orb and the panel's heading. The sidebar now starts below
  them, as does the page's top bar in a window too narrow for the sidebar beside it, and the top of
  the sidebar moves the window.

### Kubernetes

- **A team install connects to CopilotKit's management service by default; upgrades stay yours to
  set up.** The `openbot` chart (and `openbot-bundle`) installs the management agent into
  `openbot-system` without Flux, and the server connects the install by itself with its CopilotKit
  licence when it starts, and every hour until it is connected. Nobody approves a code: a team
  licence is accepted at once. The agent sends its heartbeat, runs restart and support-bundle
  commands, and reports that upgrades are not set up. It refuses pause, resume and rollback, and a
  desired version waits, until upgrades are set up with the `openbot-agent` release, which takes
  over with the same certificate. A cluster's own Flux is not touched. Nothing connects without a
  team licence, on the personal edition or on OpenBot Desktop. Turn it off with
  `management.enabled=false` (`openbot.management.enabled=false` on the bundle). See
  [docs/managed-upgrades.md](docs/managed-upgrades.md).
- **Admin, Managed updates shows the connection and turns it off.** It shows Connecting, Connected
  (or Not reporting once the agent goes quiet) with the last heartbeat, the agent's version,
  whether upgrades are on or not set up, the maintenance window and the install id, Turned off, or
  Not in your licence. Disconnect, under Turn off managed updates, turns them off and is kept: the
  server doesn't connect by itself again, after a restart or an upgrade, until an admin presses
  Connect. Only the admins of the organization `default` see it, and only on a team install you run
  yourself.
  - With `management.enabled=false`, Connect takes two steps: approve a code at CopilotKit's page,
    signed in with the CopilotKit account your licence is under, then one `helm install` of the
    `openbot-agent` chart with nothing secret in it. Disconnect then asks you to uninstall the agent
    with Helm first.
  - The `openbot` chart turns the screen on by default (`server.managementEnrollment.enabled`). The
    server's internal status port is now on, open only to the agent's own pod (`openbot-agent` in
    `openbot-system`) until the agent manages the release. The server gets a projected token of its
    own service account and the cluster's CA, and checks the agent's token against the cluster's
    own keys. No role is granted.
  - With `networkPolicy.enabled`, also set `networkPolicy.kubernetesApiCidr`, so the server can read
    the cluster's keys. To leave it off, set `server.managementEnrollment.enabled=false` with
    `management.enabled=false`.
- **The management agent can connect without copying a secret.** With `enrollment.serverUrl` set to
  OpenBot's internal status port and no install id, the agent proves itself to the OpenBot server
  with a short-lived service account token, collects the one-time enrollment token the server holds
  once the install is connected, makes its own key, trades a certificate request for its
  certificate and writes both to its own Secret, which it reuses after a restart. After a Disconnect
  and a new Connect, an agent whose heartbeats fail asks OpenBot, at most every five minutes,
  whether it connected the cluster as a new install, and if so enrolls again and replaces the old
  certificate, with no restart. The key never leaves the cluster, and nothing secret is logged.
  Until you choose how the database is backed up (`backup.kind`), the agent refuses every upgrade
  that changes the database, before touching anything.
- **A failed first install can be recovered.** When the agent's own first install of OpenBot failed,
  it stayed stuck after a person cleared it. Once cleared, it now installs the desired release again
  inside the window, with no backup, as there is no data yet.
- **The product chart can come from the cloud's own registry.** On the `openbot-agent` chart,
  `product.provider` (`aws`, `azure` or `gcp`) has Flux sign in to a mirror in ECR, ACR or Artifact
  Registry with its own workload identity, whose pull tokens a `product.pullSecret` can't hold for
  long.

### Conversations

- **A turn cut off part way says so and offers Carry on, never Thinking for good.** When OpenBot's
  back end stopped answering in the middle of a long turn, the turn could sit on Thinking for good,
  end with nothing said, or read "Runner connection dropped". It now ends with a notice that says
  the Bot stopped before it finished and that what it saved is shown, and a Carry on button, live
  and in a conversation opened again. A turn whose reply came back incomplete, or whose model's
  connection dropped, gets the same Carry on beside the server's sentence.
- **Send now on a queued message.** Each queued message has Send now beside Remove. It stops the
  turn as Stop does, keeping its finished steps and the reply so far, then sends that message as
  the next turn. The other queued messages stay queued after it.
- **Work on it on a check-in item works in the person's own conversation while task threads are
  off.** It opened a task thread even where the server runs none. It now opens the person's own
  conversation with the Bot and sends the item there as their message, so the Bot works on it like
  any other request. With task threads on, it becomes a task as before.
- **An admin gets Add a model key when a Bot has no AI connection.** Where an organization brings
  its own model key and has none yet, a message to a built-in Bot ends on the server's sentence
  that an admin can add one in Admin, under Vault. An admin now gets Add a model key beside it,
  opening a new credential in Vault. A member reads the sentence alone.

### Bots and models

- **Whoever manages a Bot can set its default model on Setup.** Setup has a Model section with a
  Default model row, whose dialog picks a model and thinking level, or Use OpenBot's default. A new
  conversation with the Bot starts on it, the model picker marks it as the default, and each
  conversation keeps the default it started with. A model that is no longer offered reads as
  unavailable, and new conversations then use OpenBot's default.
- **Admin, Permissions says when this OpenBot can't give a Bot its own computer.** Where the
  deployment gives no Bot a computer of its own, the Isolated Bots switch did nothing and still
  looked like it did. Its row now says "This OpenBot can't give a Bot a computer of its own.", and
  the switch is off and can't be changed.

- **Every harness OpenBot ships calls the model gateway with its run's own token, where the server
  sends one.** One harness serves every organization of an OpenBot, and the key in its environment
  names one organization. A run that brings its own token (`forwardedProps.openbotModelRoute`; on
  Mastra the `OpenBot model route` context entry) calls the gateway with it, so the call is answered
  on that run's organization's AI connection. CrewAI, LlamaIndex, Agno, LangChain, Google ADK,
  Pydantic AI, Microsoft Agent Framework, Strands, AG2, Langroid, the Claude Agent SDK on a key and
  Mastra all do. Only calls to the gateway carry it, and the token never reaches the model or a
  framework's own state. A run that brings none keeps the environment's key, so OpenBot Desktop
  behaves as before.
- **A Claude plan's query is kept per organization on the LangGraph (TypeScript) engine.** The same
  conversation id for a Bot of the same id in two organizations is two Claude queries now, not one
  shared transcript. A run with no organization keeps the query name it always had.

### Teach a Bot

- **Recordings reach Learning on a self-hosted team install with `INTELLIGENCE_GATEWAY_PROXY` on**,
  as `bun run stack` and the bundle run it when everything is on one machine or cluster. OpenBot
  refused the connection a recording streams on, because the Recorder isn't signed in to OpenBot
  the way a browser tab is. The recording stayed "sending" with no title and never reached
  Learning. OpenBot now lets that connection through once, for the recording it just started,
  while the Recorder is still connected. The personal edition was not affected.
- **The Recorder says who refused a recording's connection.** The popup used to tell you to check
  `CHECK_ORIGIN`, even where that setting can't be the cause. Now, when the connection goes through
  OpenBot's own address, it says OpenBot refused it. Only when the connection goes to another
  address does it name the `chrome-extension://` origin an admin must allow there.
- **The Recorder records into an organization.** The popup and the Connect page name it, and a
  connection stays with the organization it was made in.
- **The Recorder and Require SSO.** Held out until they sign in through their company, the popup
  says so, offers Sign in with your company, and pauses Learning capture with the events kept, where
  it said it got an answer it didn't know.

## 1.1.2

**Before upgrading.** Nothing in a Helm values file, a Compose override or a script has to change,
unless you rely on task threads.

- **No migrations.** The database stays at `0137_ai_connections`, where 1.1.1 left it, so 1.1.1
  upgrades to 1.1.2 with its servers rolling one by one, with no downtime, and goes back to 1.1.1
  the same way. Upgrading from 1.1.0 or older runs 1.1.1's migrations as well: read 1.1.1's Before
  upgrading first.
- **Task threads are off unless you turn them on.** No Bot hands a person's request to a task
  thread any more: every Bot does the work in the conversation, including one set to hand work to
  agents. Set `OPENBOT_TASK_THREADS=on` on the server (also `true` or `1`) to bring them back as
  they were. Nothing is removed: a Bot keeps what it is set to, and task cards and threads already
  in conversations still show and can still be followed up or stopped.
- **Deprecated:** nothing.

### Bots and models

- **Bots do the work in the conversation.** With task threads off (above), no Bot is offered a task
  thread to hand work to, and a Bot set to hand work to agents runs on its default agent with its
  apps, as a Bot that does the work itself does. With `OPENBOT_TASK_THREADS=on`, only a Bot set to
  hand work to agents does so: since 1.1.0 every Bot, the General and Personal Assistants included,
  handed requests in a person's own conversation to task threads even with Hand work to agents off.
- **A Bot's Agents page has no Hand work to agents switch.** Every Bot shows the Runs on card, a Bot
  set to hand work out included, with its default agent chosen. Saving the page keeps what the Bot
  is set to, its model, effort, instructions and agents too, so turning task threads back on brings
  it back as it was. A Bot's profile says what a Bot that does the work itself says, such as "Does
  the work itself on OpenBot", and a conversation with such a Bot takes a model pick like any other.
- **A Bot asks for the app a request needs instead of searching around it.** A Bot is told that what
  is private to the person or their team in an app it has no tools for, such as the team's own
  GitHub repositories, starts with that app's card, which connects it or asks an admin for it, and
  not with the public web, which shows only what is public. A page of theirs that comes back not
  found on the web and could be private, such as a private repository's 404, gets the same card
  instead of "it may not exist", and so does the person saying something is private. Anything
  public, such as an open-source project's release or a dead public link, is still answered from
  the web, and a routine, which nobody is watching, says which app needs connecting instead of
  showing a card.
- **Whoever manages a Bot that runs at an address of its own can change its Agent URL on Setup.**
  The row opens a dialog that checks the address's shape before saving it, and shows the server's
  refusal under the field; saving the same address sends nothing. For anyone who can't manage the
  Bot it stays read-only, and a built-in Bot is unchanged. Other Setup edits no longer send the
  stored address, so a Bot saved at an address the deployment's rules have since closed can still
  be renamed.
- **A Bot asked to watch Slack says what works.** Without a Slack pairing, which the personal edition
  never has, no Slack event reaches OpenBot. A Bot asked to act on Slack messages was sent to a
  Reaching you page that edition does not show; it is now refused before anything else, and the Bot
  runs the goal from a routine that checks the person's connected Slack app instead, with Slack's
  connect card in the conversation when it is not connected. Where a pairing exists, the owner's
  Slack account linked under Connections counts as well as a Reaching you binding: only the owner,
  only channels that account is in, checked again on every event.

### OpenBot Desktop

- **Approved folders survive a server restart.** A restart of OpenBot's server, Restart in the Status
  window among them, dropped every folder approved in Settings > Computer: Settings read "No folders
  approved" and a Bot was told its folder access had ended. OpenBot Desktop now holds the folders
  for up to two minutes while the server is away, ending only the work that was running, and hands
  them back when it answers. The server takes back only the folders OpenBot Desktop held for it, and
  never one revoked or stopped in the meantime. Stop and Quit still end them, as does a server that
  stays away for more than two minutes.
- **Install sets OpenBot up again over an earlier install whose engine is gone.** On Windows, with
  Podman removed after an earlier install, Install took the old install as done and the window
  stayed on "Setting up this computer" after sign-in. Install now always checks: it brings the
  engine back first, and skips the download when the install is still whole.
- **On Windows, setup no longer waits for ever on "Checking what OpenBot needs to download".** A
  command OpenBot runs in its engine's machine now stops after 60 seconds. If Windows refused the
  machine's key because other accounts can open it, setup says so and names the file and the
  account.
- **On Windows, the engine's disk goes in the install folder.** With the install folder on F:,
  the engine's 40 GB disk goes on F: too, and the space check measures F:. A full C: no longer
  stops the install. A drive that cannot hold the disk (a network share, a removable drive, exFAT)
  keeps it on C:, and Install says so. An engine already on C: stays there. When C: is short and
  F: has room, OpenBot offers **Move OpenBot's storage to F:**, which stops every WSL distro for
  a moment, Docker Desktop included.
- **On Windows with only the WSL that ships with Windows, setup offers the WSL update.** It stopped
  on "could not check the WSL version", because that WSL does not know `wsl --version`. Setup now
  shows the WSL update screen, whose fix runs `wsl --update`.
- **Stop and Quit stop OpenBot's own Podman machine.** They left it running, so on Windows its WSL
  distro kept holding memory after Stop or Quit. Both now stop it last, once everything of OpenBot's
  in it has stopped, and never touch your own machines; Start brings it back. An update's stop
  leaves it running for the restart that follows, and Quit shows the step on the Shutting down
  screen.
- **On Windows, uninstalling with "Delete the application data" deletes OpenBot's downloads too.**
  The installers, tools and machine image OpenBot downloads (about 128 MB, in `~\OpenBot`) stayed
  in the profile whichever folder OpenBot was installed in. They now go with the data, and the
  folder with them once nothing is left in it. Without the data deleted, they stay, as the machine
  does.

### Kubernetes

- **OpenBot can be kept up to date for you, if you ask.** The `openbot-agent` chart, published with
  each release at `oci://ghcr.io/copilotkit/charts/openbot-agent`, installs a management agent into
  `openbot-system`, beside an OpenBot install, with Flux's source and Helm controllers limited to
  that namespace. Nothing is managed without it: the `openbot` and `openbot-bundle` charts never
  reference it, and an install without it is unchanged. To opt in, CopilotKit gives you an install
  id and a client certificate. Put the certificate in a Secret and your product values in another,
  choose a weekly window of at least four hours (UTC) and how your database is backed up, and
  `helm install` the chart.
  - The agent only calls out: every minute, over HTTPS with that certificate, to
    `https://fleet.bot.copilotkit.ai`. A heartbeat carries only the fields in
    `shared/management-contract.ts`: the install id, versions and image digests, the last
    migration, Flux's readiness, ready and wanted pods per workload, and the upgrade's state. A
    metrics collector sends a fixed list of health metrics with nothing that names a person, an
    organization or a tenant; `otel.enabled: false` turns it off.
  - It upgrades only to a release the management service names, only inside both your window and
    the service's, only along the release's upgrade paths, by pinning Flux to that release's exact
    chart digest. It creates and keeps the product's Flux objects from the chart's settings, so
    `helm install --wait` finishes under Helm 4. Before an upgrade that changes the database it
    stops writes and takes a backup, and goes on only once the backup succeeds; it refuses the
    upgrade when the backup it would take is of a different database from the one the install
    uses. A failed backup puts the install back as it was, and the same release is not tried again
    for 30 minutes. It never rolls back by itself: an upgrade that stops after the database may
    have changed waits for a person.
  - It runs five commands, each signed and short-lived: restart, rollback (only where the release
    says the previous one runs on its database), pause, resume, and a support bundle that is
    redacted and written to a volume in your cluster, never uploaded.
  - It installs the product as `openbot-deployer`, an admin of the product namespace only, which
    also holds the HTTPRoutes, ExternalSecrets and Sandboxes the product charts create there. It
    turns on the server's internal status port for the release it manages, open to
    `openbot-system`, and keeps your own `server.internalStatus.allowFrom` peers.
  - Pause it with `helm upgrade openbot-agent ... --set paused=true`, which works under Helm 4 on an
    install the agent has already upgraded. `helm uninstall openbot-agent` turns it off and leaves
    OpenBot installed for a plain `helm upgrade`.
  - Its image is the release's own, `ghcr.io/copilotkit/openbot-management-agent:v<release>`. The
    chart published with 1.1.1 named a tag that was never published.
- **`bun scripts/update.ts kubernetes apply` accepts a published release.** It compared the commit
  the running server reports with the one the release names, which never match for a published
  release, so an upgrade that had worked ended in recovery-required with "Running server release
  identity does not match the candidate", and a release that stops writes for its upgrade was
  scaled back to zero. It now checks the version, distribution, repository and channel, with the
  image digest the server Deployment is pinned to, as before.

### Smaller changes

- The API refuses a notification route that names the same way of reaching a person twice, such as
  `["push", "push"]`, with 400 `VALIDATION_ERROR`, and changes nothing, as the spec's unique lists
  say. The web app never sends one.

## 1.1.1

**Before upgrading.** Read these first: several change what a Helm values file, a Compose override
or a script has to say.

- **The Helm charts refuse shared and external computers until you say you mean them.** Shared
  computers (`computers.mode: shared`, still the default) and external ones
  (`computers.mode: external`, the one computer at `computers.url`) run every person's Bots on one
  computer, where a command one Bot runs can read another person's files, so they suit a proof of
  concept only. Sandbox mode (`computers.mode: sandbox`) gives each person a computer of their own
  and is the way to run OpenBot for people; it needs the agent-sandbox controller in the cluster.
  A release on shared or external computers, including one that never set `computers.mode`, has to
  set `computers.sharedModeAcknowledged: true` before upgrading
  (`openbot.computers.sharedModeAcknowledged` in the `openbot-bundle` chart), or `helm install` and
  `helm upgrade` stop with a message naming both choices and change nothing. That includes an
  upgrade with `--reuse-values`, and the single-user mode of either chart. Acknowledged, the
  install notes say it again, and admins see it in Admin (below).
- **The `openbot-bundle` chart keeps files in its own object store.** A bundle upgraded with your
  own values file moves every file people and Bots attached out of PostgreSQL and into the bucket
  `openbot-files` in the bundled Intelligence's local object storage, which a new Job makes on
  every install and upgrade. That storage is one pod, with no replication or backup of its own. To
  keep files in PostgreSQL, set `openbot.attachments.store: postgres` and
  `openbot.objectStorage.enabled: false`. An upgrade with `--reuse-values` keeps the values it had,
  so files stay in PostgreSQL. Don't turn off `intelligence.localObjectStorage` while
  `openbot.objectStorage` points at it: the bundle refuses that. See Files (below).
- **Migrations run at start: five, all additive.** The database moves from `0132_bot_task_runs` to
  the migration `release-policy.json` names for this release. `0133_files_in_an_object_store` adds
  the `file_deletions` table and lets an attachment's bytes live outside PostgreSQL,
  `0134_attachments_storage_key_index` indexes where they live, `0135_files_gate_opened` records
  when files may move, `0136_api_deprecated_use` counts use of deprecated API, and
  `0137_ai_connections` keeps the AI connection an admin chose (below). A 1.1.0
  server works against the new schema, so 1.1.0 upgrades to 1.1.1 with its servers rolling one by
  one, with no downtime. `0133` needs OpenBot's login to hold the `openbot_system` role's
  privileges, as 1.1.0 set up, and stops with the `GRANT` to run when it doesn't. It waits at most
  five seconds for a lock on `attachments`, so a long transaction can fail the first start, which
  then tries again. Upgrading from 1.0.x or 0.3.x runs 1.1.0's migrations as well: read 1.1.0's
  Before upgrading first.
- **Going back to 1.1.0 after files moved to an object store** needs them moved back first: set
  `attachments.store: postgres` with the store still configured, and wait for the move to finish.
  A 1.1.0 server cannot read a file that is in the store.
- **New Bots run on the LangGraph (TypeScript) engine where a deployment runs it.** OpenBot
  Desktop runs it, and an installation's Bot that ran on the Python LangGraph engine moves to the
  TypeScript one at its next Install and Start, keeping its conversations. Docker Compose now
  defines `agent-langgraph-ts` (port 4215, on this machine only), which a plain `docker compose up`
  builds from the checkout unless `LANGGRAPH_TS_IMAGE` and `IMAGE_PULL_POLICY=missing` name the
  published image. A server without `LANGGRAPH_TS_AG_UI_URL`, and both Helm charts, keep new Bots
  on the server's built-in engine. `scripts/start.sh` starts it on 4215 and sets
  `LANGGRAPH_TS_AG_UI_URL` to it, except in the personal edition (`LANGGRAPH_TS_PORT` moves it).
  `OPENBOT_DEFAULT_BOT_ENGINE=built-in` keeps every new Bot there.
- **Compose: Claude and ChatGPT plans run in services of their own.** `agent-harness` is no longer
  handed `CLAUDE_CODE_OAUTH_TOKEN`, `CHATGPT_AUTH_FILE` or the `./.langchain` folder. They go to
  two new services, `agent-claude-plan` and `agent-chatgpt-plan`, behind the `claude-plan` and
  `chatgpt-plan` profiles, which OpenBot Desktop starts when a plan needs them. A Compose override
  of your own that ran a plan through `agent-harness` turns on the profile and sets
  `CLAUDE_PLAN_HARNESS_URL` or `CHATGPT_PLAN_HARNESS_URL`. `agent-langgraph-agui` reads the ChatGPT
  plan's `./.langchain` folder too, and `.env.example` points `CHATGPT_PLAN_HARNESS_URL` at it.
- **The model picker offers only models proven on the Bot's engine** (below). A conversation or a
  Bot set to a model that isn't proven runs on the default, and says so.
- **A model gateway has to serve `/responses` for gpt-5.4 and gpt-5.5.** Bots behind an
  OpenAI-compatible address now call those models, and their mini, nano and dated versions, on the
  Responses API, because they refuse tools with a reasoning effort on Chat Completions.
  `COPILOTKIT_OPENAI_API=chat` keeps them on Chat Completions, for the built-in Bots and the AG2
  and Langroid harnesses.
- **A server that refuses to start exits with code 78**, where it exited with 1. The all-in-one
  image now ends its container instead of trying again forever, and on Kubernetes the pod's
  CrashLoopBackOff names the reason in `kubectl describe`. A crash still exits with 1. Monitoring
  that watches the exit code may need to know the new one.
- **Settings that now stop a server from starting when they are wrong:** `OPENBOT_MINIMUM_CLIENTS`,
  `OPENBOT_DEFAULT_BOT_ENGINE`, `SHUTDOWN_KEEP_SERVING_SECONDS`, `SHUTDOWN_DRAIN_SECONDS`,
  `RELEASE_STATUS_PORT`, and the file store's (below). An `S3_BUCKET`, `GCS_BUCKET` or
  `AZURE_STORAGE_CONTAINER` already in the server's environment, for example one it shares with
  Intelligence, configures a file store even with `FILES_STORE` unset, and the server then checks
  that store at start and refuses to start when it can't use it.
- **Kubernetes: a server pod takes up to 45 seconds to stop**, so it can finish what it is doing
  (below). `server.shutdown` sets it.
- **The `openbot` chart needs this release's image.** Its wait for the database now runs from the
  server's own image (below), so the new chart with an older `image.tag` doesn't start.
- **Deprecated:** nothing.

### Files

- **Files can live in an object store.** Amazon S3 or anything that speaks its API, Google Cloud
  Storage or Azure Blob Storage, where they were always in PostgreSQL. With a store, a file can be
  up to 100 MB. Without one nothing changes: files stay in PostgreSQL, with 8 MB for pictures and
  PDFs and 1 MB for other files, and OpenBot Desktop stays on PostgreSQL. The `openbot` chart gains
  `attachments.store` (`postgres` unless set) and `objectStorage`: `enabled`, `provider` (`s3`,
  `gcs` or `azure`), `bucket`, `prefix` (`openbot/`), `region`, `endpoint`, `forcePathStyle`,
  `azure.accountUrl`, `deleteAfterDays` (7), `assumeAllServersCurrent`, `existingSecret` with its
  `secretKeys`, and `inCluster` for a store in the cluster. A server pod can sign in to the store
  with workload identity through `serviceAccount.annotations`. On Docker Compose the same settings
  are `FILES_STORE`, `FILES_PREFIX`, `FILES_DELETE_AFTER_DAYS`, `FILES_ASSUME_ALL_SERVERS_CURRENT`,
  `S3_*`, `GCS_BUCKET` and `AZURE_STORAGE_*` in `.env`. The chart refuses a store asked for and
  not set up, a Secret without its keys, and a store in the cluster behind a network policy with no
  way to reach it, each by name.
  - The server writes, reads and deletes a test file at start, and refuses to start when the store
    doesn't answer. It never falls back to PostgreSQL.
  - Files already in PostgreSQL move to the store in the background, and back again when
    `attachments.store` is set to `postgres` with the store still configured. A server refuses to
    start without the store's settings while any file is still in it.
  - During a rolling upgrade new files stay in PostgreSQL until no 1.1.0 server is connected. A
    connection pooler, such as PgBouncer or RDS Proxy, hides which servers are connected: set
    `assumeAllServersCurrent: true` once every server runs 1.1.1.
  - A deleted file leaves the store after `deleteAfterDays`, and a weekly sweep removes anything
    left behind. Files are served from OpenBot's own addresses, as before.
- **Word, Excel and PowerPoint files.** People can attach `.docx`, `.xlsx` and `.pptx` files, and
  Bots can send them, recognised by what is inside rather than by the name. The Bot reads their
  text: a workbook's sheets as tables, a document with its tables, a presentation's slides in
  order, up to 120,000 characters. They count as documents, so the document limit applies. Old
  `.doc`, `.xls` and `.ppt` files, password-protected ones, macro-enabled ones (`.docm`, `.xlsm`,
  `.pptm`), templates, and a file whose contents don't match its name are refused with a sentence
  saying why.
- **Bots send files to people.** A Bot can hand you a file from its computer. It shows as a card in
  the conversation, a task or a group, with Download, and is still there after a reload. A link to
  the file in the Bot's words downloads it, where it opened the home page.
- **The limits come from the server.** The message box refuses a file over this OpenBot's limit
  before uploading it, and a picture over 8 MB shows as a file. A picture over the model's own limit
  reaches the Bot as a note instead of failing the turn.

### Apps and the OpenBot they talk to

- **Every app says which version it is, and OpenBot can ask for a newer one.** The web app, OpenBot
  Desktop, the phone app and the Recorder send `OpenBot-Client: <app>/<version>` on every request,
  and the server's `deployment` answer names the API versions it serves and the oldest release of
  each app it serves (`api`, `minimumClients`, `launcherApi`, `extensionApi`). An app older than
  that reads "Update OpenBot" in place of the app, and a server too old for the app says "Ask
  whoever runs your OpenBot to update it". A server refuses an older app's requests with 400
  `CLIENT_UPDATE_REQUIRED`. Nothing is refused unless an admin sets `OPENBOT_MINIMUM_CLIENTS`
  (for example `desktop=1.2.0,mobile=1.2.0`), because a release serves every app released in the
  12 months before it. A request with no `OpenBot-Client` header, such as a script's, is never
  refused.
- **OpenBot Desktop 1.0.3 or older gets a page instead of a server that stops.** An older Desktop
  that starts this release now shows "Update OpenBot" with Check for Updates…, where the server
  used to exit for want of the install token those apps never wrote.
- **OpenBot Desktop checks it can start a release before it starts it.** A release that needs a
  newer app is not started; the window offers Update and restart instead.
- **A signed security floor.** The apps, and OpenBot Cloud's servers, can be told the lowest safe
  release of OpenBot Desktop, its back end, the phone app and the Recorder; an app below it shows
  one notice, "This version of OpenBot has a security problem. Update to keep using it." It never
  applies to a company's own OpenBot, and no floor is set
  ([docs/releasing.md](docs/releasing.md#security-floor)).

### API

- **The API refuses NUL in text.** Every text field the spec holds to a pattern refuses a NUL
  character anywhere in it, with 400 `VALIDATION_ERROR` and "That text has a character OpenBot
  can't keep. Type it again." Before, one NUL could pass where the pattern asked for a character.
- **The API says when something you call is deprecated.** An operation, a query or header
  parameter, or a request-body field the spec marks deprecated answers with the standard
  `Deprecation` and `Sunset` headers and a `Link` to this changelog, whose Deprecated list under
  "Before upgrading" says what replaces it. It keeps working until at least its sunset, 12 months
  or more after it was deprecated. Nothing is deprecated yet, so no answer carries them. See
  [api/README.md](api/README.md#deprecating).
- **Statuses, roles and scope kinds in API answers can gain values.** The spec declares them open
  (`x-extensible-enum`): a task's or a run's status, a person's role, a network policy's scope,
  what decided a person's permission, and the others listed in `api/accepted-breaking-changes.md`.
  A script that reads one should treat a value it doesn't know as "other" rather than fail, as the
  web and phone apps now do. The values sent today are unchanged.
- **Edit a routine in place.** `PATCH` on a routine changes its name, what to do, its schedule and
  its time zone, keeping its conversation and runs, and a routine's page has an Edit routine row.
  Before, the only way to change one was to ask its Bot. A routine in an answer now always carries
  its `cron`.
- New optional fields: `computerMode` in the organization settings' `context`, `attachmentLimits`
  and `securityMinimumClients` on `deployment`, `files` and `declined` on a message, and `unverified` on a conversation's model
  choice. A Bot's `framework` can be `langgraph-ts`.

### Bots and models

- **Change the AI connection with no restart.** An admin of a personal OpenBot changes the AI
  connection from Settings > General > AI model: a key, an address, or, in OpenBot Desktop, a plan
  or provider sign-in. OpenBot checks it with the provider before saving it, and the next run uses
  it. A team's OpenBot keeps it as its deployment sets it: Settings doesn't offer it, and `PUT`
  answers 409 `AI_CONNECTION_FIXED`.
  `GET` and `PUT /api/v2/organizations/{organizationId}/ai-connection` do the same, and with
  `MODEL_GATEWAY_TOKEN` set the Bots' engines reach models through OpenBot instead of holding a
  provider key of their own.
- **The model picker offers a model only when OpenBot has proven it on the Bot's engine.** A daily
  check sends every listed model a request through each engine, and a model that doesn't answer
  there is hidden, on OpenAI, Anthropic and Google. A conversation already set to one runs on the
  default, and the composer says "X doesn't work with this Bot yet, so this conversation uses Y".
  A provider never checked, such as xAI, and a gateway, list everything as before.
- **New Bots on LangGraph (TypeScript).** See Before upgrading. A Bot's Setup > Connection says
  what it runs on.
- **Claude plan errors say what happened.** A usage limit, running out of credit, a dropped
  connection, no answer, a client too old for the model and a refusal each get their own sentence,
  and a task tries again after a dropped connection but not after a limit. A call to a tool the
  step didn't offer goes back to the model as a tool error instead of ending the turn, and a reply
  that came back cut off says "Ask it to carry on". The Claude harness bundles a newer Claude Code,
  so plan Bots run Claude's newest models.
- **Gemini sign-in says what Google said**, with when to try again. A free-tier daily limit reads as
  a rate limit, never as out of credit, and the model list loads when OpenBot starts.
- **A failed turn that had already done something keeps its message sent.** On every engine, when
  the Bot had said something or called a tool, the message stays sent and the failure shows under
  the turn, instead of coming back in the message box to run again from the start. A turn that
  never got going still gives the words back.
- **OpenBot reaches a Bot you run yourself, a plan's engine and MCP servers on a connection of its
  own**, so a second message a few seconds after the first no longer fails with "Couldn't reach"
  the Bot. A built-in
  Bot's tool calls are no longer lost under load.
- The AG2, Langroid and LangGraph harnesses call gpt-5.4 and newer, and the -pro and -codex
  models, on the Responses API; `COPILOTKIT_OPENAI_API=responses` or `chat` chooses one for every
  model in AG2 and Langroid.
  The Agno harness no longer sends Claude a `top_p`, which Claude 4.5 and 4.6 refused. The
  LangGraph harness keeps the kind of error Gemini and xAI name, and pins its model clients.

### Conversations

- **Group conversations name who sent each line**, by name or email, and "Someone who left" for
  someone no longer there.
- **A Bot's reply waiting to be shared says whose turn it is.** In a group, only the Bot's owner sees
  Open on it; everyone else reads "Waiting for <owner> to allow sharing this reply." A reply the
  owner declined to share reads "<owner> didn't share this reply. Nothing was sent." as a notice,
  not an error.
- **A Bot with nothing to say in a group stays quiet.** A message that names no Bot goes to every
  Bot in the group, and one that finds it isn't theirs to answer now leaves no line, where everyone
  saw "The turn finished without saying anything." in red under it. A retry doesn't run it again. A
  Bot that was addressed (a chip, an `@` and its name, a handoff, an answer to its question) and says nothing
  still fails, as in a one-to-one conversation.
- **Dictation in OpenBot Desktop** on a Mac falls back to the next language and region the Mac has
  when the page's isn't available, and says which to add. A browser says when it can't take
  dictation in a language.

### Admin

- **Admins see when everyone's Bots share one computer.** On a team's OpenBot whose Bots all run on
  one computer, Admin's overview and its Computers page say so, say it suits a proof of concept
  only, and say how to give each person a computer of their own. An OpenBot one person uses, OpenBot
  Desktop included, says nothing, because that computer is the person's own. Nobody but an admin
  sees anything new. The organization settings' read-only `context` gains `computerMode`
  (`per-person`, `shared` or `none`).

### Personal edition

- **OpenBot for one person asks once to be starred on GitHub.** In the personal edition only, once
  you have used OpenBot on three separate days, a card above the message box asks you to star
  OpenBot on GitHub, right after something goes well: you copy a Bot's answer, one of your
  routines finishes a run, or a long task finishes. Never right after an error, never on a team's
  OpenBot, and never beside the notifications offer. Either answer is saved to your account, so it
  is never asked again on any device. Settings > General keeps the link in a new OpenBot section.
  The preferences gain `dismissedNotices` (the notices you answered) and `noticesDue` (the ones
  OpenBot would show you now), and `POST /api/v2/organizations/{organizationId}/nudge-events`
  counts how many people were shown a nudge, followed it or dismissed it, with product telemetry
  on; see [TELEMETRY.md](docs/TELEMETRY.md).

### OpenBot Desktop

- **Connected to another OpenBot on a Mac works again.** In 1.1.0 the window showed only "This
  relay is for the OpenBot window", because the Mac's web view held back the sign-in cookie after a
  redirect.
- **A server that refuses to start says why at once**, in its own words, where the window waited
  three minutes and said it could not finish starting. Retry after fixing it starts clean, without
  the old refusal.
- **Retry waits for a back end whose services are still coming up.** When the server had stopped
  and some of the back end's services were still starting, Retry gave up on its first look and
  said OpenBot was running but not working properly. It now waits for them as it waits for a back
  end that is starting, and says that only if they are still not ready at the time limit.
- **Stop and Quit let the server finish first.** The server stops before the Bots and computers it
  is using, and a Bot's answer in progress ends as stopped, not as "Couldn't reach". Stop and Quit
  no longer cut each other's stop of the back end short, so Quit during a Stop on Windows no longer
  leaves it running. Stopping can take a few seconds longer.
- **An update checks this computer has room first**, before it stops or downloads anything, and
  says "OpenBot needs more free space to update" with the figures and Retry. A full disk reads as
  one plain line.
- **Status window:** Restart applies changes made to `.env`, it offers Start after Stop, and it
  shows Updating with no buttons during an update.
- **Launching OpenBot while it quits** opens it again once it has quit, where it stayed on Shutting
  down.
- **The first Start after Install** waits up to two minutes for the container engine, instead of
  sending you back to Install.
- On Windows, checking your saved setup no longer freezes the window while Windows finishes an
  update, and says so after five seconds.
- An update stopped after it updated your data says it didn't finish and that the next Start
  finishes it. An update to the release OpenBot already runs is not a failure.
- The first screen offers OpenBot (Self-Contained), and one OpenBot for Business card, Cloud or
  Self-Hosted, that books a call; connecting to an OpenBot at work is "Already have OpenBot at
  work? Connect to it." The update screen says the same.
- The step before a Composio sign-in shows inside the Desktop window.
- Get Troubleshooting Logs adds the speech log and the model provider's own error words, with
  secrets taken out.

### Running OpenBot

- **A server asked to stop finishes what it is doing.** It finishes requests and Bot answers in
  flight, closes live connections with 1001, and keeps an answer still running at the limit as
  stopped. `SHUTDOWN_KEEP_SERVING_SECONDS` (0 unless set) and `SHUTDOWN_DRAIN_SECONDS` (6) set how
  long; the chart's `server.shutdown` uses 5 and 25, and a pod's `terminationGracePeriodSeconds`
  becomes their sum plus 15. A second signal stops it at once.
- **A browser or database switched off in the OpenBot image stays off**
  (`EMBEDDED_COMPUTER=off`, `EMBEDDED_POSTGRES=off`, as the charts' server pods set unless
  `server.embeddedComputer` is on), where it was
  restarted about once a second. A computer that exits no longer leaves its virtual display
  running.
- **The `openbot-bundle` chart installs on Amazon RDS and other managed PostgreSQL.** There only the
  provider's extension role (`rds_superuser`, `cloudsqlsuperuser`, `alloydbsuperuser` or
  `azure_pg_admin`) can create pgvector, so on a database server of your own the bundle's setup Job
  gives OpenBot's role that extension role only while its migrations run on an empty database, and
  takes it back once they are done. The Job now also runs after each install and upgrade to do that;
  with `helm install --wait` it is the run straight after the install. A new
  `externalDatabase.intelligenceParameters` gives Intelligence connection parameters of its own,
  where its driver reads `parameters` differently from OpenBot's: on RDS, Intelligence needs
  `sslmode=verify-full&sslrootcert=/etc/cpki/rds-ca/global-bundle.pem`, and its images carry RDS's
  certificate bundle. Unset, it takes `parameters` as before.
- **A database certificate checked against a CA of your own works at start.** With
  `sslmode=verify-full&sslrootcert=<path>`, as Cloud SQL and Azure Database need, the server's
  migrations now check the same CA its connections do, where they failed with "self signed
  certificate in certificate chain" and the server never started. In the `openbot-bundle` chart,
  `setup.extraVolumes` and `setup.extraVolumeMounts` mount that CA for the setup Job, and on Azure
  Database the Job lends Intelligence's role `azure_pg_admin` until its pgvector migration has run,
  then takes it back. With `global.storageClass` set, the bundle makes the claim for Intelligence's
  object store with that class, so a cluster with no default StorageClass, such as a new GKE
  Autopilot cluster, installs.
- **The `openbot` chart's server waits for its database with nothing downloaded.** The init
  container that holds the server until the database answers now runs `openbot wait-for-database`
  from the image, with the server's own database client and TLS settings, and gets
  `config.extraVolumeMounts` as the server does. In 1.1.0 it fetched a PostgreSQL client from the
  npm registry in every pod, so on a cluster with no way out to the internet the server never
  started. It needs this release's image: the chart with an older `image.tag` doesn't start.
- **`helm install --wait` and `helm upgrade --wait` finish under Helm 4 and Flux.** The charts'
  Jobs are no longer deleted on a timer after they finish, which Helm 4 read as never ready,
  marking the release failed on a slow cluster. Each stays until the next upgrade replaces it.
- **Signed charts in a registry.** Every release publishes the `openbot` and `openbot-bundle`
  charts as signed OCI Helm charts, `oci://ghcr.io/copilotkit/charts/openbot` and
  `oci://ghcr.io/copilotkit/charts/openbot-bundle`, at the release's version, signed with the key
  in `docs/cosign.pub`. The release's `openbot-release.json` names each digest. Check one with
  `cosign verify` and install it by digest with no checkout, or let a Flux `OCIRepository` verify
  it.
- **Release and health from inside the cluster.** `/release` now names the database's newest
  migration. `RELEASE_STATUS_PORT` adds a second port that answers only `/release` and `/metrics`
  (requests, errors and latency per route, and whether the database answers), so a collector needs
  no `pods/exec` on the server. In the `openbot` chart, `server.internalStatus` (`enabled`, `port`
  9464, `allowFrom`) puts it on a ClusterIP Service of its own, `<release>-server-internal`,
  behind a NetworkPolicy that admits only those peers. A `RELEASE_STATUS_PORT` that isn't a port
  number, or is the API's own port, stops the server from starting.

### Smaller changes

- An admin's review list shows a person as soon as their own space is made, and a denied folder
  action lands in Activity after the attempt it denied.
- Mastra's mark is its current one.
- The OpenBot image reports the release it is. A release candidate's image said the release before
  it, so its pages sent `OpenBot-Client: web/<previous>` and an `OPENBOT_MINIMUM_CLIENTS` naming
  this release refused its own web app. `openbot release` prints it.
- A step a rule refused, or one that failed, shows its whole reason, wrapped, where it was cut off.
- A command id repeated in one management-agent heartbeat now runs once, and a malformed command
  no longer uses up its id, so a later valid command with that id is not dropped.

## 1.1.0

**Before upgrading.** Read these first: several of them change what a script, a proxy, a Compose
override or a Helm values file has to say.

- **Migrations run at start and do not go back.** The database moves on from
  `0088_approval_reviewer_guidance` to the migration `release-policy.json` names for this release,
  through the migrations that hold organizations, teams, agents and task runs. Among them,
  `0089_goal_ends_when_met` adds `ends_when_met` to `responsibilities` (false on every existing
  goal, so existing goals behave as before), `0090_routine_goal_linked_by_run` adds
  `goal_linked_by_run` to `routines`, and `0091_remote_mcp_oauth` adds `oauth` to `mcp_servers`.
  Because every existing routine starts with `goal_linked_by_run` false, a routine that already
  records a goal is read as made for that goal, including a broad routine that 1.0.x linked to a
  goal because one of its firings ran it: completing that goal now switches the routine off, and
  deleting the goal deletes it. Fourteen tables' rows move into new tables; the old tables are left
  in place and no longer written. Restore the backup taken before the upgrade to go back.
- **PostgreSQL needs two roles.** The migrations create two database roles that cannot sign in,
  `openbot_app` and `openbot_system`, grant them to OpenBot's login, and from then on OpenBot runs
  its queries as them, so PostgreSQL itself keeps organizations apart. OpenBot's login has to be
  allowed to create roles, or an administrator creates the two first; otherwise the migration
  stops with the SQL to run and changes nothing. Neither role may be a superuser or bypass
  row-level security. The server checks at start, and every few minutes, that its queries run as
  these roles and stops if they don't, so a connection pooler in front of PostgreSQL has to pass on
  the `role` start-up parameter. Compose and the `openbot-bundle` chart set this up themselves.
- **The earlier `/api/...` addresses are retired.** Every client of OpenBot's server now uses the
  one API under `/api/v2/` (below), and every earlier address the server doesn't keep answers 404.
  A script, integration or socket client that calls one has to move to the `/api/v2` address
  `api/openapi.yaml` or `api/asyncapi.yaml` lists. A reverse proxy or firewall that allows
  OpenBot's paths one by one has to allow `/api/v2/`, with WebSocket upgrades, and keep allowing
  the addresses listed under What stays outside `/api/v2` (below). The API now refuses, with a 400,
  a query parameter sent more than once where the spec takes one value, and a body that isn't valid
  JSON on the operations whose body is optional, as the spec says. Check-in usage refuses an empty
  `days=`, which it used to read as 7.
- **The personal edition admits only requests that carry its install token.** A script or tool
  that reached a personal OpenBot with no credentials is refused: give it an API key from
  Settings > API keys, or send the token in `X-OpenBot-Install-Token`. A single-user OpenBot in a
  container doesn't start without `OPENBOT_INSTALL_TOKEN`. OpenBot Desktop, `scripts/start.sh` and
  both charts' single-user mode make one (below).
- **The OpenBot images are checked with OpenBot's own key.** They are signed with the key in
  `docs/cosign.pub` (`docs/deployment.md`), and no longer carry a GitHub build attestation or a
  `sha-<commit>` tag. Deploy a version tag, or its digest from `container-images.json`.
- **Everything already in OpenBot lands in its first organization**, still addressed as `default`.
  Everybody is a member of it and admins are its admins. Nobody is signed out and no page address
  changes. Rules written for a directory group (permission switches, network policies, Bots
  published or pinned to a group, and shared app accounts' audiences) now name a team in that
  organization with the group's name and people, and the API answers them with `scopeKind`
  `team`. Names that differed only in case get a number, such as "Sales (2)". An OpenBot keeps one
  organization until `OPENBOT_MULTIPLE_ORGANIZATIONS` is set (below).
- **Kubernetes: the `openbot` chart no longer installs Intelligence.** A release on the 0.2 chart
  that runs the Intelligence the chart installed is refused at upgrade, and nothing in the cluster
  changes (below).
- **Compose: services and settings are gone.** SPIRE (`spire-init`, `spire-server`,
  `spire-agent`), the `agent-bot` and TypeScript `agent-langgraph` Bots, `BOT_PORT`, `BOT_IMAGE`,
  `AGENT_BOT_MODEL` and `WORKER_SHARED_SECRET` are gone, and nothing starts the `migrate` or
  `worker` service. A Compose override or script that names any of them has to drop it (below).
- **Running from a checkout pulls the published images.** `bash scripts/start.sh` no longer runs
  the server from the checkout, and the repository no longer builds OpenBot's images or holds the
  Helm chart (below).
- **OpenBot Desktop's back end moves to CopilotKit Intelligence 0.16.0-rc.13**, with the bundled
  CLI at `copilotkit@7334f7d` (below).
- **Settings and Admin are grouped differently** and several pages have new names (below). Old
  addresses and bookmarks open the new pages.
- **Everybody's theme starts on System.** A light or dark the app saved before is cleared, so
  somebody who wants OpenBot dark whatever the system says picks Dark again (below).

### Organizations and teams

- **One OpenBot can hold many organizations.** Set `OPENBOT_MULTIPLE_ORGANIZATIONS=true` on the
  server. Then everybody gets an organization of their own when their account is made, or at their
  next sign-in if they were here before; anybody signed in can create another; and people join an
  organization by invitation, where before everybody who signed in joined the one there was. Left
  unset, OpenBot keeps the one organization it has, as before. The personal edition always has
  one.
- **Each organization is its own.** It keeps its own Bots (a new one starts with its own copies of
  the starter Bots), conversations, apps and connections, Vault, skills, routines, approvals,
  settings, permissions, network policies, Activity, model usage, computers, memory and Learning.
  Its owners and admins run it, and to somebody outside it, it isn't there. Require SSO covers the
  whole OpenBot, so it is set in the first organization only; the admins named in
  `INITIAL_ADMIN_EMAILS` are admins of the first organization; and a Slack or Teams account, or a
  phone number, connects in one organization at a time.
- **Switch from the account menu.** It lists your organizations, your own marked, with
  Organization settings, Invitations and New organization where you may create one. Choosing one
  opens its home, and another open window follows when you come back to it. In the OpenDots,
  OpenDuet and OpenFuse skins, use Settings > Organization.
- **Owners, admins and members.** Whoever creates an organization owns it, only an owner makes
  others owners, and an organization always keeps an owner. Settings > Organization renames it
  (its id and slug stay) and lists its members, with their roles, Leave and Remove.
- **Invitations.** An owner or admin invites an email address as an admin or a member. The person
  needs no account yet, and the invitation lasts 7 days. OpenBot emails it when `SMTP_HOST` and
  `MAIL_FROM` are set, and otherwise Invite gives a link to pass on. The invited person sees
  Invitations in the account menu, with Accept and Decline, and the link works signed out and
  lands on the invitation after sign-in. With `SMTP_HOST` set, the server won't start without
  `MAIL_FROM`, with an invalid `SMTP_PORT` or `SMTP_SECURE`, or with only one of `SMTP_USER` and
  `SMTP_PASSWORD`; `SMTP_PORT` is 587 unless set, or 465 with `SMTP_SECURE=true`.
- **Removing somebody, with many organizations on, takes them out of that organization only.**
  They keep their account, API keys and other organizations, and Restore brings back their role
  and teams. Directory deprovisioning does the same. With one organization it works as before.
- **Teams.** Teams open from the menu under your name and from Admin > Organization. Owners and
  admins create, nest and delete them, a team's maintainers rename it and manage its people, and
  anybody can leave one. A team under another gets what its parent was given. Publish a Bot to
  teams or pin it for one, give an app or a skill to teams from its Admin page, set permissions and
  network rules per team, and name a team in a shared account's audience. Bot sharing no longer
  takes a new directory-group name.
- **Directory groups are teams.** With SCIM, each group in your company's directory is a team,
  marked as from the directory and kept in step with it. Its name and people can't be edited in
  OpenBot.
- **Every organization uses the deployment's one Intelligence project and key.** Creating an
  organization makes nothing in Intelligence.

### The model allowlist holds every run, and every run is metered

- **Only allowed models applies wherever OpenBot picks the model.** With it on, OpenBot refuses a
  run before it starts on a built-in Bot, on a Bot on the harness picked at setup, on a Bot that
  hands work to agents (judged on its own model), and on a task or routine run on one of OpenBot's
  own agents (judged on that agent's model, unless you picked one in that conversation). That
  holds in the browser and in every turn that runs without it: routines, Run now, goals,
  check-ins, follow-ups, tasks, Slack, Teams, text messages, group conversations and hand-offs
  between Bots. A Bot at its own address that picks its own model still runs, and is recorded
  against the list, as before.
- **A refused run says why.** A conversation shows the admin's sentence ("This Bot uses
  provider/model, which isn't an allowed model. Ask an admin to allow it."), where it could read
  as OpenBot failing to reach its backend. A task refused this way reads Couldn't finish and isn't
  tried again. A group message every addressed Bot refuses is turned away with the reason and
  nothing is kept; when only some refuse, the rest answer and each refused Bot's line says why.
- **Admin > Providers > Usage counts every run that reached a model**, background turns included,
  each in its own organization, where it counted browser runs and check-ins. A run on the harness
  picked at setup names the model OpenBot chose, where it was listed as unknown.

### One API

- **OpenBot has one API, described in `api/`.** `api/openapi.yaml` (OpenAPI 3.1) is the REST API
  and `api/asyncapi.yaml` (AsyncAPI 3.1) is every WebSocket channel. Every resource is under
  `/api/v2/organizations/{organizationId}/`, by an organization's id or its slug, and the first
  organization is `default`; your own organizations and invitations are at
  `/api/v2/people/me/organizations` and `/api/v2/people/me/invitations`. Errors are problem details
  (`application/problem+json`) with a stable `code`, lists page with `cursor` and `limit`, and
  every write takes an `Idempotency-Key` header. CI lints both files and fails a change that would
  break a client of the spec.
- **Every client is on it.** The web app, and with it OpenBot Desktop's window, the phone app and
  the OpenBot Recorder call the API through clients generated from the spec, for every area:
  Bots, conversations and tasks, routines, approvals, apps and connections, computers and
  browsers, Learning and memory, Vault, notifications, admin settings, organizations and agents.
  A test fails any new call to the server written by hand outside those clients.
- **What stays outside `/api/v2`.** Sign-in, SSO and SCIM (`/api/auth`), and the addresses a
  sign-in comes back to (`/api/plugins/oauth/callback`, `/api/plugins/arcade/verify`,
  `/api/identity/github/callback`); the chat runtime (`/api/copilotkit`) and the Intelligence
  gateway's client socket when OpenBot's server carries it (`/api/intelligence/client/websocket`);
  webhooks (`/api/events`, and `/api/delivery/webhooks` for text messages and OpenTag); what a
  Bot's harness and Intelligence call back on (`/api/agent-tools`, `/api/model-provider`,
  `/api/learning-model`); an outside app calling a tool as the signed-in person
  (`/api/plugins/call`); product events from earlier apps (`/api/telemetry`); a file's bytes
  (`GET` and `HEAD` of `/api/attachments/{id}`); the addresses OpenBot Desktop and the released
  1.0.2 and 1.0.3 shells call (`/api/desktop`, `/api/host-access/desktop`, `/api/capabilities`,
  `/api/me`, `/api/recorder/connect-codes`); and `/health`, `/release` and `/.well-known`. The
  earlier sockets at `/api/channels/events`, `/api/computers/{botId}/stream` and
  `/api/computers/{botId}/terminal` are gone, and every other earlier address answers 404.
- **Watching a run takes a join token.** A client asks
  `POST .../conversations/{conversationId}/join-tokens` for a token that works once, for about half
  a minute, with the address and topic to join.
- **API keys and OAuth, for anything that is not the web app.** A signed-in person can make API
  keys (`obk_...`, sent as `Authorization: Bearer` or `x-api-key`). A key acts as that person in
  every organization they belong to, on `/api/v2` and on the socket a run streams on. Apps sign
  people in with OAuth 2.1 and PKCE: access tokens last an hour and work on `/api/v2` and the few
  addresses outside it the spec names, and refresh tokens rotate on every use. An app names its
  organization with the `OpenBot-Organization` header (id or slug) at those addresses, and works
  in the person's own organization without it. Each key may make 600 requests a minute, and past
  that gets a `429` problem with `Retry-After`. Neither a key nor an app can list, make or revoke
  API keys or sessions: that takes a signed-in session. An app's token needs `computers:write` to
  type or click on a Bot's screen or terminal, and with `computers:read` it only watches. With one
  organization, removing somebody deletes their keys and their apps' sign-ins. OpenBot on one
  computer for one person has no OAuth, and has API keys of its own (Personal edition, below).
- **The API holds requests to the spec.** A request body with a property the spec doesn't name is
  refused with 400, at any depth, and so is text the database can't store, such as a NUL
  character, where several addresses answered 500. Roles are `owner`, `admin` and `member`. Every
  answer carries `Cache-Control: private, no-store` and `X-Request-Id`. An `Idempotency-Key`
  replays its first answer for 24 hours, except one that held a password, a code, a token or what
  was on a Bot's computer, which is answered `ANSWER_NOT_KEPT`. A query parameter sent more than
  once where the spec takes one value is refused with 400, where the first value was kept, and so
  is a body that isn't valid JSON on the operations whose body is optional (approving an app access
  request, replacing a Bot's grant, replacing a goal trigger's secret), where it was read as no body.
- **Settings has an API keys page.** Under You, a signed-in person lists their keys, creates one
  by name and revokes one. A new key is shown once, with Copy. OpenBot on one computer for one
  person has the page too, for its one person (Personal edition, below), and OpenBot Desktop
  connected to an OpenBot elsewhere opens the page in your browser.

### A Bot hands work to tasks and agents

- **A Bot can hand a piece of work to a task and keep the conversation short.** It says in a line
  what it will do, and a task card follows in the conversation. The card shows Working, Needs you,
  Done, Couldn't finish or Stopped, how long the task has worked and when it last did something,
  and Open thread. When the task finishes, its result is posted in the conversation whole, with
  any chart, table or card it drew. A task waiting on you says so in one line with a link to its
  thread, and the thread opens with "Sent from" the conversation that asked, as a link back. Bots
  are told to hand off only work the person asked for.
- **Stop a task, or steer it.** A working or waiting task has Stop on its card, on its row on the
  Bot's Activity page and on the Needs you board. Steps it already finished stay done, and it reads
  Stopped, not as a failure. Type into a task's thread to change the work, and the card in the
  conversation that started it shows "You told it: ..." under it, and the Bot there reads what you
  told the task on its next turn. A turn you run in a task's thread marks it Working, and its
  answer is posted in the conversation that asked. Ask the Bot to add to a task or stop one, and
  its answer is drawn as that task's card; when your words fit no task or several, it asks which.
  A stopped task is never tried again, and the conversation that asked is told how many steps had
  finished.
- **Agents.** A new Agents page in the main menu lists the agents Bots hand work to: one that runs
  in OpenBot on a model you choose, or a custom agent at an address, private to you or shared with
  the organization by an admin. A Bot's Agents page has a **Hand work to agents**
  switch. On, the Bot hands work to an ordered list of agents, the first being its default, with a
  model of its own and optional instructions for how it hands out work. Off, it works as before,
  and every existing Bot starts off. A task's card and thread name the agent doing it.
- **See what a task did.** In a task's thread, each turn's steps fold into one row, "Worked for
  52s", which opens to every step; the time counts the turn's own run, not time spent waiting on
  you. Anything waiting for your approval stays in view. A Task details pane beside the thread shows
  who ran it and on which model, its outputs, sources and the computer it used.
- **Finished tasks leave Needs you.** A task a Bot handed off that has finished drops off the Needs
  you board, since its result is already in the conversation. A Bot's Activity page groups its
  work by where it stands (Needs you, Working, Scheduled, Done, Stopped, Failed, Recurring), hides
  empty groups, and lists the task threads it opened with a link to the conversation that asked.
- **A task's card keeps up.** It re-reads its task when the conversation's work changes, so a task
  that carried on after Done no longer stays Done until a reload, and an open card no longer falls
  seconds behind while several conversations work. A task waiting to try again after a passing
  failure says until when. A task thread picks up a turn OpenBot's server continued in it, with
  any approval that turn stopped on. A step cut off mid-run reads "interrupted".
- **Shorter reports of finished work.** A Bot that finishes a job, itself or in a task, is told to
  say what it did, with the link, in a few sentences and no list, then at most one sentence on
  what to check, and to call anything it inferred rather than read unconfirmed.
- **"The last day" means the last 24 hours** when a Bot hands work to a task. Bots are told to give
  a time window counted back from now, never "since" yesterday's date.
- **A task tries again only when it could help.** A failed turn is sorted first. A passing failure
  (a rate limit, a provider or app outage, a timeout, a restart) is tried again after a wait, the
  one the provider asked for when it named one, up to three runs. A lasting one (a refused key,
  sign-in or permission, an admin's rule, your no) is not tried again. A built-in Bot sends each
  model request once under a task's turn; Bots on the LangChain and Claude Agent SDK harnesses keep
  their own retries. A task that gives up says what was and wasn't done.
- **A task makes an app change once.** A change is recorded before it is sent, so a task retried,
  timed out, picked up after your answer or after a restart doesn't send it again. A change whose
  outcome is unknown isn't sent again without checking the app, and a task that couldn't finish
  names the changes it sent but couldn't confirm.
- **A task that needs you waits for you.** Asked to take over the Bot's browser, type a secret or
  sign in, a task reads Needs you, and carries on once you answer. Waiting for an app, Request
  access keeps it Working while an admin decides: a dismissed request reads Couldn't finish, a
  withdrawn one Needs you, and once the app is given the task carries on by itself.
- **Task results arrive in order, and find you when you're away.** Results land in the
  conversation that asked in the order the tasks finished. If that conversation is still unread a
  few seconds later, OpenBot tells you once by push, Slack or Teams. A result that can't be written
  yet is tried again, further apart each time, for up to a day. A routine set up in a task's thread
  belongs to the conversation that asked.
- **Work carried on after an approval continues at once after a restart or deploy**, where a task
  could read Working for up to 15 minutes.
- **A Bot finishes a long list with subagents instead of stopping partway.** One answer could start
  five subagents in all, so a Bot given twelve accounts or documents to work through ran out after
  five and did the rest itself, one by one, or left them. Now up to 10 run at once and any more
  wait their turn, up to 100 in one answer, and a Bot past that is told to do the rest itself. Both
  numbers are settings, `BOT_SUBAGENTS_AT_ONCE` and `BOT_SUBAGENTS_PER_ANSWER`, and in the Helm
  chart `config.subagents.atOnce` and `config.subagents.perAnswer`.
- **A task shows once in the conversation that asked.** A result posted right under its own task's
  card no longer repeats the task's title and link, which the card already has. A result that
  lands after something else keeps them, so it still says which task it is. A stopped task's
  result reads stopped, where it showed a green check.
- **A subtask that called no tool says "Answered directly"**, where its line in the task thread
  said nothing and the Bot reported it took 0 steps. Task details says how long the task worked.
- **A long run that finished keeps its answer.** On Bots on the Claude Agent SDK harness, about one
  multi-step run in 20 ended with "The Bot stopped before it finished answering" though the work
  was done, and a task tried again after that kept the first try's failure line. A failure a task
  will try again is now said only if the last try fails too.

### Conversations

- **Bots talk about their work in plain words.** They are told never to name a tool, a function or
  an app action's code name, never to say how their tools are found or loaded, and never to quote
  an error the way a tool gave it, so a reply says "the Teams post didn't go through", not "No such
  tool available".
- **A conversation keeps its name** when it and a subagent's conversation are named at the same
  moment, where the sidebar could go back to calling it by its first message until a reload.
- **Maths draws as formulas.** LaTeX a Bot writes (`\( \)`, `\[ \]`, `$$`) is drawn as formulas in
  replies, task threads, cards, group conversations, tool results and skills, where it showed as
  source. A single `$` stays a dollar sign and code stays as written. A wide formula scrolls in its
  own block. The renderer and its fonts load from OpenBot itself, the first time a formula
  appears.
- **Pick the model on the home screen.** The home message box has the model picker. Your pick is
  saved with the conversation of whichever Bot answers. A Bot that hands work to agents, or runs on
  an agent of its own, doesn't take the pick, and a notice says so with Open Agents.
- **A model nothing answers at says so.** On Bots on the LangChain and Claude Agent SDK harnesses,
  the Personal Assistant among them, an AI model address with nothing listening, a host that
  doesn't exist or one that never answers ends the turn with "OpenBot couldn't reach the AI model
  at host:port" and what to check, where it said only that the Bot stopped before it finished, or
  read as the provider refusing. Only the host and port are shown, never a key or password in the
  address. On the Claude Agent SDK harness it can take about three minutes, because Claude Code
  retries the connection first.
- **Attach files before a new conversation's first message.** On the home screen and New
  conversation, files you pick, paste or drop go with the first message, so the Bot reads them on
  that turn. If a file is refused, your words and files go back in the box with the reason. A group
  conversation's first message still takes no files.
- **A file you attach stays a file once the Bot answers.** On a Bot that runs behind an AG-UI
  address, such as the Personal Assistant on LangChain, a text file you sent turned into one block
  of its own contents when the answer finished, and an image's thumbnail disappeared. The message
  now keeps the file as you sent it, during the answer, after it and after a reload. Messages
  already turned into text stay as they are.
- **Switching back to a conversation the Bot is working in shows it working.** Leave a
  conversation while the Bot works and come back in the same window: it could be empty, with no
  sign of the Bot, until the whole answer appeared at once. The conversation now picks the work up,
  the answer streams in, and a message typed meanwhile waits for the turn, as it does when you
  never left.
- **A conversation that went quiet ends instead of running forever.** When a run sends nothing for
  45 seconds, the app asks whether it is still going. If it isn't, the turn ends and what was saved
  is shown, with "Send a message to carry on"; if nothing can say, it says OpenBot lost touch with
  the Bot. Before, it showed Running and Stop for good. Opening a conversation while the live
  updates aren't answering now opens it normally after a few seconds, where it stuck with no
  history.
- **A Bot no longer does an app change twice after you answer an approval.** When a built-in Bot
  asked for several app changes at once and one waited for your Allow, the Bot was told the others
  had not run, and did them again. It is now told what they did. And when the conversation can't
  be carried on after an approved action, the step says what came of the action, and the Bot's
  next turn gets that result.
- **Replies fit the question.** Bots are told to answer "Can you...?" with a yes or no and an
  offer, to claim only what their tool results show, to try an empty search another way before
  saying nothing exists, and to ask which one when a name fits more than one person or thing,
  never to pick. When a lookup finds several, OpenBot holds back the first change that would use
  one of them until the Bot has asked.
- **Allow once is for the action you saw.** It lasts ten minutes from your answer. If the action
  changed, or the time passed, nothing is done and the request comes back to you with a line
  saying what changed.
- **Share approvals show everything that will be sent.** The card carries the whole text, with Show
  all, where it was cut at 280 characters; in Slack and Teams it shows who will read it and the
  text, up to 2,000 characters. A hand-off you decline, or one refused after Allow, leaves its task
  Couldn't finish. A Bot on OpenBot's own harness that hands work to another person's Bot asks with
  the card instead of stopping.
- **A reply a Bot posts on its own shows in the conversation you have open**: from a routine, a
  goal, a follow-up, Slack, Teams, a text message or the phone app, or a turn carried on after a
  sign-in, an approval or in a task, even when it repeats an earlier reply word for word.
- **A computer step that finds the computer waiting on you in another conversation says so**,
  where the turn waited with nothing said.
- **A finished reply stays where it was written.** Scrolling down once a reply had finished could
  drop it from under your question onto the message box.
- **Slack mentions in a Bot's reply show as names**, never as `<@U...>` ids. `@here`, `@channel`
  and `@everyone` read as in Slack.
- **A failed app call draws as failed**, and an app's answer draws without its leading "Ran:" line,
  so its JSON renders as JSON again. A long app action is named by its whole name, not a shortened
  one with a hash.
- **Hand over the browser when you ask.** Asked to let you take over the browser or type a password
  yourself, the Bot hands you the browser rather than showing the one-field secret box.

### Bots and apps

- **Mastra can be added as a Bot or as an agent.** New Bot and a Bot's add-agent sheet list Mastra
  among the frameworks. Give the address of your Mastra server itself, not an AG-UI route: OpenBot's
  server checks it against Mastra's own API before saving, and says under the address why when it
  can't. The server has to run one agent.
- **Add any MCP server by its address.** Connections has Add server: give a remote MCP server's
  https address and OpenBot asks it how it is reached. A server that signs people in has each person
  connect their own account; one that needs a key takes a key, which in the team edition only an
  admin can give. With the MCP allowlist on, an admin approves the address first, and allowlist
  entries can now be addresses. A tool the server marks read-only, and not destructive, counts as
  a read, so it doesn't ask where changes ask; rules you or an admin wrote still apply. Signing in
  to a server needs `OPENBOT_PUBLIC_URL`. `OPENBOT_ALLOW_LOOPBACK_MCP=1` admits a server on this
  machine, for development only.
- **A Bot makes an app change once per turn.** The same change asked for twice in one turn is made
  once, and the second call gets the first one's result. A change whose outcome is unknown, after a
  timeout or a dropped connection, isn't sent again until the Bot has read that app. This holds
  across server replicas. Arcade and Composio actions are sent once everywhere. Asking again in a
  new message does it again.
- **A Bot stops repeating an app call that keeps failing.** Once the same call, with the same
  arguments, has failed twice in a turn, OpenBot stops sending it and tells the Bot to change it or
  do it another way.
- **Every app answer tells the Bot what happened.** It opens with OpenBot's line saying whether the
  call ran and what changed, ran read-only, partly ran, or failed, with the kind of failure and
  what to try. A value the model writes as text where the app's schema names a number, a true or
  false, an object or a list is sent in that type.
- **Built-in Bots finish longer app tasks in one turn.** A chat turn has 40 model steps, and 8
  more when the Bot searches its tools, where it had 8 and 2.
- **Finding the right action among many.** Tool search weighs the apps a conversation has named or
  used, and a Bot at an address is given OpenBot's tool search when it holds more actions than one
  request carries. The most-used actions of Gmail, Google Calendar, Google Sheets, Google Drive,
  Slack, Notion, Linear and HubSpot carry OpenBot's own descriptions, and `OPENBOT_TOOL_GUIDES`
  names a JSON file that replaces, adds or removes them. With several large apps connected, a
  message no longer fails with "Runtime info request failed".
- **Payments ask by what the action is, not what it writes.** A Google Sheets row that says
  "Payment due" is no longer treated as paying money. An action named for a charge, payment,
  refund, payout, transfer, checkout or order, or one that fills a field such as `card_number` or
  `iban`, still always goes to the person.
- **A Bot's computer has Python.** Python 3 with openpyxl, pandas, python-docx, python-pptx,
  matplotlib, pypdf, pdfplumber and reportlab is installed in the Bot's computer and in OpenBot
  Desktop's folder sandbox, and built-in Bots are told what their computer can run.
- **Standing instructions reach Bots on OpenBot's own harness.** A Bot on the harness picked at
  setup, and the managed Bot, follow your standing instructions, after OpenBot's own rules. A Bot
  at an address an admin added is never sent them.
- **A person can only allow a Team Bot an app it uses.** Allowing it to use your account for any
  other app is refused with "That app isn't one this Bot uses.", where the answer was kept and took
  effect without asking on the day the Bot was given that app.
- **Turning on many of an app's actions for a Bot saves in one step.** Activity records one row for
  the actions turned on and one for those turned off, each naming its actions, where it had a row
  per action; a script that reads the audit trail row by row sees fewer rows.
- **A model key added in Vault is one the Bots use.** Add key for a model asks only which provider
  it is for, starts on the one the Bots run on, and says whether the Bots will use it. A key saved
  this way is filed where the built-in Bots read it, where before it could be saved under a name
  nothing read.
- **Claude Agent SDK Bots.** App actions with names past Anthropic's 64-character limit can be
  called. OpenBot's own tools and tools already used load up front. A turn that searches its tools
  in the same step as an app call finishes its answer, where it ended with none. Behind a gateway
  (`ANTHROPIC_BASE_URL`), tool search is on, so a request no longer carries every app tool; a
  gateway that can't pass tool search on needs `ENABLE_TOOL_SEARCH=false`, which Compose hands to
  the harness. A task on this harness is sent the app actions its brief names and finds the rest
  through OpenBot's tool search, where it could be answered "No such tool available".
- **LangChain Bots.** A call to a tool not offered for that step is handed back to be answered
  instead of ending the run. An OpenAI model that takes tools only through the Responses API is
  called there behind `OPENAI_BASE_URL` too, where every run with a tool was refused.
- **A Bot's computer starts when its Screen is opened**, as it already did for its Terminal, and
  Activity names a computer turned off while idle and turned on again. Where OpenBot has no
  computers for Bots, Admin's Computers, a Bot's Computer page, the Computer panel and saved logins
  say so, where the panel waited minutes and then said it couldn't show the screen. Opening or
  reading a conversation no longer starts a stopped computer or keeps an idle one running.
- **A Bot's shell and browser are steadier.** A command with an unclosed quote comes straight back
  instead of waiting out its whole timeout, a deep folder's prompt no longer shows as the last line
  of a command's output, and Forward pressed right after Back is no longer refused as a page that
  didn't load.
- **Activity on a Bot's computer reads plainly.** Steps are named by their control, every row keeps
  its time across a reload, and an allowed step says how it was allowed. A Bot's browser steps are
  listed as before.
- **Folders granted to a Bot on OpenBot Desktop say what failed.** A command that fails returns its
  exit code and output, with a hint when the sandbox is the cause; a timeout or out-of-memory stop
  says so; long output keeps its end; and when nothing ran it says what to do. An approval answered
  after OpenBot stopped waiting runs nothing and says so, dialogs show one at a time, their time
  starts when they show, and choosing a folder a Bot already has reuses its grant. An approval left
  unanswered no longer ends the folder's grant, so later commands there still ask, where each came
  back "Host grant was revoked.".
- **Connecting an app through Composio says who Composio is first.** Before the sign-in for Gmail,
  Google Calendar, Slack or another app from the directory, OpenBot shows a step that names the
  app, says Composio is the service that holds OpenBot's app connections, and says the next page
  will ask you to allow Composio, which is expected (for Slack, so is "App not approved by Slack").
  It moves on after 5 seconds, or at once with Continue now, and Cancel stops it. On OpenBot
  Desktop, the page your browser comes back to says "Gmail is connected" (or that it couldn't
  connect) and counts down 5 seconds before handing you back to the window, where it went at once.
  Arcade, apps that take a key and the apps OpenBot signs in to itself are unchanged.
- **An app call with a parameter the action doesn't take is refused before you're asked.** The Bot
  is told the parameters the action does take, so you approve the corrected call once, where a
  Slack post sent with the wrong field could ask you twice.
- **Arrow keys in a dropdown on a Bot's computer count from the top.** The computer's screen
  pointer sat in the middle of the screen, and a list that opened under it could move the choice,
  so two presses of the down arrow could pick the wrong option.

### Pages and routines

- **Pages are grouped by the eight things a Bot has, and some have new names.** A Bot has
  Conversations, Routines, Memory, Skills, Apps, a Computer, Approvals and Activity
  (`docs/how-openbot-works.md`), and a Bot's page, the main menu and Settings, and Admin now
  list them in that order. What moved:
  - **Vault**, under Settings, holds your saved logins and your keys. It replaces Saved logins,
    Passwords and Credentials.
  - **Routines**, **Memory** and **Skills** are in the main menu beside Bots and Connections,
    because they are things you make and come back to. Teach a Bot is no longer in the main menu:
    open it from the Skills page.
  - **Connections has two sections.** **Your apps** lists what your Bots use. **Add an app** lists
    everything else, the apps that need a key included, and ends with Browse apps. The count and
    **Show apps that need setup** are gone, and so is Routines, which every Bot already has.
  - **Skills** holds the skills you wrote, the skills learned from your recordings and the
    ones waiting for your review. It replaces Capabilities > Skills and Settings > Learning.
  - **Settings > Computer** is one page. Browsers and This computer are sections of it.
  - **Routines** is one list of routines, goals and check-ins, for one Bot and for every Bot.
  - In Admin, Plugins is now **Apps**, Audit is **Activity**, Credentials is **Vault**, and
    Check-ins are under **Routines**. The Team group is now **Organization**, with People and
    Teams. Settings has Organization, and API keys under You.

  Nothing was removed, and every old address opens the page that replaced it.
- **One New routine screen for routines, goals and check-ins.** New routine no longer opens a menu
  of Routine, Goal and Check-in. One screen, in sections, asks what to do, whether the Bot should
  act for you or only tell you, what starts it (a schedule, an event such as a GitHub issue
  opening, or now, once) and, optionally, when it is done. A schedule with nothing in Done when
  makes a routine; an event, or anything with Done when, makes a goal, shown as one Goal row with
  its schedule under Starts; Only tell you makes a check-in. A goal can now be saved with no
  outcome.
- **A goal can end when its outcome is met.** A goal made with an outcome is completed by the run
  that meets it, and completing a goal switches off the routines that run it. A goal that repeats
  with no outcome is still ended only by you.
- **Every routine, goal and check-in opens on a page of its own.** A row on Routines is a link to
  `/routines/goals/<id>`, `/routines/schedules/<id>` or `/routines/check-ins/<id>`, which can be
  opened in a new tab, and the page's back link returns to the list it came from. Each page holds
  what its dialog held, and Delete returns to Routines. A goal can be deleted, and deleting it also
  deletes every routine that runs it, unless one still runs another open goal or only ran it on
  some of its firings (below).
- **Routines say what starts a goal in words**, such as "When a GitHub check finishes", and keep
  the exact event under them on the goal's page. Check-ins say "Next check in 24 hours" rather
  than a date and time.
- **A Bot's Routines row counts what the Routines page lists**: a goal and the routine that runs it
  once, and the check-ins that are on.
- **Completing or deleting a goal does the right thing to its routines, whatever the goal is called
  now.** A routine made for a goal is switched off when the goal is completed, even after you
  renamed the goal. A broad routine that only sometimes runs a goal ("Summarize my inbox, and if a
  release shipped run the goal") keeps running when that goal is completed or deleted, and loses
  only the link. A routine is never linked to a goal that is already complete or paused. A routine
  made before 0.3.3 runs a goal only where its instruction clearly does, not wherever it quotes the
  title. And a Bot is told never to make work you want every time end when it is met.
- **Fixes to Routines and New routine.**
  - A goal made to start **Now, once** with a Done when ends once that is met.
  - Routines are read again every 10 seconds, as goals already were, so a goal a run completed no
    longer shows its schedule on until the page is opened again.
  - New routine no longer takes over a check-in the Bot already has: Create says so and nothing
    changes. Accepting a Bot's offer still turns a matching check-in back on.
  - **Create routine** stays enabled while a field has a message. Pressing it moves to the first
    field with one, and a screen reader reads each message with its field.
  - A routine that runs a goal, listed on its own, says "Runs a goal" where it showed the
    instruction written for the Bot.
  - When your browser's time zone isn't one OpenBot knows, New routine says to ask your Bot to set
    the routine up.
  - The Routines page no longer warns that routines aren't running: that was for a deployment with
    no worker, which is no longer a state.

### Finding things

- **Cmd/Ctrl+K opens a command palette** anywhere signed in. It finds pages, Bots and
  conversations and opens them; it can't send, approve, run or delete anything, and it never lists
  a page you can't open. In a Bot's browser the shortcut goes to the browser.
- **Searching conversations searches all your history on the server**, by name and recent
  messages, instead of only the conversations already loaded in the sidebar, with the
  conversation list's own rules for who can see what.

### Personal edition

- **Only requests that carry the install's token are let in.** OpenBot Desktop makes the token
  once per install and keeps it in the system's credential store, never in `.env`, and it stays the
  same across restarts, upgrades and a put-back to an earlier version. Compose hands it to the
  server alone. The window enters once through an address that leaves it a cookie, and a program of
  yours sends `X-OpenBot-Install-Token`. A request without it, a Bot's own computer included, is
  refused, and a browser refused this way shows "Open OpenBot from its app". `scripts/start.sh`
  makes the token, writes it to `.env` and prints the entry address as its Ready line, and both
  charts' single-user mode make one and keep it across upgrades. An app sign-in that ends in your
  browser hands back to the window, which finishes it. The team edition is unchanged.
- **API keys work in the personal edition.** Settings > API keys lists, creates and deletes your
  keys, where it said "Couldn't load your API keys". A key works on `/api/v2` only, is shown once,
  can't make a key, and needs no install token.
- **Admin is in the personal edition too**, under your name. Its pages open where they used to
  send you to Settings. Providers, model usage and check-in history show your own Bots. Pages and
  controls that only apply to a team say "This applies when OpenBot runs for a team." with a way to
  OpenBot for Business.
- **Connections lists the search providers, GitHub and Composio's apps.** The built-in Google Drive
  and Notion are no longer offered, because Composio carries both. One already added stays listed
  and keeps working.
- **New routine doesn't offer Slack** as an event source: the personal edition has no Slack, so a
  goal it started never ran.
- **A personal owner is never told to ask an admin.** Stopped routines say to restart OpenBot, a
  Connections page that couldn't load offers Retry and Setup, and a Bot's Apps page with no app
  connected says "Connect one on Connections." with a link.
- **OpenBot for Business opens in the app.** Meet OpenBot for Business, Book a call and the link
  about a computer for each Bot open a dialog with the booking calendar, instead of a website tab.
  If the calendar can't load, Book a demo opens the page in your browser.

### OpenBot Desktop

- **A first install no longer stops at "Connecting OpenBot" when your home folder is a git
  repository.** On a Mac whose home folder is a repository that ignores everything, a common way to
  keep dotfiles, setup stopped with "Setup stopped partway through with an error", and Retry failed
  the same way every time: git looked up from OpenBot's folder into the home repository, whose
  rules hid OpenBot's own files. Setup now keeps git to OpenBot's folder. A repository you keep in
  OpenBot's folder itself is still read.
- **A setup step that stops offers its troubleshooting logs.** When Finishing setup or Starting
  OpenBot stops with an error, Copy logs and Save to a file are under Retry, where the card said to
  copy the logs below and showed none, and the logs now say why the connect step stopped.
- **OpenBot Desktop can connect to an OpenBot that runs somewhere else.** At set-up choose
  **OpenBot for Business**, or later Settings > Computer > **Connect to an OpenBot**, which stops
  OpenBot on this computer first. Type the https address of your company's OpenBot. Nothing is
  installed or downloaded, and no CopilotKit account, license or model key is asked for: you sign
  in in your browser, and the app keeps the sign-in in Keychain or Windows Credential Manager,
  never in a file. While connected, Start, Stop, Status, model keys and local folders for Bots are
  not shown, Quit only closes the app, and you can switch organizations. Settings shows where you
  are connected, with Sign out and **Use OpenBot on this computer instead**, which loses nothing.
  It needs an OpenBot of this release or later, and refuses one set up for one person on their own
  computer. Setup's big downloads now start when you press Install, not when the first screen
  opens.
- **OpenBot Desktop is one address.** With CopilotKit Intelligence on the same machine, the app
  used to open a second connection, straight to Intelligence's gateway on a port of its own. It now
  opens everything on OpenBot's own address: the server carries that socket
  (`INTELLIGENCE_GATEWAY_PROXY`, which `docker-compose.yml` turns on for a gateway on this
  machine). Nothing is moved or rewritten in an installation; the change takes effect at the next
  Start. An Intelligence somewhere else, managed Intelligence among them, is reached at its own
  address as before. OpenBot run from a checkout (`scripts/start.sh`) does the same only when
  `OPENBOT_PUBLIC_URL` is set, and otherwise keeps the gateway's own port.
- **The first setup screen says what Self-hosted needs**: a Mac or a 64-bit Windows PC, 16 GB of
  memory, 4 CPU cores and 40 GB of free disk.
- **Setup waits for room on a full drive instead of stopping.** It pauses with how much is free and
  Try again, checks every 10 seconds, and carries on by itself once there is room.
- **A Podman machine too small for setup is resized for you on a Mac.** Setup needs 4 CPUs and
  4 GB of free memory. The row now says what your machine lacks ("Your Podman machine has 2 CPUs.
  OpenBot needs 4."), and **Resize my Podman** stops your machine, raises what is short (at least
  6 CPUs or 8 GB, never more than your Mac has), starts it again with the containers that were
  running, and carries on. If the resized machine can't download yet, it says to check your
  internet connection and Retry. Where OpenBot can't resize it, the fix is numbered steps, each
  command with Copy. Setup's messages count CPUs in all, as setup does.
- **A 4-CPU Docker or Podman no longer fails setup because something else is running in it.** The
  CLI counts the engine's CPUs rather than those left free. Memory and disk are still measured
  free.
- **A first setup that stops in its image download carries on by itself once**, as Retry would.
- **An OpenBot whose saved data is gone says so, and starts fresh.** When OpenBot's Podman machine
  was removed (`podman machine reset`, a WSL unregister, or an older version uninstalled with its
  data), every start stopped at "Setup stopped partway through with an error", and Retry did the
  same. OpenBot now says plainly that its saved data on this computer is gone, with your Bots and
  conversations, and offers **Start fresh**. Your sign-in and AI connection stay.
- **OpenBot starts and stops more reliably.**
  - Retry and the next Start run an unfinished back end update again when it left OpenBot running
    but not working.
  - OpenBot starts again by itself after an update; only your own Stop keeps it stopped.
  - Retry starts OpenBot's engine when it stopped under a running OpenBot, where only Quit and a
    relaunch helped.
  - A Podman machine that says it is running but doesn't answer is stopped and started again.
  - A back end that refuses to start straight after a Quit is asked again twice before setup
    fails.
  - When the engine stops under the open window, the window shows OpenBot as stopped, with Start.
  - Quit and Stop treat a stopped Podman machine as nothing left to stop, and the last run's
    shutdown notice clears once Start runs.
  - After an update, the previous release's images are removed, freeing about 3 GB.
- **Your default Podman connection is kept** whenever OpenBot makes, starts or removes its own
  machine. Removing it could move your default to another of your machines.
- **Windows.**
  - Uninstalling with its data no longer breaks the next install: the uninstaller stops OpenBot's
    containers first, and an installation already stuck at "Opening OpenBot" is repaired at Start,
    by clearing only the port rules a removed OpenBot machine left behind.
  - A lone Alt or F10 no longer freezes the window until a click.
  - The title bar is dark from the first frame in dark mode, and follows every theme change.
  - After an update OpenBot opens in front, or flashes in the taskbar where Windows won't allow
    that.
  - While WebView2 installs, the installer says so in plain words, and after Finish the window
    shows "Getting OpenBot ready" rather than a blank white window.
  - A fresh install no longer waits about two minutes on "Output folder".
- **Mac.**
  - Get Troubleshooting Logs... no longer quits the app after saving the file. While the logs are
    gathered, the menu says Gathering Logs....
  - The window opens on OpenBot's own background, with no grey and white flash.
  - The window's buttons no longer cover a skin's controls, and a press anywhere along a skin's
    top bar moves the window.
- **A maximized or full-screen window reopens as it was**, and each Bot has one color everywhere.
- **OpenBot Desktop 1.0.2 and 1.0.3 can start an installation a newer version updated.** For one
  release, `container-images.json` names `agent-bot` and `agent-langgraph` again, both as the
  server image, and `docker-compose.yml` defines two services of those names that nothing starts.
  Those, the `worker` and `migrate` services below, the two commands they run in the server image
  and the `routine_sweeps` table are all dropped in the release after.
- **CopilotKit Intelligence 0.16.0-rc.13.** The bundled CLI moves to `copilotkit@7334f7d`, so
  OpenBot Desktop's back end runs Intelligence 0.16.0-rc.13.
- **A second OpenBot Desktop can run beside an installed one**, for testing, with
  `OPENBOT_DESKTOP_PROJECT` set to another Compose project name.

### Running OpenBot

- **The server migrates and does the scheduled work itself.** It applies its own migrations when it
  starts, and fires routines, cleans up unsent attachments and suspends idle computers in its own
  process. Nothing starts the `migrate` or `worker` Compose service, nothing waits on `migrate`,
  and the server is no longer handed `WORKER_SHARED_SECRET`. `docker-compose.yml` still defines
  both services for this one release, doing nothing, behind its `x-openbot-scheduled-work: server`
  line. OpenBot Desktop, `bash scripts/start.sh` and `bash scripts/stop.sh` remove the `worker` and
  `migrate` containers an earlier release left, and run an earlier release's file as it requires.
  `bun scripts/update.ts local apply` updates to and from a release of either kind, and
  `bun scripts/update.ts kubernetes` accepts a chart whose server applies its own migrations.
  With several replicas, one leads and decides which routines are due, and every replica runs
  routine turns; each server keeps two PostgreSQL connections of its own for this, beside its pool.
  `STAGED_ATTACHMENT_HOURS` sets how long a file attached but never sent is kept: 24 hours unless
  set, and it must be above 0. A computer suspended, used again and left idle is suspended at the
  next sweep, and several replicas starting together on a new database all come up, where one
  could stop on a duplicate key.
- **One image runs the server and every Bot's computer.** A release publishes
  `ghcr.io/copilotkit/openbot` and `ghcr.io/copilotkit/openbot-supervisor`, for amd64 and arm64.
  The server and the computer run from the one `openbot` image, each with its own command
  (`/app/bin/openbot server`, `/app/bin/openbot-computer`). `SERVER_IMAGE` and `COMPUTER_IMAGE`
  still name the image for each service. The computer's container is given none of the server's
  settings. The first update downloads the whole image once, about 715 MB compressed on amd64 and
  740 MB on arm64. The images are signed, and `docs/cosign.pub` is the key to check them with
  (`docs/deployment.md`).
- **The server checks its license and its Intelligence before it starts.** With
  `COPILOTKIT_LICENSE_TOKEN` set, the license must be valid and current, and the key is not tried
  instead. With none set, the server asks the Intelligence at `INTELLIGENCE_API_URL` whether it
  accepts the project key, and stops when the key is missing or refused or that address never
  answers. It also refuses an Intelligence that lacks an operation it calls, naming the oldest
  version that has them all (0.16.0-rc.12). It asks again for up to ten minutes while Intelligence
  is starting, and each refusal is one sentence that names the variable to fix. A demo license,
  the kind the CopilotKit CLI issues, is refused outside the CLI's own local cluster, as
  Intelligence refuses it, and only CopilotKit's own license keys are trusted.
- **Running from a checkout pulls the published images.** `bash scripts/start.sh` pulls the server,
  computer and supervisor images at the tag in `backend-images.env` on every start, falling back to
  local copies when it can't, and runs them as Compose services, with the app served from the
  checkout. `OPENBOT_BACKEND_TAG` in the environment or `.env` runs another build. The server's log
  is `docker compose logs server`, and a server and worker an earlier start left on the host are
  stopped first. The repository no longer builds the images or holds the Helm chart. The personal
  edition's browser shows in the page, as in OpenBot Desktop, and `OPENBOT_PERSON_BROWSER`,
  `BROWSER_PORT` and the helper that opened your own Chrome are gone. `.env.example` now points at
  an Intelligence on this machine, with managed Intelligence as a commented option.
- **A recording made in a Bot's browser saves when OpenBot runs from a checkout.**
  `bash scripts/start.sh` sets `COMPUTER_LOOPBACK_RELAYS`, as OpenBot Desktop does, so the
  Recorder in a Bot's browser reaches OpenBot. A value in the environment or in `.env` wins.
- **Two checkouts on one machine no longer share the managed Bot's image.** It is tagged
  `<project>-agent-langgraph-agui:latest`, with the stack's Compose project name. A checkout in a
  folder named `openbot` keeps the tag it had. `LANGGRAPH_IMAGE` still names the image outright.
- **SPIRE is gone.** It issued each Bot's computer a workload identity that nothing in OpenBot
  checked. Its three services (`spire-init`, `spire-server`, `spire-agent`), their volumes and the
  supervisor's `SPIRE_*` settings are removed; volumes an earlier stack made stay until you remove
  them.
- **The managed Bot is the LangGraph harness, `agent-langgraph-agui`.** `agent-bot` and the
  TypeScript `agent-langgraph` are retired, with `BOT_PORT`, `BOT_IMAGE` and `AGENT_BOT_MODEL`, and
  their images are no longer published. `scripts/start.sh` starts the harness on port 4201 and
  points `MANAGED_AGENT_AG_UI_URL` at it, whichever provider `BOT_PROVIDER` names. OpenBot Desktop
  takes the retired Bots' settings out of an updated installation's `.env`.
- **Usage data says which release it came from, and carries error reports.** With usage data on,
  every event names the OpenBot version and edition. The app's error screen, errors a page didn't
  handle, and the server's uncaught errors and 5xx answers are sent as error reports, through the
  server, with secrets, emails, addresses, paths and long numbers taken out and their size and
  number capped. OpenBot Desktop reports when an update starts and how it ends, and the first
  launch of a new version reports the update that brought it, once. With usage data off none of it
  is sent. `docs/TELEMETRY.md` lists every field.

### Kubernetes

- **The `openbot` chart (0.3.0) is OpenBot alone, and `openbot-bundle` (0.1.0) is the all-in-one
  install.** `openbot` no longer installs CopilotKit Intelligence: it points OpenBot at one that
  already runs, managed or self-hosted, by its two addresses and a project key, so several OpenBot
  releases can share one Intelligence. `openbot-bundle` installs OpenBot and Intelligence together
  on one PostgreSQL server, with Intelligence 0.16.0-rc.13. The `openbot` chart can also make a
  project and key of its own in an existing Intelligence organization, given that organization's
  service token (`config.intelligence.project.create`). A release attaches both charts, with
  `release-charts.json` naming them and their checksums.
- **One address in a cluster too.** With `httpRoute` or `ingress` on and Intelligence in the same
  cluster, the `openbot` chart routes `/client/websocket` on OpenBot's host straight to
  Intelligence's gateway, and OpenBot's server stops carrying that socket. An existing release
  changes over at `helm upgrade`. Set `config.intelligence.inCluster.edgeRoute: false` for a
  gateway that won't upgrade a WebSocket to Intelligence's Service. An Ingress with Intelligence
  in another namespace keeps the server carrying it.
- **A release on the 0.2 chart with its bundled Intelligence is refused at upgrade to 0.3**, and
  nothing in the cluster changes, because the upgrade would delete that Intelligence and its
  conversations. Keep the release on 0.2, or install `openbot-bundle` as a new release. A 0.2
  release that already pointed at an Intelligence of its own upgrades as before.
- **No CronJobs and no migration Job.** The server fires routines, suspends idle computers,
  deletes unsent attachments and applies its own migrations. `migrations.enabled: false` is
  refused, with what to do instead. `attachments.culler.olderThanHours` reaches the server as
  `STAGED_ATTACHMENT_HOURS`, and `server.waitForDatabaseSeconds` bounds how long a server pod waits
  for its database. The values that configured the removed jobs (`routines`,
  `computers.sandbox.culler`, `secrets.workerSharedSecret`, and `attachments.culler.enabled`,
  `.schedule` and `.activeDeadlineSeconds`) are ignored.

### Appearance

- **OpenBot follows your system's light or dark setting.** Settings > General has a Theme row with
  System, Light and Dark, in place of the Dark theme switch, and everybody starts on System. The app
  switches when the system does, with no reload, and OpenBot Desktop's window follows it.

### OpenBot runs on CopilotKit 1.88.0

`@copilotkit/react-core` in the app and `@copilotkit/runtime` in OpenBot's server move from 1.85.0
to 1.88.0. AG-UI stays 1.0.2.

### Smaller changes

- In the OpenDots skin, the badge on Bots sits on the corner of the Bots icon, and a count is a
  smaller circle.
- New Bot's first screen ends with a **Bring your own agent** card showing the mark of every
  framework a custom agent can run on, in place of the **Connect a custom agent** button.
- The Bots page lists the Bots you can use first and leaves out empty sections. Lists draw their
  rows' shape while they load, and Needs you says which part didn't load, with Retry. The message
  box shows no plus when there is nothing to attach. A Bot's Skills page no longer waits for its
  apps.
- Connecting an app that takes a key says "OpenBot connects to Fireflies with a key from your
  Fireflies account, not a sign-in.", where it said the app had no sign-in.
- Delete dialogs name what they delete, and a personal conversation's no longer says "for everyone
  in the conversation". Key-check banners no longer show an app's raw JSON error.
- Admin > Providers > Usage says "Model not reported" and how a model is known, where it showed
  `remote:<id> · unknown`.
- The masked secret box tells the Bot a secret was entered only once the computer confirms it.
- Record stays on screen beside a Bot's full-size screen in a narrow window.
- After an app's consent screen, the address no longer carries the broker's report.
- After you delete a routine, goal or Bot, or disconnect an app, the page stops asking for it.
- An unticked tickbox's edge stands out at 3:1 or better, in light and dark.
- A task that couldn't finish says why once, and offers Try again only where it could help. A
  dismissed app request says so, and the Bots badge updates on Allow and Deny.
- A Learning proposal's "Supported by" line is left out whole, whatever case its aliases are in.
- Setup's usage data checkbox stays where it is while the step's rows arrive.
- Check again on Setup asks about a model key added a moment ago, where within ten seconds of the
  last check it still said the key hadn't been checked.

## 1.0.3

- The OpenMuse skin is now called OpenFuse. Anyone who picked it keeps it, with nothing to
  choose again.
- A Microsoft Agent Framework Bot on an Anthropic key sends the key again. Its image holds
  `agent-framework-anthropic` at 1.0.0b261106, as `main` does, because 1.0.0b261112 (released
  2026-11-12) sends the request without it.

## 1.0.2

**Before upgrading.** No migrations run in this release: the database stays at
`0088_approval_reviewer_guidance`, and a 1.0.1 database is used as it is. Upgrading from 1.0.0 or
0.3.x runs the migrations listed under 1.0.1, and a database that has run them does not go back:
restore the backup taken before the upgrade instead. Three things change for an existing OpenBot
Desktop installation:
- On Windows OpenBot now always runs in a Podman machine of its own, `openbot`, beside any of
  yours, and on a Mac it does when yours is rootless, after asking to pause it (below). An
  installation that ran in a machine of yours starts fresh in `openbot`, and its earlier data stays
  in your machine.
- At setup and at every Start, a Docker Desktop or Podman too old to run OpenBot is updated
  (below). Docker Desktop quits while it updates, which stops its containers; the ones that were
  running are started again afterwards.
- OpenBot Desktop's back end and the Helm chart move to CopilotKit Intelligence 0.16.0-rc.11, and
  the bundled CLI to `copilotkit@7bd073b` (below).

### OpenBot Desktop

- **Installing a new OpenBot over the old one on Windows never offers to delete your data, and
  uninstalling stops what OpenBot runs.** Running a new installer over an installed OpenBot opened
  the old version's uninstaller in the middle of the update, with a "Delete the application data"
  box, and one wrong tick deleted your Bots and conversations. The old version is now removed
  silently, as an update, on the Installing page, which says "Removing the previous version of
  OpenBot. Your Bots and data stay." with its progress bar moving. If OpenBot is open, the installer
  asks before it closes it. Uninstalling from Settings > Apps used to close OpenBot and leave its
  containers, its services and its Podman machine (`openbot`) running. It now stops them first,
  with the same Compose OpenBot runs, and never touches your own Podman machines or containers.
  Tick "Delete the application data" to remove OpenBot's machine, the backend OpenBot created and
  OpenBot's files in its installation folder as well, so installing again starts from nothing; a
  file of yours in that folder stays. Otherwise they stay, stopped, for a reinstall to find. And on
  Windows, an OpenBot whose own Podman machine is gone makes it again when it opens. It used to open
  on "OpenBot can't run on this computer as it's set up", having looked at your own machine.
- **Setup says what self-contained means up front, and asks about usage data last.** The first
  screen, "Set up OpenBot (self-contained)", says this version runs entirely on your computer,
  backend included, that setup takes between 1 and 10 minutes depending on your internet speed,
  and that in production OpenBot for Business runs on your own infrastructure with Kubernetes, or on
  OpenBot Cloud, with a link to book a demo. The usage-data notice moved off
  it to the foot of the last screen, Finishing setup, as a small checkbox, checked by default as
  before: it is the same setting as Settings > General > Privacy > Share usage data. The Account
  step's heading is now "Get your free license key".
- **OpenBot uses its own Podman machine when yours can't run it, and leaves yours as it is.** A
  Podman machine made with `podman machine init` is rootless, and OpenBot used it and stopped at
  "Change this computer's setup" because local Intelligence needs rootful Podman. On Windows even a
  rootful machine of yours left chat unable to reach OpenBot's back end. OpenBot now makes and uses
  its own rootful machine, `openbot`, as on a computer with none. On Windows it runs beside yours,
  which keeps running untouched, and never takes Docker's default pipe (`docker_engine`), so your
  Docker tools and Docker Desktop keep reaching what they did. On a Mac, where Podman runs one
  machine at a time, OpenBot asks before it pauses your rootless machine while it runs (**Pause my
  Podman**), and Quit starts yours again with its containers. Docker, and a rootful machine of
  yours on a Mac, are used as before. Your default Podman connection is never changed. An
  installation that ran in your own machine starts fresh in `openbot`; its old data stays in your
  machine.
- **OpenBot updates Docker Desktop or Podman when it is too old to run OpenBot.** A computer with
  Docker Desktop 4.27 got through setup and then stopped at Start with "Compose config exited with
  exit status: 15", an error nobody could act on. OpenBot now checks the engine at setup and at
  every Start, before Compose reads anything, and updates one that is too old for you: Docker
  Compose before 2.27.2 (Docker Desktop before 4.32), or Podman before 6.1. Docker Desktop's update
  comes from Docker's own update feed, is checked against Docker's checksums and signature, and
  installs over the one you have, keeping its images, containers and volumes; the containers that
  were running before are started again once it is back. Podman's is OpenBot's own pinned
  installer over the old one, and every Podman machine that was running before, yours included, is
  running afterwards with its containers. A Mac asks for your password, and an all-users Docker
  Desktop on Windows for Windows' approval. The row for what's installing in the background says
  why it is updating and shows the update's own lines in full, and the Account step waits for the
  update and says so. Where an update can't be done for you, such as a Mac or PC too old for the
  newest Docker Desktop, or an Intel Mac with an old Podman (Podman publishes its Mac package for
  Apple silicon only), one plain step says what to do. Separately, the Compose file now starts on
  an older Compose too: with no harness Bot picked, Compose 2.25 and older refused the whole
  project.
- **A Podman machine that stops answering is restarted.** A Podman machine OpenBot uses that had
  lost its Docker API failed setup and Start until you restarted it yourself, and Quit could not
  stop the back end, so the next launch said "OpenBot had trouble shutting down last time." At every
  check, including Start and Retry after a relaunch, and before Stop and Quit, such a machine is now
  stopped and started once, your default machine included. A failure while setup runs behind the
  Account step now has Try again.
- **Start says in the log what it is waiting on, and why it gave up.** A Start that waited five
  minutes for OpenBot's services and then said "OpenBot didn't get ready in time" left nothing in
  the log in between. Each wait now writes what it asked (the address or the back end's status),
  each new answer and the same one again once a minute, and why it ended, with how long it took and
  the last answer.
- **The big downloads start on the first screen, before you click Install.** Nothing used to
  download until Install, and then one thing at a time: on a new Mac, Podman, then the 937 MB
  engine image with no progress shown, then 1.1 GB of OpenBot's software. Now the engine image,
  Podman's installer, the deployment and, when Docker or Podman already runs, OpenBot's software
  start downloading as soon as the first screen shows, side by side, while you sign in and enter
  your Mac password. The first screen says how far they are ("Downloading OpenBot. About 3 minutes
  left.", with the bytes under a bar), and the row for what's installing in the background carries
  on with it. A download stopped by quitting carries on from where it stopped next time,
  and every file is checked against its pinned digest before it is used. Podman builds its machine
  from the downloaded image instead of fetching its own. With less free disk than OpenBot needs,
  the first screen says how much is free and how much is needed, and the downloads start once
  there is room. Nothing is installed before you are asked.
- **OpenBot's own software downloads on the first screen too, before there is anything to run it.**
  On a new Mac or PC, or with Docker Desktop not running, OpenBot's images (about 1.1 GB for the
  default Bot) waited for the engine to start, then downloaded behind it. They now download from
  the first screen with everything else, into the same cache, checked against their digests and
  carried on after a quit. Once the engine answers, Install loads them into it, so the step after
  it no longer downloads them. Anything that didn't download or load is downloaded then, as before.
- **An update downloads before you click Update.** As soon as a new version of OpenBot is out,
  OpenBot Desktop downloads what it runs in the background while you keep working: the parts for
  the Bots you use, and the back end's when it changes too, kept until you update. Clicking Update
  then stops OpenBot, backs it up, updates it and starts it again, with nothing big left to
  download. The update offer, Settings › This computer and the setup window say the new version
  "is downloading in the background (40%).", then that it "is ready to install. It takes a few
  minutes." It downloads one part at a time, waits while OpenBot starts, stops or updates, never
  stops or restarts anything you are using, and downloads nothing when the disk is short of room
  (the Desktop log says why, and the update downloads as before). Candidates and internal builds,
  which do not update themselves, download nothing ahead.
- **downloads.copilotkit.ai serves each release's `desktop-images.json`.** It answered 403, so the
  list of a release's images could only come from GitHub.
- **The Status window, Settings > This computer and the Install step say what's running in plain
  words.** The Status window, opened from the menu bar or the system tray, and Settings > This
  computer said "Back end", "Container engine", "Podman" or "Docker" and the build's commit and
  time. Both now name each part by what it does: App, OpenBot's services, and Software OpenBot runs
  on, with "App and Bots" for what was "Front end and Bots". They show the version on its own, and
  the engine, the build and Docker's container names stay in Copy diagnostics and the logs. A
  stopped app on This computer says it isn't using memory, where it said its memory couldn't be
  measured. On the Install step, the rest of OpenBot downloads alongside OpenBot's own download,
  and both said they were in progress at once ("Step 2 of 4" and "Step 3 of 4"). The step now shows
  one step at a time: the rest of OpenBot is step 3, shown once step 2 is done, as far along as it
  got meanwhile.
- **Windows setup no longer opens Microsoft's "Welcome to Windows Subsystem for Linux" window, and
  the installer asks plainly to close a running OpenBot.** The welcome window opened partway
  through setup, the first time OpenBot's Podman machine was made on a computer with no Linux
  distribution. It isn't OpenBot's and isn't needed, so OpenBot now marks it as already seen for
  you before it makes the machine. Installing over a running OpenBot said "OpenBot is running!
  Click OK to kill it". It now says "OpenBot is open. Click OK to close it and continue."
- **Setup on a new Windows computer waits for OpenBot's Podman machine's network, sets it up again
  when it doesn't come up, and asks for a Windows restart when only that fixes it.** On the first
  boot after Windows Subsystem for Linux was turned on, the machine's network could fail to come
  up. Accepting the license agreement stopped at "OpenBot couldn't prepare this computer to run it.
  Try again.", and Try again then failed the downloads, again and again, until Windows restarted.
  OpenBot now waits up to half a minute for the machine's network, checks it again before the
  downloads, and restarts its own machine once when it is still down, which sets the network up
  from scratch. A Podman machine of yours that shares that network is never stopped. If it is still
  down, setup shows "Restart Windows to finish", with Restart now, instead of Try again. OpenBot
  checks the network every time it opens or starts, before its backend starts, so restarting the
  machine never stops a running backend, and the screen says "Reconnecting OpenBot to the
  internet" while it waits. If Start still has to restart the machine, it starts the backend again
  and waits for it before it starts OpenBot.
- **OpenBot stays behind your browser while you sign in, and opens where you left it.** On
  Windows, OpenBot came in front of the browser partway through setup while you were typing your
  email to sign in. While the browser sign-in is open it now stays where it is, and comes forward
  once when the sign-in ends, since the license agreement is next (flashing in the taskbar if
  Windows won't bring it forward). A reopened window showed blank at Windows' default place for a
  moment and then jumped to where you left it; it now opens at its saved size and place from the
  first frame, and in the middle of the main screen when the screen it was on is gone.
- **The Account step leads with OpenBot.** Its header reads "OpenBot by CopilotKit" and its
  heading "Self-contained OpenBot". It says this version of OpenBot runs self-contained on this
  computer and needs a free license key, and that your conversations and files stay on this
  computer. The button reads "Sign in for a free local license key", and CopilotKit's logo no
  longer heads the step.
- **Setup says OpenBot, not CopilotKit.** Signing in, the license agreement and the usage-data
  notice named CopilotKit on its own: "Sign in to CopilotKit", "Checking your CopilotKit
  account…", "accept the CopilotKit license agreement", "OpenBot sends CopilotKit usage data". They
  now say OpenBot ("Sign in to OpenBot", "your OpenBot account"), and "OpenBot by CopilotKit" where
  the company is named: the license agreement, what signing in sends, and the copyright in the
  Windows installer and the Mac About box. The sign-in a stopped setup asks for is headed by
  OpenBot by CopilotKit instead of CopilotKit's logo, and Settings > General > Share usage data
  says the same as the first screen.
- **Usage data also says when setup looks stuck, or its window stops answering.** A hang is not a
  failure, so `setup_failed` never said it. A step of the back end's setup or update, OpenBot's own
  start, or OpenBot updating itself that runs three times as long as it usually takes, and two
  minutes over at least, now sends one `setup_stalled` with the step, its usual time and how long it
  has run. A setup window that stops taking what OpenBot sends it for over 30 seconds while it is on
  screen (as one did on Windows until a click or Alt+Tab) sends one `ui_stalled` with how long it
  lasted, and the Desktop log says `[ui] the window stopped answering for 42s during
  start_machine`. Minimised, hidden or covered windows never count. Step names and seconds only,
  and nothing at all when usage data is off.
- **A CopilotKit back end set up in your home folder no longer takes over OpenBot's.** Someone who
  once ran `copilotkit local setup` in their home folder, or any folder above `~/OpenBot`, had that
  back end resumed for OpenBot: the CLI looks for a back end in the folder it runs in and in every
  folder above it. It then wrote OpenBot's connection settings into that folder's `.env`, and Start
  stopped with "The connection settings do not match the backend that was set up". OpenBot now
  tells the CLI to use exactly `~/OpenBot`, so it sets up a back end of its own and connects
  `~/OpenBot/.env`, and the other folder's back end and `.env` are left alone. OpenBot also counts
  a back end as its own, to stop with Stop and Quit, only when the CLI records it for `~/OpenBot`;
  one it was handed for another folder is never stopped.
- **Connecting the back end a second time no longer stops setup.** Setup Retry, going Back and
  forward through setup, and reinstalling over an existing install connect `~/OpenBot` to its back
  end again. After the first connection OpenBot writes the back end's addresses at `127.0.0.1`
  where the CLI wrote `localhost`, and the CLI then refused every later connection with "App
  settings changed after connection was planned", so setup could not finish. The CLI now treats
  `localhost`, `127.0.0.1` and `[::1]` with the same port as the same address, connects again, and
  leaves OpenBot's addresses as they are. An address changed to another port or host is still
  refused.
- **CopilotKit Intelligence 0.16.0-rc.11, CLI `copilotkit@7bd073b`.** OpenBot Desktop's back end
  and the Helm chart move to Intelligence 0.16.0-rc.11, and the bundled CLI to its production
  build. The CLI is `6bfaa0f5c`, which added `telemetry link`, with `--app-path` added to its
  `local` commands and a second `local connect` accepted after OpenBot rewrote its addresses to
  `127.0.0.1`, and CopilotKit v1.85.0 templates. The back end now streams an answer whole to a
  conversation that starts following it mid-reply: before, it could send the reply's pieces out of
  order, so the answer drew with words missing and a step's browser actions never ran.

### Conversations

- **An answer that reaches the screen with pieces missing is put right, and the Bot carries on.**
  Sometimes a run's live stream reached the conversation out of shape while the run itself went
  fine: the answer drew with words missing mid-sentence until a reload, or a step that asked for
  several browser actions at once showed "Not completed", took none of them, and the conversation
  stopped there with nothing said. The conversation now reads such a run back from its stored copy,
  so the answer shows whole, and browser actions that never ran are retried once. If that breaks
  again, it says so under the turn.
- **A new conversation's first message starts one run.** Every first message started a second run
  on the Bot about a second after yours: the CopilotKit runtime named the new conversation by
  running the same Bot again on a title prompt. On a Bot OpenBot runs in a harness, such as the
  Personal Assistant, that was two runs at once, and where they overlapped the answer could come
  back garbled. The runtime no longer names conversations. OpenBot still titles them itself, as
  before, so the sidebar is unchanged, and no model run nobody asked for is spent on each new
  conversation.
- **A Bot draws a chart or a table only from results it has read, and a form stops at the first
  field that fails.** A model that calls tools in parallel, such as Claude Opus, asked for its
  searches and the chart and table meant to show them in one step, so they were drawn with figures
  it hadn't read, and it then said so under them. A chart, table, card or approval asked for in the
  same step as another tool is no longer shown, not even for a moment, and the Bot draws it again
  from the results. One on its own, or beside other components, draws as before. A Bot's computer
  actions in one step run one at a time, in the order asked for, and stop at the first that fails:
  the rest are reported to the Bot as not run, and it looks at the page again. Every Bot is told to
  batch only tool calls that don't depend on each other. This follows Anthropic's guidance for
  parallel tool use and holds whichever model a Bot runs on, in conversations and in routines.
- **A Claude Agent SDK Bot answers the first question of a conversation however many apps it
  holds.** Asked one question, a Personal Assistant on the Claude Agent SDK searched the web and
  Notion and then stopped with "Claude turned down the request because this conversation is too
  long for the model". The harness's Claude Code did not know the Claude 5.5 models and held them to
  a 200K window (they have 1M), and it sent every one of the Bot's app tools' definitions with every
  request, which took a Bot holding a few apps most of the way there before any result came back.
  The provider's window now decides, the Bot looks its app tools up when it needs them (about a
  fifth of the size for 128 tools), no tool result is replayed longer than 100,000 characters, and a
  turn the model still refuses as too long is tried once more with every tool result cut to its
  start, each saying how to ask for the rest. A built-in Bot on a Claude plan gets the same window
  and limits. The message still appears for a conversation that really is too long.
- **Talk to OpenBot without a transcription provider.** The message box shows a microphone on
  every OpenBot, not only where `TRANSCRIPTION_PROVIDER` is set. Click it and your words appear in
  the box as you speak; the microphone turns into Stop. Stop, or Enter, stops listening and keeps
  the words in the box without sending them, and the next Enter sends. Typing while it listens
  stops it too. In OpenBot Desktop the words come from your computer's own speech recognition, on
  the device (Apple's Speech framework on a Mac, the Windows speech recognizer on Windows), and a
  Mac asks once for the microphone and speech recognition. In a browser they come from the
  browser's speech recognition, and a browser without one (Firefox) shows no microphone. Chrome's
  speech recognition sends the audio to Google's speech service. With `TRANSCRIPTION_PROVIDER` set
  nothing changes: OpenBot records and your server transcribes, as before.
- **Picking a model closes the picker and puts you back in the message box.** The model picker
  stayed open after a model was picked, so the next click, meant for the message box, could land
  on another model in the list. Picking a model now closes the picker and puts the cursor in the
  message box. A model with thinking levels keeps the picker open on its levels alone, with the
  other models and the search gone, and picking a level closes it.

### Smaller changes

- "Backend" is one word everywhere OpenBot shows it: OpenBot Desktop's Status window, tray and
  messages, the app, the server's messages and the Recorder. Desktop's Status window heads its card
  "Backend" where it said "Back end".
- The Personal Assistant on a framework picked in setup reads "Everyday life agent. (powered by a
  LangChain agent; you can bring your own agent from any stack.)" under its name (with its own
  framework's name), on a new install and on an existing one that kept "Powered by LangChain
  (LangGraph)" after an upgrade. Any other Bot OpenBot subtitled under LangChain's earlier names
  reads "Powered by LangChain". Only what a person sees changes: nothing stored changes, a Bot is
  told its subtitle as before, and words a person wrote stay theirs. A Bot's page shows a long
  subtitle on up to three lines.
- The "Always ask before making changes" switch is called "Extra vigilant", on Welcome, in
  Settings → Approvals and on a Bot's Tools section in the personal edition. Its description,
  behaviour and default are unchanged.
- Welcome's permissions section is shorter: "Choose when Bots ask", one sentence saying Bots ask
  before they delete, send, share, post or pay in your apps or on websites, the Extra vigilant
  switch, and where to change it later. Allowing an action always, passwords and a Bot's own
  workspace are still explained in Settings → Approvals.
- In the dark theme, the Bot's orb at the top of a conversation no longer has a light ring around
  it or its pattern showing through it, and its glow is no longer cut off at the edge of the
  conversation.
- In OpenBot Desktop's setup, the row for what's installing in the background keeps one height
  whatever it says, so the step's button under it (such as Continue on the AI step) no longer moves
  up and back on its own.
- OpenBot and OpenBot for Business carry a small trademark sign (™) where they stand as a brand:
  the name beside the logo in the sidebar and in each skin, the onboarding header, the OpenBot for
  Business title and menu entry, and the OpenBot Desktop setup window. Mentions in sentences stay
  plain, a deployment with its own product name shows none, and screen readers read the name once.

## 1.0.1

**Before upgrading.** Three migrations run at start, and the database moves to
`0088_approval_reviewer_guidance`. `0086_channel_title` adds a nullable `title` column to
`channels`, for a name a person gives a conversation. `0087_approval_conversation_grants` creates a
new, empty `approval_conversation_grants` table, which records an action allowed for the rest of
one conversation. It also adds a nullable `kind` column to `approval_rules` and an `action_kinds`
column to `approval_team_settings` (`{}` on every existing row), and lets
`approval_requests.decision` hold `allow_conversation` as well as its earlier values. `0088_approval_reviewer_guidance` adds a
nullable `reviewer_guidance` column to `approval_team_settings`. No existing row is rewritten and
nothing is dropped. A database that has run this release does not go back to 1.0.0: restore the
backup taken before the upgrade instead. Three things change for an existing deployment:
- Sending, deleting, sharing and posting offer **Allow for this conversation** and **Always allow
  here** beside Allow once and Deny, and paying and account-setting changes ask with the same four
  answers instead of being handed to you (below). In the team edition an admin can set each kind
  to ask every time in Admin > Approvals.
- A Personal Assistant whose instructions nobody changed takes the new ones at the next start
  (below). One whose instructions were edited keeps them.
- OpenBot Desktop's bundled CLI moves to `copilotkit@6bfaa0f`, and Start writes
  `CPK_INTELLIGENCE_LEARNING_CONTAINER_ID` in `~/OpenBot/.env` as empty (below). The back end stays
  on CopilotKit Intelligence 0.16.0-rc.10.

### OpenBot Desktop

- **Setup says what it's doing in plain words, and what's installing behind every step.** The
  setup window said "Preparing the engine machine", "Installing Podman", "Waiting for the back end"
  and "Updating the back end to 0.16.0-rc.10", and a tester waiting on the first step couldn't tell
  whether it was stuck. Each line now says what OpenBot is doing for you ("Preparing this computer
  to run OpenBot. This takes a few minutes the first time.", "Getting OpenBot ready", "Updating
  OpenBot"), and the Desktop log keeps the technical detail beside it. The Account and AI steps
  show one row for the install running behind them: what it's doing, step N of 4, the time so far,
  and the time left while it downloads. That row has its own slot under the step's form, so the AI
  step's fields no longer jump when a download starts or ends, and the window no longer grows or
  moves. When setup, a start or an update stops, the card says what happened and what to do in the
  same plain words ("OpenBot has 30 GB of free disk. It needs 40 GB. Free up space on drive C:,
  then Retry."), with the engine's own output under Technical details and in the logs you can
  copy. Docker Desktop and Podman are named only where you act in them. The Start screen no longer
  sits on "Waiting for the back end · 13s elapsed" for minutes: one journey over the whole start
  says what is happening now ("Starting OpenBot's services", "Updating your data", "Downloading
  the update · 300.0 MB of 900.0 MB"), with one bar that only moves forward and "About 2 minutes
  left" from how long each part measured on a real machine. A part that runs long slows the bar
  and says "Taking longer than usual, still working" instead of a wrong time, and a slow download
  no longer counts against the step it holds up. Updating OpenBot on Start says "Downloading the
  update" and "Installing the update" rather than a release name, its download's total no longer
  shrinks partway, and the card is held from the top, so nothing already on screen moves as rows
  and downloads come and go. The bar follows how long each part actually takes, so a long download
  is most of it and moves it, and the time left never jumps up. Once a download's bytes are in, its
  row says which part is unpacking ("Unpacking OpenBot (4 of 5)") under a bar that is never full
  while a part is left, with the time so far and the time left. Quit shows the same bar and time
  left. The window keeps the size and place it opened with, and a step taller than it scrolls
  inside its card; a reopened window comes back where it was. The license step links "Read the
  license agreement" without the agreement's id, and no step line shows a release name or the
  engine's own output.
- **A first install on a Mac starts the first time, and a reinstall sets its back end up again.**
  Three things a from-zero install of 1.0.0 hit on a Mac with Docker Desktop:
  - The first Start could stop with "Something went wrong" because Docker Desktop refused the
    sign-in folder OpenBot had made a moment before (`invalid mount config for type "bind" ...
    operation not permitted`). Retry worked seconds later. Install now makes that folder, and
    Start waits and tries again for up to 15 seconds on exactly that refusal. Every other error
    still stops Start at once.
  - After the earlier installation's folder and back end were deleted, the AI step said "Back end
    setup stopped" every time: the CopilotKit CLI still recorded a back end for `~/OpenBot` whose
    private files were gone. OpenBot now has the CLI forget that back end and sets one up from the
    start. A back end whose files are damaged, or that another app also uses, is kept, and OpenBot
    says which folder to restore or delete.
  - An app copied into Applications without Finder (with `ditto` or `cp`) runs from a temporary
    copy, and the Recorder said "Move OpenBot Desktop to Applications" though it was there. The
    Recorder now uses the app's real place in Applications.
- **Usage data now says why setup stopped.** A failed `local setup`, every failed install or
  Start (a failed `compose up` among them), a failed `local start`, `local connect` or Learning
  model setup, and an Account step that stops on an engine too small or one local setup does not
  run on each send one `setup_failed`, with the step that failed, a reason class, the CLI's own
  reason, and for an engine too small its CPUs, memory and disk against what setup needs. The
  Account step's sign-in sends when it starts and whether it completed, failed or was cancelled.
  The app version keeps a release candidate's label (`1.0.0-rc.5`, not `1.0.0`). Only closed values
  and numbers are sent, and nothing at all when usage data is off.
- **Sign-in comes first, and macOS asks for your password only after OpenBot says why.** On a new
  Mac the Account step waited for Install to put Podman in before any browser sign-in opened, and
  the "osascript wants to make changes" password box came up by itself over it. The CopilotKit
  sign-in now opens in your browser as soon as the Account step opens: the CLI's sign-in needs no
  engine, and only the license agreement waits for one. Podman downloads meanwhile. Before macOS
  asks, the step says "Your Mac will ask for your password so OpenBot can install what it needs to
  run.", and the password box comes up by itself a moment later, with no button to press first.
  It now says "OpenBot needs your password to install the software it runs on." Closing it
  without a password says plainly that OpenBot needs it and asks again by itself, or at once with
  Try again, instead of stopping Install. On Windows, turning on Windows Subsystem for Linux starts
  by itself the same way; the restart after it still waits for you, so you don't lose unsaved work.
- **A back end update that was stopped partway no longer breaks every later Start.** Quitting
  while the back end updated could leave it half updated, and every Start after that failed with
  "Local update-quiesce failed (exit 1)". OpenBot now lets an update finish once it has begun
  changing the back end ("Finishing the OpenBot update" on the Shutting down screen), repairs a
  back end an earlier update left half done, rolls back one Helm left mid-upgrade, uncordons a
  back end node left unschedulable, and tries the update once more. While it runs, the Start
  screen says what it is doing and how long is left, and a failed part of the update is said as
  soon as it fails. A failed update says where it stopped, and that your data is kept.
- **The Account step says when it is waiting for Install to set up the engine.** On a new Mac it
  said "Checking your CopilotKit account…" for minutes while Install put Podman in, because the
  license agreement check needs a running engine. It now says "You're signed in. OpenBot is setting
  up the software it runs on. The license agreement comes next.", with what Install is doing
  ("Downloading Podman.", "Preparing the engine machine.", "Starting the engine machine."). The
  desktop log says each change once as `[account]`: what the CLI's preflight answered, the install
  step, how long the wait took and what the sign-in check answered, and how long the browser
  sign-in took.
- **Connecting an app from OpenBot Desktop brings you back to OpenBot Desktop.** The app's sign-in
  opens in your browser, and when it finished, the browser showed OpenBot in a new tab while the
  window behind it still had the app as not connected. The browser now shows a short "Back to
  OpenBot" page, which records the account and opens the Desktop window where you left it. An app's
  page in the window checks the account again when the window is back in front. Apps that sign in
  through Arcade, or by their own sign-in page, still return to the browser tab.
- **On a Mac, the window's buttons share a row with OpenBot's name and +.** The sidebar's header
  started below the close, minimise and zoom buttons, under an empty strip. The buttons now sit 20pt
  in and level with the header's first row, and the name and + start just to their right.
  With the sidebar hidden, the page starts below them, and so does onboarding.
- **Check for Updates… on the Mac answers with OpenBot's icon.** "OpenBot is up to date", the offer
  of a newer version, and "couldn't check" or "couldn't install" showed the system's grey note icon,
  because the alert was drawn by macOS rather than by OpenBot. They are now OpenBot's own alerts.
- **OpenBot Desktop says it sends usage data, and Settings turns it off.** The first setup screen
  now says that OpenBot sends CopilotKit usage data linked to your CopilotKit account, that it never
  sends your conversations, files or keys, and links what it sends (`desktop/TELEMETRY.md`). Earlier
  releases sent it with no notice. Settings > General > Privacy has Share usage data: off is the
  same opt-out as `COPILOTKIT_TELEMETRY_DISABLED=1`, kept for every later launch. The desktop app's
  own usage data and the CLI's stop at once, and the server's the next time OpenBot starts. With
  `COPILOTKIT_TELEMETRY_DISABLED` or `DO_NOT_TRACK` set at launch the switch shows off and cannot be
  turned on.
- **Desktop usage data is linked to the CopilotKit account.** After you sign in, OpenBot Desktop
  links its installation ID to your CopilotKit account through the bundled CLI's
  `telemetry link`, so setup and runtime usage count as one person. It sends an opaque account
  fingerprint, never an email, name or credential, and only for the personal edition; Enterprise
  and team deployments are unchanged. The server receives the installation ID when OpenBot starts.
  Signing in and Start never wait for the link, and nothing about it can keep OpenBot from
  starting.
- **CopilotKit CLI `copilotkit@6bfaa0f`.** OpenBot Desktop's bundled CLI moves to the production
  build of Intelligence `6bfaa0f5c`, which adds `telemetry link`. It keeps Intelligence
  0.16.0-rc.10 and CopilotKit v1.85.0 templates.
- **A Learning container left in `~/OpenBot/.env` by an earlier setup no longer fails every
  message.** A folder set up against hosted Intelligence kept
  `CPK_INTELLIGENCE_LEARNING_CONTAINER_ID="openbot"`, which the local back end did not have, so every
  message failed with "Failed to initialize thread" (or "Failed to resolve Learning Container").
  Start now writes that setting itself, empty, in place of any other line for it. The server also
  checks a named container at start: one its Intelligence does not have is logged as
  `configured_absent`, naming the variable and its value, and ignored, and a container is assigned
  automatically as though none was named. A chat whose first message failed this way works when sent
  to again.
- **A saved Learning container the current back end does not have no longer fails every message
  either.** A default container saved while OpenBot used hosted Intelligence still won after it
  switched to the local one, which has no such container. The server now checks the saved container
  at start: one its Intelligence does not have is logged as `saved_absent`, naming it, and ignored
  there, and a container is assigned automatically in its place. The saved choice is kept, not
  cleared, so pointing OpenBot back at the Intelligence it was chosen on uses it again; Admin shows
  the container actually in use.
- **Settings shows which AI OpenBot uses, and changes it.** Settings > General has an AI model
  section in OpenBot Desktop: the provider and how OpenBot signs in to it (a Claude or ChatGPT plan,
  an API key, a Google or xAI account, or your own address), and the model when setup named one.
  Never the key. Change AI connection stops OpenBot and opens the setup window at its AI screen,
  and OpenBot starts again with the new choice.
- **The window zooms, as a browser does.** The text was too small and nothing made it bigger.
  Command (Ctrl on Windows) with + or = zooms in, with - zooms out, and with 0 goes back to actual
  size, from 90% to 200%. On a Mac the View menu has Zoom In, Zoom Out and Actual Size. The level
  applies to every window, from setup to OpenBot itself, and is kept for the next launch.
- **Troubleshooting logs in one click.** Every setup failure, the Status window, and a new Get
  Troubleshooting Logs… item in the OpenBot menu and the tray now offer Copy logs and Save to a
  file. Both give one block of text: the version and build, the system, what failed, the container
  engine's version and disk use, its CPUs, memory and free disk as the back end's engine check
  measures them, and the end of OpenBot Desktop's log and the back end CLI's log
  (`~/.copilotkit/cli.log`). Keys, tokens, passwords (quoted `.env` values too) and email addresses
  are removed, along with account, organisation, user, subject and installation ids, and the home
  folder is written as `~`. The card suggests pasting the logs into the AI assistant you use and
  says what was taken out. Saved files go in the log folder as `openbot-troubleshooting-<time>.txt`.
- **Docker Desktop 29 pulls OpenBot's images from downloads.copilotkit.ai.** Its pulls there
  failed with 403 and went to GitHub, because the copy held only each image's Linux amd64 and arm64
  manifests, and Docker 29 also fetches the image's attestations and asks which artifacts refer to
  it. The copy now holds every manifest each image names, and answers that question with an empty
  list.
- **A release candidate's images are on downloads.copilotkit.ai too.** A fresh install of a
  candidate got 403 there for every image, because only the Latest stable release was copied.
  Downloads sync now copies a prerelease asked for by tag (its images and its own files, never
  `latest/`), and each scheduled run copies the images of every prerelease newer than Latest from
  the last 30 days. Drafts are never copied.
- **A back end start that fails on a nearly full disk says so, with the numbers.** Relaunching a
  used install whose back end's disk was nearly full said only "The back end stopped with an error
  partway through." Each start, update and setup now checks the engine first and logs what it has
  as `[local check]`, and a start that fails is checked again with the back end asked whether it is
  short of disk. The card then says, for example, "The back end's disk is nearly full. Podman has
  30.5 GB free of 1006.8 GB. OpenBot needs 40 GB. Free space on the drive that holds OpenBot's
  engine (C:), then Retry." On Windows, free disk is measured on that drive, which can run out
  while the machine itself shows hundreds of GB free, and the card never suggests
  `podman machine set`, which WSL machines refuse. In the few minutes after space was freed, while
  the back end still reports low disk, a start that fails, or a Retry that finds the back end
  running but not healthy, says "The back end is recovering from low disk space. Wait a few
  minutes, then Retry." where Retry said "The back end is running but not healthy."
- **An engine the back end doesn't run on is said at once on the Account step.** On a Mac whose
  Docker is another engine, such as OrbStack, the step checked again every 2 seconds for 15
  minutes, then said only "Couldn't check your CopilotKit account." It now says straight away what
  the back end needs, in its own words ("Docker Desktop or rootful Podman is required on macOS.
  This machine runs OrbStack."), with how to switch to Docker Desktop (`docker context use
  desktop-linux`) or Podman, and Try again. Only an engine that isn't running yet is waited for.
  The engine check before it (`docker info`, `docker image ls` and the container that measures
  free disk) now gives up on a command after 15 to 20 seconds, so an engine that stops answering
  no longer leaves the step on "Checking your CopilotKit account…" for good.
- **A file dropped on a conversation attaches.** Dragging a file, such as a screenshot, onto a
  conversation in OpenBot Desktop showed a plus cursor and attached nothing, because the window
  took the drop for itself. The conversation now takes it, as it does in a browser. A drop the
  window can't read says "Dropped file: couldn't be attached. Attach it with + instead."

### Conversations

- **Rename a conversation you started.** Its menu in the sidebar has **Rename conversation…**.
  Everyone in the conversation sees the new name, and an empty name brings back the one OpenBot
  chose. Only the person who started a conversation can rename it.
- **Allow a send, or anything else that asks, for the rest of a conversation.** Approving every
  message in a back-and-forth on Slack was tiring, and sending, deleting, sharing and posting
  offered only Allow once and Deny. Those cards now offer **Allow for this conversation** and
  **Always allow here** too, and paying and account-setting changes now ask with the same four
  answers instead of being handed to you. Allowed for the conversation, the same action by the
  same Bot runs again there without a card, and the line above the message box says so, with Turn
  off. Every such call is still on the audit trail. Admins can set each kind to ask every time, or
  to be done by members themselves, in Admin > Approvals. A password changed on a website is still
  yours to do.
- **A Bot's lookups come back, even in a big batch.** A Bot that asks an app for many things at
  once now has at most 5 of them out at a time, and the rest wait their turn, so the app is not hit
  with a burst it answers with timeouts and rate limits. A lookup the Bot already made in the same
  run, with the same details, is answered from the first result, which says it was already
  fetched, instead of going to the app again. A lookup that times out or that the app turns away
  for the moment (too many requests, or its own server error) is tried twice more over a few
  seconds before the Bot hears of it. Anything that changes something in an app is never retried
  on its own, because it may already have happened. A step that did not run now always tells the
  Bot the same thing: what happened, and to run it again if it still needs it or say in its answer
  that it could not get it.
- **Coming back to a conversation while a Bot is part way through its lookups no longer loses
  them.** A Bot that sent 20 lookups at once, opened again while 9 were still running, showed only
  the 11 that had answered, and the next message told the Bot the other 9 had been "interrupted
  before it could answer", so it said they had failed and could not say why. The conversation now
  stays joined to the Bot's turn while it is still working, shows the rest of the answers and the
  reply as they come, and holds anything you type until the turn is over. A message sent from a
  conversation that still missed some answers takes them from the stored conversation first;
  only a lookup that truly never answered is said to have no result.
- **The Bots OpenBot ships do the work instead of asking about it.** The Personal Assistant was
  told to ask whenever something was ambiguous and to ask you to sign in and wait, so it stopped to
  ask about choices it could make and sent a sentence where it should have handed you the browser.
  It, General Assistant and Knowledge now take the step in the same reply, use what they already
  have before asking, ask only when a wrong guess would be hard to undo or only you know the
  answer, try a failed call once more, and end with what they could not confirm. A Personal
  Assistant whose instructions you never changed moves to the new ones on the next start; one you
  edited keeps yours. The ten Bots in `examples/fintech/catalog` now run on their rules: those lived
  in the description shown under each Bot's name, which a Bot that runs here is never given, so
  one copied in ran on its output format alone. Each now has a one-line
  description and keeps its rules in its instructions.
- **A Claude Agent SDK Bot keeps your request and its tool results through a long task.** A tool
  result over 50,000 characters (a page of email, an app's tool list, a file read from the Bot's
  computer) reached the Bot as a 2 KB preview and the path of a file it could not open, so it showed
  "Blocked: Read file /root/.claude/projects/…" and lost the result, here and in every later turn.
  And a few such results put the conversation over what the Bot replays each turn, which then left
  out its oldest messages, your request first: the Bot said it could no longer see the task. A
  result up to 100,000 characters now reaches the Bot whole, a larger one stays whole in the
  conversation and the Bot can open the saved copy during the turn, and the replay always keeps
  your first message, cutting the results of earlier turns before it leaves out any message.
- **A Bot whose whole answer is something it drew now raises its "replied" notification.**
- **A Bot that runs its own agent reads your Gmail and finds your Slack channels again.** Such a
  Bot, like the personal starter Bot, can be sent only some of an app's actions in one request, and
  they were picked by matching the words of your message. With Gmail connected it could be sent
  sending and settings actions and nothing that fetches a message, so it said it could not read your
  mail and that an administrator had to add a tool. On Slack it could read a conversation it had the
  id of but not find a channel or a DM by name. Each app's actions that read now come first,
  alongside the ones your message asks for, so a Bot can search, list and read messages, threads,
  channels and people. Sending and deleting still ask you first. In OpenBot Personal a Bot is also
  told plainly that every action an app offers is already its own.
- **A Bot calls you "you".** Its instructions call the user "the person", and a Bot said that back,
  such as "which the person didn't ask for". Every Bot is now told to write "you".
- **A Claude plan has a model picker in the conversation again.** Signed in with a Claude plan,
  the picker never showed, because the server asked Anthropic for the plan's models with
  OpenBot's own harness token instead of the plan's sign-in, Anthropic answered 401
  (`{"type":"model-list-unreadable","source":"claude","status":401}` in the server log), and only
  the default model was known. The list is now asked for with the plan's own token, and the
  harness token is never sent anywhere but the harness.
- **A Claude plan, or Grok signed in from the Desktop, has a model picker even when the provider
  won't list models for it.** Anthropic documents its model list for API keys, not for a Claude
  plan's sign-in, and xAI the same for the Grok sign-in. When either refused, only one model was
  known and the picker stayed hidden. A Claude plan now offers Claude Opus 5.5, Sonnet 5.5 and
  Haiku 5.5, on Sonnet 5.5 by default as with an Anthropic key, and runs the one picked; Grok
  offers Grok 4.7 and Grok 4.3, on the model the Desktop set up. The server log says
  `{"type":"model-list-fallback","source":"claude"}` when this applies. A refused list no longer
  tells OpenBot Desktop that the Grok or Google sign-in has lapsed.
- **A message that couldn't reach the back end says so in plain words.** The conversation showed
  the raw request failure in red, such as `REST run request failed: {"error":"Failed to resolve
  Learning Container"}`. It now says "OpenBot couldn't reach its back end, so your message wasn't
  sent. Try again, or quit and reopen OpenBot." The original text goes to the browser console.
- **A Bot fills a form in one pass.** A Bot checking its work read every field that shows a
  placeholder (such as "company.com" or "City, State") as empty, however often it had filled it,
  so it typed the same values in again and then asked you to type them yourself. It now reads what
  is in the field. And a Bot's browser takes its actions one at a time, in the order they arrived,
  on any number of server replicas: a model that calls tools in parallel, such as Claude Opus,
  sent a form's fields together through a LangGraph Bot, the fields took the focus from each
  other, and values landed in the wrong field. A LangGraph Bot now runs its browser calls in the
  order the model made them. An action that never finishes gives way to the next after
  `BROWSER_TURN_LIMIT_MS` (50 seconds by default), and one stopped while it waits never runs.
- **A budget a Bot draws is in colour, with a bar of how the total splits.** Amounts that add up to
  a total, such as the "Build a trip budget" starter task, draw as one card: each part in its own
  chart colour on its swatch, slider and slice of the bar, a box to type it, its share, and the
  total in large bold type, all updating as you edit. It was grey sliders or number boxes and a line
  of black text. In the dark theme, the frame around an interface a Bot draws has lost its bright
  border.
- **The words that say a Bot is working pulse slowly instead of flashing.** "Thinking", a running
  step such as "Drew an interface" and "Asking Ana…" now fade gently to a little over half strength
  and back every 2.4 seconds, where a quick band used to flicker across them. With reduced motion
  turned on they stay still.

### Routines

- **Routines in the sidebar, with New routine.** One Routines page lists every routine across your
  Bots: the Bot, what it does, its schedule in words, its next run, how the last one went, and
  whether it is on. **New routine** makes one without asking a Bot: the Bot, what to do, when
  (every day, weekday, week, month or hour, at a time on your clock), where it posts, and a name.
  The clock beside + in a conversation's message box opens it for that Bot and that conversation.
  A schedule the form doesn't cover, such as every other Tuesday, can still be asked of a Bot.
- **Routines and check-ins finish what they start.** A routine or check-in had chat's 8 steps. It
  now has 24, plus 4 for each part of a routine written as a list, up to 48. A routine written as a
  list shows the Bot its parts numbered, and the run carries on until each is closed as Done,
  Blocked or Skipped, with a reason. A Bot that ends a step on a promise ("I'll fetch the rest now")
  with no call after it is sent back to do it, at most twice in a row. On its last step a Bot is
  told its tools are off, so it answers with what it has and says what it did not get to.

### Admins write policy in plain English

Each of these works the same way. An admin writes a sentence, the deployment's own model turns it
into the setting, and the setting is checked. A second model call, which never sees the sentence,
says what the setting does, and the change is replayed over what this OpenBot has recorded. Nothing
is saved until the admin saves it. The save is on the audit trail with the sentence it was written
from ("Written from: …"), and each draft is recorded too. With no model configured, the screen says
a model key is needed.

- **Boundaries.** Add rule and a rule's own page have **Describe the rule**: "Bots may not visit
  social media sites" becomes a CEL rule, still editable, with what it does read back under it. A
  rule is now checked before it is saved, and one that can't be read is refused with what is wrong
  (`A rule can't check "mcp.sever". mcp has server, tool and effect.`). Rules already saved are not
  checked again, so a broken one can still be removed. The preview runs as the rule is typed, and
  replays app calls as well as computer actions, so a rule about an app, such as
  `mcp.server == "salesforce" && mcp.effect == "write"`, no longer previews as changing nothing.
  Every save of the boundaries is on Audit as "Boundaries saved", with the rules added and removed.
  The shipped "Stay off social media" template also stopped dropbox.com and netflix.com; it now
  stops only the sites it names.
- **Team approval rules.** Admin > Approvals > Team rules has **Describe it in words**. A sentence
  such as "Let the sales assistant update opportunities in Salesforce without asking" becomes rule
  rows, each checked against this OpenBot's real apps, tools and Bots, and replayed over past
  decisions: "Would have changed 4 decisions: removes 3 asks, of which 1 a person had denied; adds
  1 ask." Every team rule save now records the rules before and after.
- **A Bot's actions in one app.** On a Bot's page for an app (Admin > Plugins > the app > the Bot),
  a sentence such as "Reads everything and writes drafts, but never sends or deletes" and **Choose
  actions** pick the exact actions. The page shows which actions turn off and on, and how that
  compares with what the Bot did recently. Nothing changes until **Save changes**, and the switches
  still work one at a time.
- **Guidance for auto-review.** Admin > Approvals > **Guidance for auto-review** takes guidance for
  the AI reviewer, such as "Any change to a deal worth more than $100,000 needs a person to approve
  it." Guidance that would switch safety off or let everything through is refused. It can be tested
  first, by replaying the reviewer with it over up to the last 25 requests people allowed or denied
  (one model call each, said before it runs), to see where it agrees with them. Built-in safety
  still decides first.
- **Network allowlist.** The Network policy dialog (Admin > Computers > Network) opens with
  **Describe the allowlist**: "Only Salesforce and Google Workspace" becomes entries that include
  the domains those vendors publish for allowlisting. Each entry is checked by the parser the
  computer's network filter uses, and the list is replayed over recent page visits ("this list
  would block 3 that are allowed today"). Only page visits are recorded, so connections made from
  the shell or by a page itself are not counted. Fixed with it: saving a policy that held a domain
  with a port, such as `intranet.example 8443`, dropped the port and allowed every port.
- **Permissions.** Admin > Permissions has **Describe it in words**. "Contractors can't use their
  own computer" becomes the organization, role and group switches it takes, with every member's
  permissions before and after, and what anyone who loses one used it for in the last 30 days. The
  switches are saved together, as one change.
- **Ask the audit trail.** Audit has an Ask box. A question such as "Gmail changes by a routine last
  week" becomes filters, by app, tool, effect, action and rule, shown over the trail's own rows.
- **What would happen.** Admin > What happened > **What would happen** reads a question such as
  "Could the Sales Bot send an email from Gmail when a routine runs it?" as one action, shown as
  fields to correct. **Check** then runs OpenBot's own controls on it, with no model, in the order
  they apply, and shows each one's verdict, which one decides, and a link to where it is set. Every
  computer action and app call on Audit has **Why?**, which runs the same check on what the row
  recorded and says when today's settings would decide it differently.
- **Audit names the rule that stopped an action.** A blocked row reads "Stopped by: Bots may not
  visit social media sites" when the rule has a name, with the rule under it cut to two lines and
  **Show full rule** to read the rest. A long rule used to make one row hundreds of pixels tall.

### Smaller changes

- A page a Bot's browser couldn't open, or that a boundary refused, is one line in the conversation,
  such as "Blocked: Open x.com", where it was an empty grey box saying "This turn did not open a
  page."

- An interface a Bot draws in a card, such as the "Build a trip budget" starter task, has one frame
  in the conversation. It had a second border around the card, with a gap between the two.
- Onboarding's OpenBot for Business step says what OpenBot for Business is before it asks for a
  demo: work sign-in, Bots shared in Slack and Microsoft Teams, and the controls and audit trail,
  beside the picture of running OpenBot yourself that the step showed before. Book a demo then
  opens the calendar in the step, and its cookie banner no longer covers it.
- The sidebar is solid again, without the frosted glass and the orb's colours behind it, and the
  app is set in Inter again rather than Atkinson Hyperlegible Next. Inter now loads as the page's
  own font, where the page had asked for an installed Inter and so fell back to the system font on
  a computer without one. The page's background is its earlier shade, and OpenBot's name at the top
  of the sidebar highlights on hover again, without the orb beside it.
- New Bot's first screen is as it was before 1.0.0: the simple Bot's form, with **Connect a custom
  agent** opening the list of frameworks, in their earlier order. LangChain keeps its own name and
  mark.
- The OpenBot version sits to the right of your name at the foot of the sidebar, where it was a
  line under it.

### Personal edition

- **Adding an app in Browse apps signs you in to it.** Add on an app you sign in to, such as Slack,
  GitHub or Gmail, turned the row to "Added" and signed nobody in, so a Bot then said the app wasn't
  connected. Add now adds the app and opens its sign-in in a new tab, as a Bot's Connect card does.
  Add on an app that takes a key opens its page with the key form. In either edition, an app that
  is added and not signed in to reads **Not connected** beside **Connect** in Browse apps, on
  Connections and on the app's page, where it read "Added" or showed Connect alone. The team
  edition's Add is still the admin's act and reads "Added, not connected" until the admin connects
  their own account. GitHub on Connections no longer reads Connected off the GitHub sign-in alone
  while its tools are not connected.
- **Settings > Learning says Waiting for your review only when a skill is waiting.** With
  **Approve new skills automatically** on, the heading showed while Learning was in progress and
  after it finished, though nothing waited. The section is now **New skills** until a learned skill
  waits for approval, and the team edition's **Waiting for an admin** follows the same rule.

## 1.0.0

**Before upgrading.** Two migrations run at start, and the database moves to
`0085_approval_rule_account`. `0084_brokered_accounts` creates a new, empty `brokered_accounts`
table, which fills as people open an app's page in Connections. `0085_approval_rule_account` adds
a nullable `account` column to `approval_rules`. No existing row is rewritten or backfilled,
nothing is dropped and no existing constraint changes. A person's existing connection to an app is
untouched, and calls through it run as before. Going back to 1.0.0-rc.1 or 0.3.4 after people
connect more than one account of an app is not seamless: a rule saved for one account applies to
every account of that app, and Disconnect can leave an extra account connected at Arcade, so
restore the backup taken before the upgrade instead. Four things change for an existing
deployment:
- OpenBot Desktop updates its back end to CopilotKit Intelligence 0.16.0-rc.10 at the next Start,
  saying "Updating the back end to 0.16.0-rc.10. Its data stays." With it, a first back end setup
  downloads all of its images through downloads.copilotkit.ai first, where its own images came
  straight from ghcr.io and Docker Hub, and a setup step that fails reports its own error, which
  OpenBot's log keeps (below).
- The Helm chart's bundled back end (the `intelligence` subchart) is 0.16.0-rc.10, from rc.9.
- The first time anybody opens OpenBot in a browser or in OpenBot Desktop after the upgrade, every
  built-in component description nobody has edited takes this release's wording, so Bots read the
  new Notice, Checklist, Record, Headline figures, Data table, Bar chart, Donut chart and Progress
  against target descriptions (below). Until then, Bots keep the old wording. A component whose
  description an admin saved, or that an admin published or unpublished, on Admin → UI components
  keeps what they chose. Each change is one row in Admin → Audit, "Update a component's
  description", started by this deployment. In the personal edition every built-in description
  follows, and Activity leaves these rows out.
- On OpenBot Desktop, a Bot on LangChain that follows the installer has "Powered by LangChain
  (LangGraph)" in its subtitle changed to "Powered by LangChain" at the next Start, keeping the rest
  of the subtitle, and a Bot picked in setup before 0.3.3 and named "LangChain (LangGraph)" is
  renamed "LangChain". A Bot whose connection you set yourself keeps its subtitle.

### Apps and connections

- **Connect more than one account of an app.** Once an app is connected, its page in Connections,
  and Admin → Plugins for an admin's own account, offers **Connect another account**, on Composio
  and Arcade. Pressing Connect again used to be refused with "You already have an account connected
  to Gmail. Disconnect it first if you want to connect a different one." With several accounts the
  page lists each by its address, with **Make default** and a Disconnect that ends only that
  account. An app whose team account is shared still has one account.
- **A Bot can use the account a request is about.** It is told the addresses of your accounts at
  that app; with none named it uses your default, the first you connected until you pick another.
  A name that isn't one of your accounts is refused, and nothing is sent.
- **An approval names the account** ("Research Bot wants to send email from … on Gmail"), and Always
  allow here saves the rule for that account only, shown as "from" and the address under the rule.
  Once you connect a second account of an app, your own rules that let Bots act on that app without
  asking stop applying, so Bots ask again for each account. Rules that ask or hand off, and team
  rules, still cover every account.
- **Apps that need a key say so before you connect** (on Composio). In Browse apps, an app you
  connect with a key reads "Needs a key from 1Password", and apps you sign in to are listed first,
  where the list was by name alone. Its Connections tile says the same until it is connected, and
  its page says "Needs a key from 1Password. Connect shows where to get one.", where it said the app
  "connects with a key you already have".
- **The key form says where the key comes from.** Above the boxes, Connect says "1Password doesn't
  offer a sign-in here, so it connects with a key from your 1Password account.", what to do at the
  app, and **Get a key from 1Password**, which opens the app's own page, for 33 of the most-used key
  apps and any app whose listing publishes a link. Box labels read in plain words ("Access token"
  for "Bearer Token", "Web address" for "Base URL"), and help text that named Composio says
  OpenBot.

### OpenBot Desktop

- **A back end setup that stops says why.** OpenBot's log now records how every back end setup,
  start, update and stop ended: how long it took, its exit code, what its report says went wrong
  and the end of its error output. A setup that stopped used to leave nothing in the log. The card
  says whether the back end stopped with an error partway, quit without saying why, or could not
  be run, where all three said "The back end could not start."
- When OpenBot Desktop is signed in with a model Learning can't use, Learn now in Settings →
  Learning says "Learning can't run on the model you signed in with. To use it, sign OpenBot in with
  an OpenAI or Anthropic API key, or a Claude or ChatGPT plan.", where it told you to give the back
  end's Learning agent a model and key.
- **A Docker short of CPUs, memory or disk says which, and where to raise it.** When the back end
  refuses to set up for its resources, OpenBot Desktop names what is short with the back end's own
  numbers, such as "Docker has 0 GB of free disk. OpenBot needs 40 GB. Raise the disk limit in
  Docker Desktop > Settings > Resources, or free space in Docker, then Retry.", or the `podman
  machine set` command to run on Podman, where it said "The back end could not start." Setup's
  CopilotKit account step checks the engine first, and one with fewer than 4 CPUs, less than 4 GB of
  memory or less than 40 GB of free disk stops there with the same advice.
- **The first notification after OpenBot Desktop starts is raised**, for a Bot that needs you or
  replies while OpenBot is minimised or behind another window. The first one after each launch used
  to raise nothing, because the app was still checking that notifications were on. OpenBot's log
  now says whether each notification was shown, never what it said.
- **Setup says what is happening.** The screen shown while OpenBot runs says you can show or stop
  it from its icon in the system tray on Windows, where it said the menu bar everywhere, and no
  longer flashes Start's own steps before OpenBot opens. After you accept the terms, the account
  step says "Setting up your apps" while they connect, where it flashed "Sign in to CopilotKit".
  Opening OpenBot after a restart says "Starting the engine machine." while it starts OpenBot's
  Podman machine, and Start's steps say "OpenBot's services" where they said "Containers".
- **Install's bar is full only when it is done.** Once every byte has arrived and the last items are
  still unpacking, the bar keeps moving without filling and the line says "1.1 GB downloaded ·
  Unpacking the last item", where it showed a full bar beside "1.1 GB of 1.1 GB · 1 of 5 items
  remaining".
- The screen shown while OpenBot runs opens on "OpenBot is running", with its Updates section under
  Show OpenBot and Stop OpenBot, as on the stopped screen, where it sat above the heading.
- **App updates download from downloads.copilotkit.ai.** The update feed there names
  downloads.copilotkit.ai for the Windows installer and the Mac update archives, where they came
  from GitHub, and every signature is unchanged. If that download fails, OpenBot Desktop reads
  GitHub's update feed and downloads the same signed version from there, where the update failed.
  The log says where it came from.
- **A Bot with no folders says so in plain words**, as every Bot does after OpenBot restarts: "This
  Bot has no folders it can read right now. Folder access ends when you stop OpenBot. To give it a
  folder, use Choose folder in Settings → Computer." It said "No host folders are granted to this
  Bot."

### Teach a Bot

- **Teach a Bot says what happens after a recording saves**: "OpenBot learns a skill from it, and
  you'll find it in Settings, Learning. Once it's learned, ask any Bot to do it." A row under the
  recording follows it through Learning: **Learn now** before a run, "Learning from your
  recordings" during one, "Ready to review" with **Review**, and "Skill learned" with **Try it**,
  which opens Home with the task in the message box, not sent. A failed run, Learning with no
  model, or a refused Learn now says why, and **See your skills** opens Settings → Learning. With
  the page in the background and notifications allowed, a notification says when the skill
  arrives. It used to say only that the recording was saved to your Learning space.
- **Teach a Bot is one page.** Its title and one line on how sit above the browser, and Your
  recordings sits under it at the same width and scrolls on its own, so a long list no longer makes
  the browser smaller. The page was headed "Browser". Where the browser opens as a window on your
  desktop, the page is as it was.
- **The browser looks like a browser**: tabs along the top, a rounded address bar with a lock on
  https pages, and a search field in an empty tab, sized so the page fills it. While it starts it
  says "Opening your browser…", where the page showed no browser.
- **Record is one button** at the end of the toolbar. It opens **Record a task**, with the task's
  name, the Narration switch (its (i) says what narration is for) and **Start recording**, where the
  name field, the switch and Record sat in a bar above the browser. The narration line shows under
  the browser only while recording, or to say "No microphone found. Narration is off." on a
  computer with none. There, Record no longer asks "Narrate while you record?": it records without
  narration and asks the first time you record with a microphone.
- Your recordings links to Settings → Learning ("See what your Bots learned").

### Conversations

- **A Bot is told which apps it can use from its first message.** Its instructions name each app it
  holds and where it stands for you the way the app's page does, such as "Gmail (connected), Notion
  (needs connecting)". An app you haven't connected is never listed as one it can reach, and a tool
  it holds but isn't offered on a turn isn't called missing. It is told to look an app's tools up
  rather than say it has no access, and in the personal edition never to mention an admin. Bots are
  also told to say what they did in plain words ("I checked your Gmail profile") and never to name a
  tool, such as `GMAIL_GET_PROFILE`.
- **Bots answer in Markdown by default.** Ordinary questions, explanations, summaries and short
  lists come back as a reply. A notice card is kept for an alert that needs you to act, or for when
  you ask for one, and a chart, table or card is drawn when it makes the answer easier to use. Bots
  used to be told to answer with a component whenever an answer had structure, so ordinary answers
  came back as cards.
- **A figure can link to where it came from.** A bar, a progress row, a headline figure or a donut
  chart's legend row links to the record or search its figure came from when the Bot has that
  address, and opens it in a new tab (in OpenBot Desktop, in your own browser). Only web addresses
  become links.
- A chart whose figures are still arriving shows "Drawing the chart…" at the chart's own height,
  where it said "There is no data to chart." A chart that was stopped, or has no figures, still says
  so.
- **+ and Shift+N open a new conversation with To: empty** and the Bot menu open, in the personal
  edition and wherever there is only one Bot, where since 0.3.3 they started with your Bot picked. A
  Bot's own Message link still starts with that Bot, and Send with nobody in To: still keeps the
  message and says "Choose a Bot first."
- **The Bot's screen shows where it is.** In a conversation and in the panel beside it, the address
  the Bot's browser is on sits above the picture. While the Bot has control, a strip over the
  picture names it with **Take control**, where "The Bot has control." and Take control sat in a bar
  under the picture. The panel beside a conversation is narrower, and the full-size view is sized to
  the page.
- **A Bot that is working says so.** Its conversation says "Working" in the sidebar where its time
  was, and Home shows that the Bot is working, with the conversation's name and **Open**.
- A Bot's browsing names the site when it stayed on one, "Browsed example.com" or "Browsed 3 pages
  on example.com", where it said "Browsed 1 page".
- **Approvals for a folder or a Bot's own computer use the words of their step.** The approval
  card, Needs you and a task's waiting line say "Save a file todo.txt in share", "Read a file" and
  "Run a command", where they said "Write file on todo.txt in share". A file on the Bot's own
  computer is named by its path, and its save step reads "Saved a file".
- **A Bot's Activity names an action waiting for your approval the way its card does**, "Click
  the link “Python” on en.wikipedia.org" or "Send email on Gmail", where it read "Approve
  computer_click" with "write" beside it. Approval cards list what an action would send as
  labelled lines, where they showed raw JSON, and a click shows none. In Slack and Microsoft Teams
  the card says it the same way ("Research Bot wants to click the link “Python” on
  en.wikipedia.org"). A saved rule is titled "Click" or "Send email on Gmail" instead of its tool
  id, and the line under it reads "changes in share for Shop", where it read "write on
  host-grant-15407-… for shopper-bot".
- An opened "Looked for a tool" step lists the tools the Bot found by name ("Send email on Gmail"),
  where it showed their ids and the descriptions the search returned to the Bot.

### Personal edition

- Home no longer shows an empty Explore Bots box saying "Nobody has shared a Bot with you yet."
- In Activity, a Bot's call to an app you haven't connected reads "Not connected" with "Gmail isn't
  connected. Connect it in Connections.", or "No longer connected" when it needs connecting again,
  rows already recorded included. It read "The server didn't answer" with raw `[connect-app]` text
  under it, which Admin → Audit no longer shows either.
- Activity names a skill by its title ("Write a skill", where it said "Skill creator"), on older
  rows too. An app a Bot got when you pressed Connect in a conversation reads "Let a Bot use an
  app", "Allowed automatically", where it read "Approve a request for an app", as if somebody had
  approved it.
- An app's page names the setting that makes a Bot ask first by its name, "Always ask before making
  changes", where it said "Ask before acting".

### Smaller changes

- The sidebar floats as frosted glass over the colours of OpenBot's orb, the orb sits beside
  OpenBot's name, and the app is set in Atkinson Hyperlegible Next. The glass turns off with the
  system's reduce transparency or increase contrast setting, and a skin keeps its own look.
- Settings → General, headed "Preferences" before, shows your name and standing instructions as
  rows under About you, each opening a dialog to change it, where both were edited on the page. Dark
  theme, Skin and Message list emphasis sit under Appearance.
- Settings → Notifications shows a switch only for channels that are set up, where the rest showed
  as "Not set up". A choice saved for one is kept and comes back once it is set up. With none set up
  it says "Updates stay in OpenBot", with **How to set them up** for admins and anyone running
  OpenBot themselves, and that your admin sets them up for everyone else. In OpenBot Desktop it says
  they need OpenBot running on a server.
- The skill OpenBot ships as Make a coworker is called **Make a Bot**, and Write a skill's
  description says it saves a new skill rather than a `/` command. Their `/` names are unchanged.
- Activity and Admin → Audit say "Set up an app's sign-in" and "Check an app's sign-in", where they
  said "Register an OAuth client" and "Read an OAuth client".
- Your skills on a Bot's page lists each skill by its title ("Tide report"), where it showed
  "/tide-report".
- A notice card's supporting point that is itself a list is drawn as that list, without a stray
  dot and an extra indent beside it.
- A long link or path in a card's text wraps where it was cut off at the card's edge: in a notice,
  a checklist, a record, a quotation, a data table, an approval, and a choice card's summary and
  options. A choice card's summary is drawn as Markdown, as an approval's is, where it showed the
  raw text, such as `**two**`.
- When a bar chart's figures don't fit above their bars, every bar shows a shorter figure, such as
  "15K" or "3.7K", where they ran into each other. The exact figure shows when you point at it and
  is read out by screen readers.
- **New Bot** lists the frameworks a custom agent can run on under **Connect a custom agent** on its
  first screen, below the form, one line each with its logo, Claude Agent SDK, LangChain, Google ADK
  and AWS Strands first, all four above Cancel and Create Bot in OpenBot Desktop's default window,
  800px tall. Choosing one goes straight to its address, and Back returns to the list. They were
  behind a Connect a custom agent button.
- LangChain is called **LangChain**, with LangChain's own mark, where it said "LangChain
  (LangGraph)": in New Bot, a Bot's "Powered by" subtitle and its Runs on row, and OpenBot Desktop's
  note under a ChatGPT plan.
- Settings → Activity and Admin → Audit reach past the newest 50 events. **Show older events** under
  the last row loads the next page, and the count reads "Newest 50 events", growing as more load,
  until nothing older is left. They stopped at the newest 50 and counted them as if that were
  everything.
- Apps the broker lists in lowercase are named with capitals in Browse apps and when added, such as
  "1Password" where it said "1password". An app added before the upgrade keeps its name.
- Onboarding's Welcome says "Give work to Bots in plain words.", where it said "Hand work to Bots".
- Onboarding's Book a demo step has one button under the calendar, **Not now**, which moves on
  without booking, where Continue sat beside it. Once you book a time, it becomes **Continue**. If
  the calendar can't load, Book a call and Not now show as before.
- The Browse Google Maps starter task asks the Bot to list the walking directions from King's
  Cross step by step, where a Bot could reply with only the walking time and distance.
- A bar chart with any name longer than 12 characters lies on its side, largest first, with each
  name beside its bar (above it in a narrow chat) on up to two lines, the whole name on hover, and
  its figure at the bar's end. "Chart Hacker News" cut every story to a few letters ("2. Car
  unlo…"). Bars with short names still stand up as before.
- The marks for each turn on the left of a conversation show only where the window leaves room for
  them beside the messages, so they never sit on the first letters of a Bot's replies.

## 0.3.4

**Before upgrading.** One migration: `0083_learning_skill_approvals` creates the table
`learning_skill_approvals`, which records who approved a skill learned from a person's recordings
and whether sharing it was asked for. It starts empty and changes no existing row. The database
moves to `0083_learning_skill_approvals`. Six things change for an existing deployment:
- OpenBot Desktop downloads from downloads.copilotkit.ai first, and from GitHub, ghcr.io or Docker
  Hub only when that fails:
  - OpenBot's container images, and the Podman and Compose it installs.
  - A release's source archive and image list, and the lookup of the latest release for a new
    installation.
  - The back end's images when it updates or resumes a setup. Its node is set to pull from
    downloads.copilotkit.ai first: a new one from its first start, an existing one at its next
    download, unless it has a mirror setting of its own. A first setup's own back end images, and
    the k3s and k3d images its cluster starts from, still come from ghcr.io and Docker Hub.

  OpenBot Desktop's own updates still download from GitHub. A failed try at downloads.copilotkit.ai
  goes straight to the original. Nothing new has to be allowed through a firewall, but allowing
  downloads.copilotkit.ai for OpenBot Desktop, its container engine and its back end gives the
  faster path, and GitHub, ghcr.io and Docker Hub are still needed. Self-hosted Compose and Helm
  deployments are not affected.
- The personal edition has no memory (below). Memories and memory sources your Bots already have
  stay in the database but are no longer shown, used or synced. Upgrading deletes nothing, and a
  Bot's Reset still deletes them.
- In the personal edition, **Approve new skills automatically** in Settings → Learning is on. About
  ten seconds after the first start it approves and publishes every skill proposal already waiting
  in your Learning spaces, and your Bots start using them. It then runs every 15 minutes.
- At each start, the personal edition rewrites two things, with one audit row each, and writes
  nothing when there is nothing to change. A Bot that Learning settings carried over from a team
  deployment left out of Automatic Learning is taken back in. Skills you wrote on Settings → Skills,
  which were stored as nobody's, become yours. Skills OpenBot ships stay OpenBot's.
- On OpenBot Desktop, Automatic Learning runs on the model you signed in with, set at each Start,
  so its analysis is paid for by your API key or plan (below). `docker-compose.yml` passes a new,
  optional `OPENBOT_LEARNING_MODEL_TOKEN`, which only OpenBot Desktop sets.
- Going back to 0.3.3 after an admin sets **Who approves skills learned from people's
  recordings**, or after **Approve new skills automatically** is switched in the personal edition,
  makes every conversation fail on 0.3.3, which can't read the saved Learning settings. Restore the
  backup taken before the upgrade instead.

### OpenBot Desktop

- **Updates finish on a slow connection.** Before its back end updates, or resumes a setup an
  earlier attempt left, OpenBot Desktop downloads the back end's images itself, one at a time. A
  download stops only after three minutes with no new bytes, or an hour on one image, and the next
  attempt continues where it left off. Each image used to get the back end's own ten minutes, and
  on a slow line the update failed every time.
- **Downloads show how much has arrived.** Install shows its download in bytes ("1.2 GB of 3.4 GB ·
  1 of 5 items remaining"), where it showed only how many items remained. The back end's download
  shows a bar and its size under "Downloading the back end update" or, on a first setup,
  "Downloading the back end", also as a Back end download card on the Install and Connect your AI
  screens. A download that stops says so and that Retry, or the next Start, continues where it left
  off.
- **OpenBot opens when a back end update did not finish.** A back end that still answers on the
  release it had counts as ready: the window says which release it runs and that the update did not
  finish, and **Show OpenBot** opens it. It used to say "The back end is running but not healthy."
  and stop. The next Start tries the update again, also after Quit, where the back end used to
  refuse to start. A back end whose checks fail is still not healthy.
- **Downloads from GitHub keep trying when they stall**: OpenBot's own files at Install and at an
  update, and the Podman and Compose it installs. An attempt that gets nothing for 30 seconds is
  tried again, six attempts in all with longer waits between, about four minutes at most. A download
  that keeps arriving is never cut off. It used to give up after three attempts in about a minute
  and a half, and an update put the previous version back.
- **OpenBot keeps its address when you quit and open it again straight away.** Start waits up to 30
  seconds for its own ports to free up. It used to move OpenBot to another port, so a tab or
  bookmark on the old address stopped working. A port another program holds still moves.
- **Notifications go through the system.** OpenBot Desktop no longer offers to turn notifications
  on, because they are on. On a Mac, Enable notifications did nothing and the offer kept coming
  back. Clicking a notification brings OpenBot to the front at the conversation it is about, on
  Windows from the notification centre too, through `openbot://` links the app registers.
- **Setup says what Docker Desktop is doing.** When setup opens Docker Desktop, every setup screen
  says "Docker Desktop is starting in its own window. If it asks you to accept its terms or sign in,
  do that there. OpenBot comes back when Docker is ready.", and after 45 seconds that Docker may be
  waiting for you there. OpenBot comes back to the front once Docker answers, after Podman's
  password prompt or the Windows Subsystem for Linux step, and when Install fails or finishes. It
  used to stay behind Docker's window, saying only "Checking your CopilotKit account…".
- **Opening OpenBot Desktop after a restart starts what the back end runs on first**: Docker
  Desktop, or OpenBot's Podman machine on a Mac or Windows. It used to stop at Waiting for the back
  end with "The back end cannot start until the software it runs on is running."
- **Automatic Learning runs on the model you signed in with**: your OpenAI or Anthropic API key, or
  your Claude or ChatGPT plan through OpenBot. With any other sign-in, Settings → Learning says
  Learning can't run on it and what to sign in with instead, and a failed Learning run says why.
  Learning on OpenBot Desktop used to have no model and learned nothing.
- **Recordings reach OpenBot after it moves to another port.** The Recorder used to keep sending to
  the old port, and the recordings stayed in the browser.
- **A Bot's steps in a folder on your computer name the file and the folder** the same way on the
  approval card, on the step and in Activity ("todo.txt in share"). The card used to read "Write
  file on host-grant-…". A step you declined on the card reads "Blocked: Save a file", with the file
  and "You declined it.", where it read "Saved a file", also when the conversation is opened again.
  Opened, "Checked your folders" reads "Folders it can read: share." instead of JSON, and no folder
  step shows the folder's internal id.
- **The Status window and Settings → This computer name every part** of the back end: its setup
  container reads "Setup helper" and an earlier team install's identity service "Bot computer
  identity", where both said "Other part". The Status window says the back end is "On this
  computer" instead of its stack id, which is still in Copy diagnostics.
- At launch, OpenBot Desktop moves its window up when its bottom edge is past the screen's work
  area. On Windows it opened a little lower each time, until the sidebar's account row was behind
  the taskbar.
- Windows lists OpenBot Desktop's publisher as CopilotKit in Settings → Apps and in Programs and
  Features, where it said "copilotkit". Ctrl+Q in the window quits OpenBot, as the tray menu's Quit
  says, where it did nothing.
- On a Mac, onboarding keeps Back below the window's buttons, and its top strip moves the window.

### Automatic Learning and Teach a Bot

- **Review learned skills in OpenBot.** On Admin → Automatic learning, **Who approves skills
  learned from people's recordings** is **Admins** (the default) or **Each person, for their own
  Bots**. Admins review under **From people's recordings**, and a person sees what waits on
  Settings → Learning. A skill a person approves reaches only their own Bots until they press **Ask
  to share** and an admin approves it under **Sharing requests**. Skills published before the
  upgrade keep reaching the Bots they reached. See
  [Automatic Learning](docs/automatic-learning.md#reviewing-learned-skills).
- **Your recordings on Teach a Bot.** Teach a Bot lists your recordings, newest first, with how each
  ended, and one the Recorder sends later appears without leaving the page. The Recorder's popup
  links to it. The list needs Intelligence 0.16 with recordings switched on.
- **The personal edition has Settings → Learning**, with **Learn now** and **Approve new skills
  automatically**, which is on: it approves what OpenBot proposes from your recordings and
  conversations shortly after each start, every 15 minutes, and when you open the page. Turn it off
  to review each skill yourself.
- **Learned skills read in words.** Each is named in words where it showed its hyphenated name, and
  its steps show without the SKILL.md file name or the Recorder's notes such as "(tag=a)". Opening
  one of your skills lists the recordings it was learned from under **Learned from**. What a Bot
  uses is unchanged.
- A recording the Recorder can't send yet says it wasn't saved to your Learning space yet, and why.
  It used to read "Saving" for the half hour the Recorder retries.
- A recording made right after OpenBot's computer starts is saved. In the browser shown inside
  OpenBot, the computer's network filter used to turn the Recorder away until a page had loaded,
  and the recording was held ("Learning capture is paused") and tried again only every five minutes.
- Narration that can't hear you (no microphone, or the browser refused it) stays off after Stop
  and the next Record until you turn it on, and "We're capturing your voice" shows only while a
  recording hears you; otherwise it reads "Narration is on." Narration used to turn itself back on
  after Stop and say it was capturing your voice with nothing recording.
- Teach a Bot's description says to press **Record**, the button the page shows, where it said
  "Start recording".

### Apps and connections

- **An app's tools are named in words everywhere you read them**: Activity, Admin → Audit, a
  conversation's steps, approvals and a Bot's "What it can do" say "Get IMAP settings", not
  "Settings get imap", and "Fetch thread messages", not "Fetch message by thread id". "What it can
  do" lists every app's tools as commands, so Routines reads "Complete goal, Create goal". In the
  personal edition an app's page lists its tools by those names, in order, where it showed stored
  names such as `GMAIL_ADD_LABEL_TO_EMAIL`, each with the first sentence of what it does in plain
  words ("Permanently deletes a Gmail filter.", where it read "Tool to permanently delete a Gmail
  filter by its ID"). Admin's app page keeps the stored names.
- **Work apps are connected through OpenBot.** Connections, an app's page, the app directory, a
  conversation's connect cards and Admin → Plugins no longer name Composio or Arcade ("Browse
  Composio" is now "Browse apps", "Through Composio" is now "Through OpenBot"). Admin pages still
  name the setting to set, such as `COMPOSIO_API_KEY`. When connecting, re-checking or
  disconnecting fails with a message that names Composio, you read a plain sentence and the full
  message goes to the server log. The directory no longer lists Composio's own toolkits (Composio,
  Composio Search and Browser Tool); one already turned on keeps working.
- **A Bot can read a whole day of Gmail** connected through Composio. A listing returns sender,
  recipients, subject, time, labels and Gmail's snippet for up to 20 messages per call, with the
  token for the next page, and says how many of the matches it holds when there is another page. A
  message or thread read whole keeps its decoded body, Cc and Reply-To. Listings used to carry each
  message's raw MIME, tens of thousands of characters per email, so a Bot saw part of the first
  email and a large page failed as too large. For any app connected through Composio or Arcade, a
  list over the 20,000-character limit is cut between whole records, with a note naming the call
  that reads the rest, where it was cut mid-record.
- **A conversation's Connect card opens the app's sign-in on the first press**, Notion included,
  and says "Opening sign-in…" while it does. In the personal edition the first press used to only
  turn the app on, and Notion's card refused with "Notion has no tools to give yet". Messages that
  sent you to Plugins or to an admin now name Connections and the step to take.

### Conversations

- **A skill picked from the `/` menu reaches the Bot.** OpenBot gives the Bot that skill's
  instructions for that message, for built-in Bots and Bots at their own address, in a new
  conversation and in one with several Bots. The Bot used to get only the command and guess what
  the skill was, and a built-in Bot on a Claude plan answered "Unknown command" without asking the
  model. A command in the middle of a message, or for a skill the Bot doesn't have, does nothing.
- **After you answer an approval, the conversation shows the Bot working** until it has carried on
  and finished, and its reply arrives whole. If the Bot then reaches another action that needs your
  approval, it stops and asks in the conversation, and does nothing more until you decide. The
  conversation used to look idle while the Bot was still going, the reply could stop part way until
  the conversation was opened again, and a second approval was never shown while the Bot was run
  again and could reply without it. The action itself was not carried out.
- **Opening a conversation shows each reply once and whole**, also when you come back while the Bot
  is answering. A reply could appear twice in one bubble, and one the Bot was still writing stopped
  mid-word, both until a reload.
- **The Bot shows it is still working through a run of steps**: the step still running shimmers,
  and once every step has its answer "Thinking" shows under them until the reply starts. The steps
  used to sit still with nothing under them, as if the Bot had stopped.
- **A Bot signed in to a ChatGPT plan works with every app it has.** ChatGPT refused the whole
  request when one of the Bot's tools took an email address (HubSpot's and Google Calendar's, for
  example) or used a lookahead pattern, and the conversation ended with "Remote agent ended without
  a terminal event." OpenBot now sends every model only the parts of an app's tool description that
  OpenAI and Anthropic document as supported, and the app still checks what the Bot sends. Some
  tools that reached the model with no arguments named now have their arguments.
- **A run that ends without an answer says so**: "The Bot stopped before it finished answering. Try
  again.", and a model provider's refusal says which provider turned the request down, where the
  conversation showed "Remote agent ended without a terminal event."
- **In a conversation with several Bots, a Bot's question waits above the message box**, as it does
  with one Bot, and what you send next answers it, unless you @ another Bot. The Bot then replies in
  the conversation. The question used to never reach you there.
- In a new conversation, typing @ before the first message lists the Bots in To:, and with two or
  more, a first message addressed to one goes to that Bot only. @ used to say "No Bots in this
  conversation" until something had been sent, and the first message went to every Bot.
- **Notifications say what happened.** When a Bot set to notify you of everything replies while
  OpenBot is out of sight, a notification gives its name, "replied" and the first line of its reply,
  once its turn is over. If the turn ends waiting on you, the notification says the Bot needs you
  and opens the waiting conversation, where it opened the Bot's page. Neither appears while you are
  looking at OpenBot.
- **A Bot waiting on an approval, choice or form card shows under Needs you**, in its Activity and
  as needing input on a task's conversation, and you get its "needs you" notification. Nothing used
  to show it was waiting.
- Text a Bot writes into a card (a notice, a record, a checklist, a quotation, an approval, a
  table) is drawn the way its replies are: links can be clicked, and bold, lists and inline code are
  formatted. Cards used to show the raw markdown, such as `[Sender](https://mail.google.com/...)`.
  Titles and labels stay plain.
- The starter tasks in your first conversation are Chart Hacker News (a web search drawn as a bar
  chart), Browse Google Maps (the Bot's own browser looks up opening hours and walking directions),
  Triage my inbox (the two emails from the past 24 hours that most need you, changing nothing, with
  Gmail's connect card first if Gmail isn't connected) and Build a trip budget. Summarize email,
  Find weekend plans, Read a webpage and Try a browser task are gone.

### Personal edition

- **No memory.** The Memory rows on the Bots page and on a Bot's page are gone, and a Bot's
  check-ins move to its What it can do page. Bots are offered no memory tools and bring no memory
  into a conversation, check-ins no longer form memories, and connected apps are no longer read as
  memory sources. Settings → This computer, Settings → Setup and OpenBot Desktop's Status window no
  longer say the back end keeps memory (above).
- **Your skills show on a Bot's What it can do**, the ones you wrote on Settings → Skills, each with
  its switch, on for a Bot made a moment ago too. It read "No skills yet".
- **A Bot's page speaks to one person.** Setup names what runs the Bot ("Runs on LangChain
  (LangGraph)") instead of the address of the harness OpenBot started for it. Pinned, Hidden and
  the Bots list's Hidden section drop "Only your list changes." Reset reads "Delete your
  conversations with it and its scheduled work", and its notice no longer mentions other people's
  conversations or memories. Delete says you can still read your conversations with it, where it
  said "Deletes it for everyone."
- **An app's page speaks to you**: "Connect your Gmail account so your Bots can use it", "You sign
  in to Gmail in your browser. OpenBot never sees your password.", and summaries such as "Your pages
  and databases.". An app whose tools list only after sign-in says "Connect your Notion account
  above to list its tools.", where it printed raw `[connect-app]` text, which Admin no longer shows
  either. Where connecting apps isn't set up, it points to Settings → Setup, and notices after a
  sign-in no longer say to ask an admin.
- The New Bot sheet lists every app that is turned on, which every Bot gets, with nothing to untick.
  It listed only some of them as ticked boxes, often Routines alone.
- Settings → Setup no longer mentions memory or an admin: the Back end row reads "Keeps your
  conversations and skills", More apps compares with the apps OpenBot comes with, and its links name
  Keys and Computer.
- Settings → Browsers says a recording goes to your own Learning space in OpenBot's back end and is
  used only for your own Skills, evaluations and insights, where it said your organization's.
- Settings → Computer lists the Teach a Bot browser as "Your OpenBot browser", with Stop browser and
  Clear browser data, where it read "A Bot no longer here". Admin → Computers names whose OpenBot
  browser each one is.
- In Activity, what OpenBot gives the Activity report is one row naming what it reads ("your Bots'
  activity and what was refused"), where it was two identical rows that named neither. A routine a
  Bot creates, changes or deletes shows once, where the Bot's call to Routines was a second row.

### Smaller changes

- Settings → Setup says the Bot computer is Ready whenever the one shared computer answers (the
  personal edition's, or a team deployment's without `COMPUTER_SUPERVISOR_URL`), before a Bot has
  used it and after its browser has closed. It said "Not checked" and that a computer starts when a
  Bot first needs one.
- Onboarding's Welcome says what always asks (deleting, sending, sharing, posting) above the
  approvals switch, which is now "Always ask before making changes" there and in Settings →
  Approvals, with the same words in both.
- Every OpenBot for Business link in the app (Book a call on the self-host banner, Talk to us, Meet
  OpenBot for Business, and the New Bot and Bot Setup links) opens https://open.bot/business. On a
  single-user install, onboarding's Talk to us step is now Book a demo, with the OpenBot for
  Business booking calendar (Calendly) in the step. If it can't load within 20 seconds, the step
  offers Book a call, which opens open.bot/business.
- When OpenBot can't read its saved Learning settings, conversations carry on without Learning and
  the server logs it. Every conversation used to fail.
- In a narrow window, the sidebar closes when you pick a conversation, New conversation, Bots,
  Connections, Teach a Bot, or an item in your account menu, where it stayed open over the page.
- In a narrow window the message box keeps the same margin from the pane's edges as the
  conversation above it, and the starter tasks line up with its text, where both ran to the edge.
- Onboarding's name step leaves room above the orb, so the header with the step dashes no longer
  cuts off its top.

## 0.3.3

**Before upgrading.** Five migrations add columns: `0078_routine_title` adds a nullable
`routines.title`, `0079_tool_unclassified` adds `mcp_tools.unclassified`, false on every existing
row, `0080_listing_revision` adds `mcp_servers.listing_revision`, 0 on every existing row,
`0081_goal_recurring` adds `responsibilities.recurring`, false on every existing row, and
`0082_routine_goal` adds `routines.goal_id`, empty on every existing row, and
`routines.goal_by_title`, true on every existing row. The database moves to `0082_routine_goal`. Eight things change for an existing deployment:
- A goal's tools are named for goals. `create_responsibility`, `list_responsibilities`,
  `update_responsibility`, `report_responsibility_progress`, `run_responsibility`,
  `pause_responsibility`, `resume_responsibility` and `complete_responsibility` are now
  `create_goal`, `list_goals`, `update_goal`, `report_goal_progress`, `run_goal`, `pause_goal`,
  `resume_goal` and `complete_goal`, and `create_trigger` takes `goalId`. The old names are gone, so
  update any Bot instructions, skills or goals that mention them. API routes and the database are
  unchanged.
- At the first start, the saved tools of OpenBot's own apps, Routines and Google Drive (where it is
  added), are brought up to this release's, and every Bot gets Routines' seven new goal tools
  (below). After that, a start changes them only when a release does.
- An app tool whose action is archive, and any app tool its app marks destructive, asks with
  **Allow once** or **Deny** every time, whatever your settings (below). This starts at once, with
  nothing to refresh.
- At the first start, every app of your broker (Arcade or Composio) is listed again once, as
  **Refresh tools** does, so an action its app says nothing about is recorded as a fresh install
  records it: an ordinary change (below). Nobody has to press anything, and the start doesn't wait
  for it. Actions the broker flags destructive, and delete or archive names, still ask every time.
  If the broker can't be reached, an app keeps its actions, which ask as before, and OpenBot keeps
  trying every few minutes and at the next start.
- Existing goals keep their state, but a goal that one of its Bot's routines runs, or that an event
  wakes, now counts as repeating, so its runs no longer complete it (below). An existing routine
  runs a goal when its instruction names the goal's id, or the goal's whole title in quotes. A goal a run already
  completed stays completed, and its routine now says so each time it fires.
- The audit trail records a person's denial as the action's own refusal (`computer.action_refused`
  or `mcp.call_rejected`), and an approved computer action as one `computer.action_allowed`, where
  it wrote up to three. A Bot's actions in folders on OpenBot Desktop are `computer.action_*` events
  (actions `host/read_file`, `host/write_file` and so on), where each was two
  `configuration.changed` rows. OpenBot giving a Bot an app's tools is one `configuration.changed`
  row per Bot and app, where each tool had one. Counts taken from the export or a log collector
  change. Rows recorded before the upgrade keep their old shape.
- A Bot you run at your own address that hands `ask_person` or `message_bot` back to OpenBot
  unanswered now has OpenBot carry it out: the person is asked, or the message is delivered. A Bot
  that calls OpenBot's tools itself is unchanged. Any Bot at its own address is never sent more than
  128 tools in one request, whatever its provider takes: the app tools least like the request are
  left out.
- An existing personal edition keeps its Bots. On OpenBot Desktop the Personal Assistant and the
  Bot picked in setup stay two Bots, and the Personal Assistant is no longer rewritten from the
  package at each Start. The picked Bot's subtitle says "Powered by" and its framework where it
  repeated the framework's name, and a picked Bot named "LangGraph" becomes "LangChain (LangGraph)".
  An OpenBot Desktop installation still on 0.3.1 that becomes the personal edition with this release
  keeps its Bots and gets no Personal Assistant, where 0.3.2 added one.

### Bots ask before archiving or deleting in your apps

- **Archiving asks as deleting does.** An app tool whose action is archive, such as HubSpot's
  `HUBSPOT_ARCHIVE_CONTACT`, archiving a Slack conversation or archiving mail in Gmail, asks with
  **Allow once** or **Deny** every time. Listing archived items, reading archive settings and
  unarchiving don't ask. Archiving used to ask only where any change would.
- **So does any tool its app marks destructive**, whatever it is called: an MCP server's
  `destructiveHint`, Composio's destructive tag or Arcade's destructive flag, such as
  `Attio.RemoveFromList`. The flag used to make no difference to asking.
- **You're asked once.** Bots are told OpenBot asks before these, and a destructive tool's
  description says so, so a Bot no longer asks you itself first.
- **An action its app says nothing about is an ordinary change.** An Arcade action that publishes
  no behaviour flags, such as every AirtableApi and GithubApi action, or a Composio action with no
  label, asks only where any change would (**Ask before making changes**, or a rule). Check-ins,
  tasks and memory still never call one on their own. On an app's page for a Bot, such an Arcade
  action no longer says "destroys things". An app listed before this release is listed again at the
  first start (above).
- **Settings → Approvals says what always asks**, above its switches: payments, passwords and
  security settings are handed to you, deleting, sending, sharing and posting in your apps and on
  websites ask first, and so do edits and commands in a folder on your own computer. A Bot's own
  computer is its scratch space, so what it does there asks only when your settings or rules say
  so. The page said every delete asked first, though a Bot deleting a file on its own computer
  asked only when your settings did. Onboarding says the same about your apps and a Bot's own
  computer, and Bots are told it.

### Goals and routines

- **Ask a Bot for a goal in a conversation and it sets one up.** It used to say it had no goals
  tool and set up a routine instead. Every Bot has the goal tools in Routines, all but
  `report_goal_progress`. A goal made this way reports into the conversation it was asked in, or
  another the person names, and shows on the Bot's Goals page. Creating, changing, running, pausing,
  resuming and completing a goal ask first while **Ask before making changes** is on.
- **Bots say goal**, the word every screen uses, and no longer tell you they "marked the
  responsibility complete". The tools are renamed (above), `create_trigger` sends you to the goal's
  card on the Bot's Goals page, and a goal's steps in a conversation read "Created a goal",
  "Checked goals", "Marked a goal complete" and so on, also in conversations from before.
- **A goal that repeats stays active after its runs.** A goal a Bot sets up to repeat ("every
  morning"), one a routine runs and one an event wakes are no longer completed by one of their
  runs. Each run records its result, and only you end the goal, in a conversation or on its card.
  Its first run could complete it, which left the routine nothing to run. A routine that runs a goal
  you completed or paused now says so, where it ran nothing and said nothing. Editing a goal, on its
  card or by asking a Bot, no longer clears the events that wake it.
- **A routine records the goal it runs.** A Bot making a routine for one of your goals passes the
  goal, and a routine whose firing runs a goal is linked to it then. That link, not the routine's
  wording, makes the goal repeat, lists it under Scheduled and gives the routine its title. A goal
  titled "Email" was taken as run by any routine that mentioned email, so its runs could never
  complete it.
- **A goal's run waits for a busy conversation.** A run that starts while its conversation is in
  use, such as **Run now** while the Bot is still answering there, waits and then runs. After about
  9 minutes it gives up with "This goal's conversation was busy for about 9 minutes, so the run
  never started and nothing was done. Run the goal again when the conversation is free." It failed
  at once, with the platform's 409 error as its reason.
- **A goal that runs only when asked** is counted "on demand" on a Bot's page and listed under On
  demand on its Activity page, where it was counted and listed as scheduled. A goal a trigger wakes
  says so ("Wakes on webhook"), where it said "Runs when asked".
- **A goal a routine runs is listed with it.** On a Bot's Activity page it sits under Scheduled and
  says when it runs ("Every day at 08:00 (UTC), from its routine"), where it read "Runs when asked".
  Each of its runs is named "Run of" and the goal's title, where it carried the goal's own title.
- **A routine can have a title.** A Bot asked to name a routine ("call it Morning briefing") gives
  it that title, up to 100 characters, where it said it couldn't. The title heads the routine's row
  on the Routines page, with its schedule under it, and names it in a Bot's Activity. A new routine
  a Bot makes to run one of your goals carries the goal's title unless you named it, where it went
  by the instruction the Bot wrote for it. Bots are told a routine's id is for their tools only, and
  not to read it out.
- **Bots tell you a routine's next run on your clock**: a Bot that creates, changes or lists a
  routine is told "Saturday, November 7, 2026 at 9:00 AM UTC, 6 minutes from now", where it was told
  "2026-11-07T09:00:00.000Z", so it no longer says a run due in minutes is tomorrow.
- **A Bot page's Activity list reads in words.** A routine's schedule reads "Every day at 09:00
  (UTC)", as on the Routines page, where it read "Repeats on 0 9 * * * (UTC)". Each title stays on
  one line with an ellipsis and shows whole on hover, and a routine's row carries its whole
  instruction, where it was cut at 120 characters. A goal's summary, an error, a question, a
  follow-up and a delegated task show as plain text, without Markdown marks.
- **OpenBot's own apps keep up with the release.** At every start the server brings the saved tools
  of Routines and Google Drive (where it is added) up to date with the release it runs, so a tool a
  release renames, rewords or adds reaches an existing installation without anybody pressing
  **Refresh tools**. A start where nothing changed writes nothing, and which Bots have an app, and
  which apps are on, stay as they were. Apps from MCP servers are not refreshed at start, and
  Composio and Arcade apps only once, at the first start after this upgrade (above).

### Questions reach you, and answers show as they happen

- **A question with no answers to pick from**, such as which city you're in, reaches you with a
  field to type the answer. It was refused before you were asked, and the step read "Blocked: Asked
  you", as on the "Find weekend plans" starter.
- **A Claude Agent SDK Bot's question reaches you** above the message box, and your answer goes back
  to the Bot. It showed only as a step, and what you typed back was lost. Its messages to another
  Bot are delivered the same way.
- **Your answer's work streams in the conversation, with Stop.** When a Bot asks you something in a
  conversation and you answer there, its work on your answer appears step by step and can be
  stopped. It showed "Personal Assistant is reading your answer…" (with the Bot's name), with no
  steps and no Stop, until the turn was over. An answer sent the moment the Bot asks always answers
  it, where it could go as a new message and leave the question, and its "1 thing needs you" badge,
  open. A question a routine, a goal or another Bot asked is still answered in the background.
- **A step you declined stays declined** after you write again, and the Bot is told you declined
  it. It turned into "Saved file" on your next message, and read as done when the conversation was
  opened again. A blocked step says what was tried, its target and why ("Blocked: Save file",
  "notes.txt · You declined it."), and a step that never ran because the Bot stopped to wait for you
  reads "Not done. The Bot stopped to wait for you on another step.", where it read as done.
- **The first-use starter tasks step aside** while a Bot waits on your answer, where they covered
  the bottom of its question.

### Claude Agent SDK Bots

- **They answer after you decide** a step they asked about (**Allow once**, **Deny**, **Don't do
  it** or **I did it myself**), also when they asked for several steps at once or you decided more
  than five minutes later. A long browser task is no longer cut off five minutes in: the limit is
  five minutes without progress. Any Bot is told which of the steps it asked for never ran.
- **They answer what you write while one of their steps is still open**, such as after Stop or a
  reload, and your message stays in the conversation. They carried on as if you had said nothing,
  and your message was missing when the conversation was opened again.
- **A step Claude Code refuses before it runs**, such as a table sent with broken data, no longer
  ends the turn in silence. The Bot goes on to retry or answer in words.
- **They answer once when their stream from Claude breaks partway** and Claude Code recovers. The
  Bot used to answer a second time under its first reply, show the same reply twice, leave a
  cut-off fragment above the answer, or lose the answer and keep only the fragment. A fragment can
  still show while the answer arrives, and is gone when the turn ends.

### Activity and Audit

Activity (Settings → Activity in the personal edition) and Audit (Admin → Audit):

- **A denied action reads Blocked.** A Bot's computer action or app call that a person denied
  shows as Blocked ("A person denied it when asked.") and is listed under Blocked, where it read
  Allowed. The person's answer reads "Denied by a person", "Allowed once by a person" and so on.
- **One row per action.** A computer action that failed or was stopped shows once, as "Did not
  happen", and Computer actions lists blocked, failed and stopped actions as well as allowed ones.
- **A Bot's folder actions on your computer are computer actions.** Reading, saving or running
  something in a folder reads "Read a file", "Save a file" or "Run a command", with the file or
  command under it, and is listed under Computer actions. One you denied reads Blocked and is
  listed under Blocked. Giving a Bot a folder reads "Give a Bot a folder" with the folder and the
  Bot, and taking it away or stopping folder access reads "Take a folder from a Bot" or "Stop folder
  access".
- **Activity leaves out OpenBot's own working**: choosing tools for a run ("Choose tools for a
  run", "96 of 96 tools"), written on every turn; which Bot a message went to ("Choose a Bot for a
  message"); the components a build publishes; and the two "Start the computer" rows at every
  start. They are gone from every view of Activity and from its export. Admin's Audit still lists
  them.
- **Rows say what they were about in words**, such as "Save a file" and "Set up Learning", where
  they showed "write_file" and "Change a setting". Admin shows the stored name on hover, and the
  export keeps it. In Activity, what a row acted on is in words too: a tool call's app ("Gmail"), a
  component by its gallery name ("Activity report") with why it was refused, a skill by its name,
  and a saved key by its provider and key ID, where they showed stored names and ids.
- **Bots are named, never shown by id**, here and on the Computers page. A Bot hidden from the
  sidebar is named, a deleted Bot reads "A Bot no longer here", and hovering a Bot no longer shows
  its id. The export keeps the ids.
- **The table fits a 1000-pixel window**, OpenBot Desktop's default: what an action acted on sits
  under it, and who started it under the Bot, so Decision shows without scrolling sideways.
- **The personal edition's page is titled Activity**, as its sidebar entry is, where it was titled
  Audit and spoke of "this deployment's policy". Admin keeps Audit.
- **What OpenBot does by itself is started by OpenBot**: giving every Bot Routines' tools at a
  start, such as the new goal tools at this upgrade's first start, giving every Bot an app's tools
  in the personal edition, turning on Routines, and publishing a build's new components (Admin
  only). These read as started by a person. Activity reads "Started by OpenBot" for them, and for
  every other row OpenBot started, where it read "Started by this deployment", which Admin keeps.
  Giving a Bot an app's tools is one row per Bot, "Give a Bot tools", with the tools and the app in
  words, where each tool had its own "Change a setting" row.
- **A Bot's Activity page links to "Every action this Bot took"**, which opens this page narrowed
  to that Bot until you clear the filter. The link shows in the personal edition, and for admins.
  The page also says it lists the Bot's tasks, routines and goals.

### OpenBot Desktop

- **A new installation starts with one Bot**, the Personal Assistant, running on the framework
  picked in setup. It started with the Personal Assistant and a second Bot named after the
  framework. Its subtitle says what runs it ("Everyday life. Powered by LangChain (LangGraph)."),
  and under its name it says what it does ("Help with email, your calendar, research, planning and
  everyday errands."). Its Setup page changes its name, its subtitle, what it does and its
  Instructions, each on a row of its own. After a change of AI provider it moves to the new
  framework, even after you rename it, and the "Powered by" part of its subtitle names the new one,
  keeping any words you wrote around it. Its Setup page says "OpenBot runs this Bot, so it can use
  its tools without a key." A personal edition started with
  `scripts/start.sh` starts with the Personal Assistant subtitled "Everyday life. Powered by
  OpenBot.", which can be changed the same way.
- **Bots can read folders on your computer.** Press **Choose folder** on a Bot's row under Folders
  on this computer in Settings → Computer. A folder is read-only. The desktop app asks in its own
  dialog before each file change, and before each command unless Settings → Approvals says
  otherwise. Every folder chosen and every call is recorded in Activity, and access ends when
  OpenBot stops. **Choose folder** was refused with ""Local computer access" isn't part of OpenBot
  Personal, so that wasn't done." An OpenBot that OpenBot Desktop didn't start, such as one started
  with `scripts/start.sh` or a team deployment, says "Needs OpenBot Desktop" there, where it said
  the desktop app was offline.
- **Check for updates works on a signed release.** It says "OpenBot 0.3.3 is up to date." (naming
  the version you run) or names the newer one with **Update and restart**. The setup window's
  Updates section said signed updates were not configured. You can also ask from **Check for
  Updates…** in the tray menu, under About OpenBot in the OpenBot menu on a Mac, and from **Check
  for updates** on the Version row of Settings → This computer. A build that doesn't update itself,
  such as an internal build, says so up front ("This version of OpenBot doesn't update itself.
  Install a released version of OpenBot to get updates."), with no button.
- **A log file you can send.** OpenBot Desktop keeps a log file on every platform: each Start,
  Stop, update, container command and update check, and every error, with a UTC timestamp.
  Settings → This computer and the Status window show its folder under Logs, with **Open log
  folder**. It stays on your computer, rotates at 5 MB keeping four older files, and hides keys,
  tokens, passwords, cookies, sign-in codes and email addresses. It used to keep no log file.
- **Conversations on a Claude or ChatGPT plan get a title** in the sidebar, from the plan's own
  model, as the built-in Bots' answers are. With no model key nothing titled them, so each showed
  the start of its first message. A Bot you brought yourself is never run to title one.
- **The setup window offers a saved sign-in only when there is one.** "Use a saved ChatGPT
  sign-in", "Use a saved OpenAI API key" and "Use a saved Anthropic API key" show only when one is
  saved. On a computer with nothing saved they were offered anyway, and Start then failed.
- **The ChatGPT sign-in's own pages show, not a reset connection.** "This sign-in link is out of
  date" and "OpenBot already has this sign-in" came up as a reset connection when the browser's
  request was long, as it is with many `localhost` cookies. And a browser that came back before
  the sign-in was listening was told "OpenBot already has this sign-in" while the sign-in never
  finished; the sign-in now waits for it.
- **The setup window's sign-ins show whose account they are**: CopilotKit's logo on the CopilotKit
  sign-in, Google's and xAI's marks in the "Connect your AI" list, a cloud icon beside "Any
  OpenAI-compatible endpoint", and each provider's mark on its "Sign in with" button. Google's
  button reads "Sign in with Google", where it read "Sign in with Google Gemini".
- **The Claude plan sign-in** says to approve the request in your browser and paste back the code it
  shows, where it said nothing is typed in the window. The link under xAI's API key field reads "Get
  an xAI API key", where it read "Get a xAI API key".
- **The Windows installer shows OpenBot's orb** down the side of its Welcome and Finish pages, in
  the header of its other pages and as its icon, where it showed NSIS's stock artwork. The
  uninstaller has the same icon.
- **On Windows, folders read `C:\Users\you\OpenBot`** under Installed in and in the desktop app's
  approval dialogs, where they read `\\?\C:\Users\you\OpenBot`.

### Personal edition

- **Sign out is gone where nobody signs in**: every personal edition, OpenBot Desktop included,
  and any deployment with `OPENBOT_SINGLE_USER`. Pressing it said "No identity provider is
  configured." and left you where you were.
- **OpenBot, not "this deployment".** An app's page under Connections, Add credential under Keys
  and the Computer page's update dialog say OpenBot where they said "this deployment". Admin keeps
  "this deployment". In both editions, messages anybody can see say OpenBot too, such as "Voice
  calls are unavailable. Check OpenBot's voice configuration."
- **Settings → Setup no longer lists Slack and Teams**, which said "Needs setup" and counted in the
  number beside Setup in the Settings sidebar.
- **A Bot names the app card's real button**: Turn on (then Connect, if the card offers it),
  Connect, Set up for an app that takes a key, or Set it up. It always said to press Connect, which
  the card doesn't show for an app that has to be turned on first.
- **The Activity report works.** A Bot asked for one drew "Not shown: Activity report", saying an
  admin had to give it the data, and the personal edition has no admin. OpenBot now gives the report
  what it reads when the app loads, including the first load after the upgrade, and a refusal says
  "It can't read the data it needs." Its figure for each Bot is the number of rows Settings →
  Activity lists for that Bot. In both editions the report names each Bot and says what was refused
  in words, where it showed ids, and one request writes one row, where a refused one wrote up to
  three.

### The Bot's browser

- **A click, key press or typing that can't finish says why**: the page refused to send its form,
  something covers the element, it is hidden or turned off, or the page is still loading. The Bot
  was told the element was "not on the page any more", and tried the same thing again.
- **A dropdown keeps the Bot's choice.** A Bot that opened a dropdown, typed its choice and pressed
  Enter keeps the choice. Enter put the dropdown back to the option it showed when opened, such as
  "Choose one", so the form was sent without it.
- **A token in a page's address no longer counts as changing a credential.** A Bot filling in an
  ordinary form on a page whose address carries a signature or token after its path (an S3
  presigned link's `X-Amz-Credential=`, a sign-in's `access_token=`) is no longer handed to you. A
  password field, a Change password button or a security page's path still hands it to you.

### Smaller changes

- A check-in's next run is counted on the server's clock, the clock that decides when it is due. It
  was counted on the database's clock, so with the two clocks apart a check-in came that much
  earlier or later than its interval: a database a few milliseconds ahead put a 4-hour check-in a
  few milliseconds past 4 hours out.
- Asked which AI model it runs on, a Bot whose model you pick in the composer names the one the
  model picker shows, such as "GPT-6.1 Terra", and the new one after you pick another, where it said
  it couldn't see its model's name.
- Asked which framework it runs on, a Bot names what runs it, whatever its subtitle says: OpenBot
  for a Bot that runs in OpenBot, the framework picked in OpenBot Desktop's setup, or the framework
  picked from **New Bot**'s list, where it said it didn't know. An agent you already run is told
  none.
- On a Claude or ChatGPT plan, Auto-review and the choice of which Bot an untagged message goes to
  run on the plan. Auto-review asked you about every change it should have judged, and such a
  message went to your default Bot unless it named an app only one Bot has. Auto-review still asks
  you when the plan errors, gives no clear answer or does not answer in time.
- A Bot that runs at another address, on a framework such as OpenBot Desktop's starter Bot or one
  you run yourself, is never sent more than 128 tools in one request, counting the ones your browser
  adds. With an OpenAI key the starter Bot now answers, where every message failed with "Error code:
  400 - Invalid 'tools': array too long". OpenBot's own tools, Routines and web search come first,
  then the app tools closest to what you asked. On a Claude or ChatGPT plan, choosing which tools a
  message needs now runs on the plan, where it failed and every tool was offered.
- The sidebar shows the OpenBot release the server runs, such as "v0.3.3", in small grey type under
  your name at the bottom left. In OpenDots it is under your name in the account menu and the phone
  drawer. Nothing shows when the server has no version, as in development.
- A Bot made with **New Bot** says what runs it under its name: "Powered by OpenBot" for one that
  runs in OpenBot, "Powered by" and the framework for one on a framework from the list, and nothing
  for an agent you already run. Its subtitle was empty. LangGraph is called "LangChain (LangGraph)"
  in that list and in OpenBot Desktop's setup window.
- In an interface a Bot draws, such as the "Build a trip budget" starter task, a total adds up the
  numbers you type, where it joined them as text ("Total $10025080"). A number box you clear counts
  as zero.
- The "Find weekend plans" starter task asks the Bot to check each event's date and any price on its
  source page, and to leave out what it can't confirm.
- A Bot's step reads in words from the moment it starts, whatever the tool: "Drawing an interface",
  then "Drew an interface", where it showed "render_ui", and "Web search" for a tool with no label
  of its own, where it showed "web_search" until the Bot's next step joined it.
- A Bot that can't be reached says so by name: "Couldn't reach Personal Assistant. Check that it's
  running and that its address on its Setup page is right, then try again." The conversation showed
  the connection error, such as "ECONNREFUSED: Unable to connect. Is the computer able to access the
  url?", which now goes to the server log.
- When the model provider refuses a turn, the conversation says so in words, names the provider and
  says what to do, such as "OpenAI didn't accept the API key. Check that it's set, correct and still
  active, then try again." It showed the provider's error, such as "Error code: 400 - Invalid
  'tools': array too long", which now goes to the server log. A Claude Agent SDK Bot's refusal no
  longer reads as its answer.
- A Bot's step that asked for a tool the Bot doesn't have reads "didn't work" and opens to "This Bot
  asked for a tool it doesn't have, so it carried on without it." It opened to the error written for
  the model, listing every tool the Bot has by its raw name.
- A table, chart, card or question a Bot couldn't draw says so in its own card ("Couldn't show the
  data table.") and says to ask the Bot to try again. It showed "Waiting for complete table data…"
  or an empty card for good, also after a reload.
- When a Bot's turn fails partway, after steps such as using its computer, the conversation says so
  under the turn, as it does for a turn that fails at once. It ended on the steps with nothing said.
- A reply that arrives while OpenBot Desktop's window is covered, or while the tab is in the
  background, is drawn in full. It stayed cut off mid-sentence until the window was back in view.
- A notice a Bot draws labels its badge "Good news", "Heads up" or "Problem", where it showed the
  tone's own name, such as "positive".
- With reduced motion turned on in the operating system, a step a Bot is still running shows its
  words, in the same muted tone as a finished step. It showed only its ▸, or nothing.
- Pressing + starts a new conversation with your Bot picked, the default Bot in the personal
  edition and the only Bot wherever there is just one, where To: started empty and you had to pick
  it. With several Bots in the team edition, + opens the To: picker with the caret in it every time,
  where a second press left it closed. You can write the message before choosing a Bot, and Enter or
  Send with nobody in To: keeps the message, opens To: and says "Choose a Bot first."
- A renamed Bot's conversations go by its new name in the sidebar, the conversation header and the
  lists you pick a conversation from, including conversations started before the rename. They kept
  the name the Bot had when each began.
- The sign-in dialog that **Open private sign-in** opens no longer leaves large empty gaps above
  "Use a saved login" and "Enter your login". Its fields sit just below the sentence that
  introduces them, in the dialog and on the sign-in page.
- Settings → Components gallery, and each component's page, say what it shows, such as "Shows what
  your Bots have been doing and what was refused, read from OpenBot's own records." They showed the
  text written for the model ("Show what this deployment has actually been doing..."). In the
  personal edition the intro says every Bot can use all of them, where it said an admin controls
  them.
- Turning off an app you added from Composio's or Arcade's directory, or by its address, takes you
  back to Connections (Admin → Plugins for an admin), where you can add it again. Its page said "Not
  an app. There is no app with that name." An app always listed there, such as Notion, still stays
  on its page, off.
- OpenBot Desktop offers **Sign in with Unbiased AI** on the Connect your AI screen. Signing in opens
  Unbiased AI's approval page in the browser, where a person signs in or creates an account, and
  OpenBot receives an API key for the `pareto` model on Unbiased AI's OpenAI-compatible gateway. The
  key is stored on this computer the way a typed endpoint key is, and an Unbiased AI API key can be
  pasted instead.

## 0.3.2

**Before upgrading.** There are no migrations: the database stays at `0077_channel_opening`.
Fourteen things change for an existing deployment:
- OpenBot Desktop's setup window no longer has **Runtime updates** (moving to a release by its tag,
  verifying a baseline, staging, applying and **Restore previous release**). An installation now
  moves only to the app's own release, on Start, with a database backup first (below). Pinned
  builds (internal and candidates) move too, where 0.3.1 left them as they were. An installation on
  a newer release than the app is still never moved back.
- OpenBot Desktop installs the personal edition, and an existing installation becomes the personal
  edition on its next Start (below). Each person's Bot computer files and sign-ins are carried over
  once into the one shared computer, never over anything already there.
- OpenBot Desktop updates a local back end installed by an older app to 0.16.0-rc.9 on Start, saying
  "Updating the back end to 0.16.0-rc.9. Its data stays." If that fails, Start carries on with the
  back end it has, and tries again the next time. The app carries the back end's CLI from commit
  48a3863 (`copilotkit` 4.34.0-pre.48a3863), which installs that release.
- OpenBot Desktop's Start rewrites `~/OpenBot/.env`: it removes `OPENBOT_BROWSER_URL`,
  `OPENBOT_BROWSER_CONTAINER_URL`, `BROWSER_PORT` and `OPENBOT_BROWSER_ABSENT`, writes
  `OPENBOT_PUBLIC_URL=http://127.0.0.1:<app port>`, `OPENBOT_THIS_MACHINE_CONTAINER_HOST` and
  `COMPUTER_LOOPBACK_RELAYS`, and writes `INTELLIGENCE_API_URL` and `INTELLIGENCE_GATEWAY_WS_URL`
  with `127.0.0.1` where they said `localhost`. The server no longer reads `OPENBOT_BROWSER_ABSENT`.
- A Windows installation of OpenBot Desktop from an earlier release has no updater, so install this
  release by hand once. Later releases arrive in the app (below).
- Claude Agent SDK Bots no longer have Claude Code's own tools (Bash, Read, WebSearch, Agent and the
  rest). They act only through the tools OpenBot gives them, as every other Bot does (below).
- A Bot registered by its own AG-UI or Mastra address is no longer run to name its conversations:
  OpenBot names them itself, as that Bot, on the deployment's model, as it does for built-in Bots.
  Such Bots no longer receive `forwardedProps.copilotkit.ui`, the catalog of components the chat can
  draw (about 100 KB a turn). They still get the `render_ui` tool and its guide. An agent of your
  own that read that field no longer finds it.
- A routine a Bot creates without naming a time zone runs in the person's time zone, when the
  browser sent it, instead of UTC (below).
- In the personal edition, every Bot can ask every other Bot for help. The per-Bot handoff settings
  are hidden, and taking one away is refused with "In OpenBot Personal every Bot can ask your other
  Bots for help."
- `docker-compose.yml`: the Bot computer gets the `NET_RAW` capability, so `ping` works under
  Podman as it did under Docker, and `host.docker.internal`, `OPENBOT_EDITION` and
  `COMPUTER_LOOPBACK_RELAYS`. The server gets `OPENBOT_THIS_MACHINE_HOST` from
  `OPENBOT_THIS_MACHINE_CONTAINER_HOST`. `COMPUTER_SUPERVISOR_CONTAINER_URL` set empty gives the
  server no supervisor; unset, it is `http://supervisor:4300`, as before.
- The Helm chart's bundled back end (the `intelligence` subchart) is 0.16.0-rc.9, from rc.5. Its
  Job that installs Learning's queue waits up to 15 minutes for the back end's PostgreSQL, up from 5
  (`intelligence.learning.queue.migration.activeDeadlineSeconds: 900`). `--reuse-values` drops this
  chart's defaults, so an upgrade run with it keeps the 5 minutes: pass the value, or drop the flag.
- The Helm chart now sets Automatic Learning's model itself (below), so an upgrade that sets
  `intelligence.learning.agent.model` is refused: use `config.learning.model`.
- Three Teach a Bot changes need the Recorder from this release: a recording is said to be saved
  only once the back end has all of it, the first page reached after pressing Record is recorded,
  and the Recorder's statuses name OpenBot's back end.
- A personal edition set up with `start.sh` under v0.3.1 starts on this release. Its package is now
  called `openbot`, and the server would have refused the Personal Assistant it seeded as `personal`
  as another package's Bot and stopped. `brand.yaml` takes `tenant.former_ids`: a deployment set up
  under one of them keeps its Bots, conversations and deployment name. See
  [configuration](docs/configuration.md#brandyaml).

### Starter tasks

- Your starter Bot offers five tasks to try: connect an app, build an interactive answer, search
  the web, read a page in its browser, and add a task to a demo checklist. The suggestions stay in
  your first new starter-Bot conversation, including after an upgrade, and never appear in later
  conversations.

### OpenBot Desktop starts on Windows

A Windows installation of 0.3.1 never finished starting. Now:

- The back end's CLI is given Podman's root connection by name, which Podman accepts where it
  refused the named-pipe address.
- The CopilotKit account step waits, up to 15 minutes, while setup is still installing Podman,
  instead of failing with "Couldn't check your CopilotKit account. Try again."
- Moving an installation that never started (every Windows one from 0.3.1) to this release no
  longer makes an empty database while backing up, and so no longer loops on "Start fresh". With no
  database, nothing is backed up or restored.
- A port counts as taken when anything answers on it. On a Mac, a server listening on every address
  no longer looks free.
- Upgrading or uninstalling no longer fails because the bundled CLI's `node.exe` is still running:
  the installer stops it and waits up to 30 seconds for it to exit before replacing it. The 32-bit
  installer could not see the 64-bit process before.

### OpenBot Desktop has one way to upgrade, with a backup and a way back

When the installation is not on the app's own release, Start stops OpenBot, backs up the database,
sets the previous version's files aside, lays out the new release, downloads its images and starts
it, saying "Updating OpenBot from X to Y. Your Bots, sign-ins and data stay as they are." Any failure
puts the files and the database back and starts the previous version: "OpenBot couldn't update to Y,
so it's still on X, with your data as it was." If the app stopped part way, the next Start puts
things back first. The database is restored even while something else holds a connection to it.

- The line under Start's rows names the step running now: "Stopping OpenBot.", "Backing up
  OpenBot's database.", "Downloading OpenBot Y.", "Installing OpenBot Y.", "Starting OpenBot Y." or
  "Putting OpenBot's database back.", and after a rollback "OpenBot is back on X." On Windows it used
  to say "Stopping OpenBot." for a whole Start.
- Setup lays out only `docker-compose.yml` and the list of images: no source for the server, app or
  worker, nothing installed on the computer itself, and no "Recorder" or "Your browser" rows.
- The first Start after an app update no longer fails updating the local back end while Quit had it
  stopped: it starts the back end first and updates it once it is up.
- OpenBot left running behind the app (an installer closed the app without Quit, or it crashed) is
  no longer shown as current when it is older than the app: the window stays on setup, and Start
  upgrades it. One on the app's release is shown and run by the app, so the menus no longer say "Not
  running", Quit stops it, Stop and Restart work, and so do local folders and the watch that sends
  the window back to setup when the server stops answering.
- Installing shows a progress bar with how many items are left, instead of each image's size and
  speed, and no time elapsed.

### OpenBot Desktop tells you when a newer version is out, and Windows updates itself

OpenBot Desktop on a Mac or on Windows checks at launch and every six hours while it runs, and shows
a bar in OpenBot's own window, "OpenBot 0.3.2 is available.", with **Update and restart** and a close
button. The setup window offers the same, with **Not now**. Closing either hides the offer until a
newer version comes out, across reloads and restarts. **Update and restart** downloads the update
and checks its signature while OpenBot keeps running, then stops OpenBot and restarts the app, and
that Start moves your OpenBot to the new release (above). On Windows the installer then runs with a
small progress window and no questions, and starts the new version; your installation and settings
stay as they were.

Before, only the Mac app's setup window offered an update, checked once at launch, and **Not now**
lasted until the app was next opened; the Windows app never updated itself. The app reads its updates
from `downloads.copilotkit.ai`, and from GitHub only when that does not answer. Internal and
candidate builds have no updater and show nothing, and a self-hosted OpenBot (Helm or Compose) never
checks.

### OpenBot Desktop installs the personal edition

One computer is shared by your Bots, and you start with the Personal Assistant. Before, it
installed the team edition, with its admin screens, the fintech example's Bots and a computer for
each Bot. It runs no supervisor and no bundled Bot containers, so an installation downloads three
fewer images. The Bot framework picked during setup is a second Bot beside the Personal Assistant.
See [Personal edition](docs/personal-edition.md#openbot-desktop).

- **New Bot** works on a deployment with no managed Bot, Desktop included: a Bot can be made from
  instructions alone, where Desktop said nobody could make a Bot at all.
- A Bot computer whose Compose network was recreated is replaced onto the live network, instead of
  failing with "network not found".

### Teach a Bot works inside the OpenBot Desktop window

- **The browser is in OpenBot.** Desktop no longer opens a separate Chrome or Edge window: in the
  personal edition, the browser you teach in runs on your one computer and shows in the page. The
  note explaining why it was not your own browser is gone.
- **Narration stays on the device.** In the Desktop window, what you say is turned into text on
  the computer: by the Speech framework on a Mac, which asks once for speech recognition ("Your
  voice never leaves it."), and by Windows' own speech recognition on Windows.
- **Narration says only whether it is on**: "Narration is on. We're capturing your voice." or
  "Narration is off.", on every deployment. The longer explanations (no microphone, permission
  denied, unsupported browser) are gone.
- **Recordings are saved.** The back end's gateway address was handed to the Recorder as
  `ws://localhost:<port>`, which it refuses, so every Desktop recording was kept in the browser as
  not saved. The server now hands out `localhost` as `127.0.0.1`, on any deployment, and Desktop
  writes its back end's addresses that way.
- **Saved means saved.** A recording is said to be saved to your Learning space only once the back
  end has all of it. One still on its way says "Saving"; one the back end refused, such as one sent
  to a back end with Trajectories turned off, says it wasn't saved and is kept in the browser to be
  sent again later.
- **The first page is recorded.** A page reached while Record was still starting, such as an
  address typed right after pressing it, is recorded as the first step, and network capture starts
  on the page the tab is really on.

### Signing in from OpenBot Desktop

- **Outside sites open in your default browser**, `window.open` included, and come back to
  `127.0.0.1`. Desktop writes `OPENBOT_PUBLIC_URL`, so apps that sign in with their own OAuth, such
  as Notion, can connect, and `TRUSTED_ORIGINS` lists `127.0.0.1` first.
- **The CopilotKit sign-in can't get stuck.** While it waits, setup shows "Check that the page shows
  this code:" with the code, an **Open the sign-in page** link that reopens the approval page, a
  note for an account that lands on the CopilotKit dashboard after choosing an organization, and
  **Cancel**. The back end's own sign-in prompt does the same. Before, an account in several
  organizations waited forever.
- **No "access data from other apps" prompt on a Mac.** The back end's CLI and every container
  command use OpenBot's own Docker configuration, with your context, proxies and plugins but none of
  your saved registry logins, so Docker Desktop's credential helper no longer makes macOS ask, and
  setting up the back end no longer times out behind that question. Everything OpenBot downloads is
  public.
- **A covered window keeps running.** On a Mac, a window opened behind others (at login, or after
  switching away) stayed blank and ran no setup step until uncovered. It now keeps running.

### Claude Agent SDK Bots use only OpenBot's tools, and start however much they hold

- A Claude Agent SDK Bot acts only through the tools OpenBot gives it, with its approvals and
  boundaries; Claude Code's own tools are off. A tool it finds with tool search can be called.
- A Bot holding several apps (HubSpot, Notion and Google Calendar, for one) failed to start with
  "Argument list too long", because its prompt and tool list went on Claude Code's command line. They
  no longer do. If Claude Code can't start at all, the conversation says "This Bot couldn't start, so
  it didn't answer. Send your message again, and restart OpenBot if it keeps happening."

### Bots work in your day and reach what is on your computer

- The browser sends the person's time zone with every run, and Bots are told "Today is <day>,
  <date> in the person's time zone, <zone>". Without it they use UTC.
- A Bot can set up a routine however many apps it holds: the routine tools are never moved behind
  tool search.
- A Bot registered at `127.0.0.1` or another loopback address on the computer running OpenBot is
  reached through `OPENBOT_THIS_MACHINE_HOST` (unset by default; Desktop sets `host.docker.internal`).
  The address you typed is what is checked and kept. A value with a scheme, port or path stops the
  server at boot. `COMPUTER_LOOPBACK_RELAYS` (`<port>=<host>:<port>,…`) relays a computer's own
  loopback ports, and a malformed value stops the computer at start.
- Notion, and any app that lists its tools only under a person's own sign-in, gets its tools when
  the first person connects it. Before, it showed Connected with no tools until an admin pressed
  **Refresh tools**.

### Skills each have their own page

- Skills (Admin → Skills, and Settings → Skills in the personal edition, which was "Skills for every
  Bot") lists each skill as one row with its name, what it does and how many Bots offer it, and the
  row opens the skill's own page. There, each Bot has a switch, the skill's name, instructions and
  tools can be edited (the tools as one row per app), and deleting asks first. **New skill** is a page
  of its own, and opens the skill once saved.
- The `/` menu, the chip it puts in the message box and the badge on a sent message show a skill's
  name instead of its command. The message still carries the command, so a renamed skill keeps its
  badge. On the home page, `/` offers the skills of all your Bots, and a message that uses one goes
  to a Bot that offers every selected skill, with the skills' instructions; when none does, it is
  refused with "No Bot offers all the selected skills. Choose different skills or a Bot with @." A
  Bot picked with `@` gets the selected skills it offers, and the others are left out. The routing
  audit records the Bot that receives the message. The placeholder `summarize` command is gone.
- In the personal edition every Bot offers every skill: the skills there are, each new skill, and
  every skill for a Bot made later. Each Bot is given them once, so a skill switched off for one Bot
  stays off.
- A skill can ask for web research (`@research/search`, `@research/fetch`). Saving one was refused
  with "No tool by that name has been seen here".

### Every screen names the part of OpenBot it means

- No screen names the back end's own product any more; it is all OpenBot. OpenBot Desktop's setup
  window names the parts it installs and starts (the front end, the back end, the database, your
  Bots and the computers they work on), and its progress rows, errors and Status window say "the
  back end": "Waiting for the back end", "Stopping the back end". In the app, Settings, This
  computer shows a "Back end" section, Setup's first row is "Back end", Memory marks a memory "Kept
  in the back end", Automatic learning says "the skills OpenBot proposes" and "Manage Learning in the
  back end dashboard", and the server's errors that reach the browser name the back end. The
  Recorder's disclosure says recordings go to the learning part of OpenBot's back end. Env var names
  (`INTELLIGENCE_API_URL` and the rest), logs and the docs under `docs/` and `charts/` are unchanged.
- The Status window and Settings, This computer list each part by what it does: "Front end and
  Bots", "Background jobs", "Database" and "Bot computer" under "App", and "Conversations, memory and
  learning" under "Back end". Docker's names stay in Copy diagnostics. The menu bar and tray no
  longer have the item that opened the back end's own dashboard.
- A Bot's responsibilities are its goals, on every screen that shows them: "Goals", "New goal", "No
  goals yet", "Create goal", and "Worked on a goal." in the conversation.

### The Helm chart takes an Anthropic key and a model router's address

`secrets.anthropicApiKey` (or `anthropic-api-key` in your own Secret) reaches the server as
`ANTHROPIC_API_KEY`, the way the OpenAI key does. A new `config.model` block names the provider
(`BOT_PROVIDER`), the Bots' default model (`BOT_MODEL`) and a model router's endpoints
(`OPENAI_BASE_URL`, `ANTHROPIC_BASE_URL`), each set only when given, and a provider the server would
silently ignore is refused at install.

- Automatic Learning follows the keys: with an Anthropic key alone, its agent runs
  `anthropic/claude-sonnet-5-5` on it; otherwise it stays on `openai/gpt-5.5` and the OpenAI key,
  as it does whenever the keys are in a store the chart can't read. `config.learning.model` names
  another, as `provider/model`. The chart sets that model through the agent's Secret, so it refuses
  `intelligence.learning.agent.model`.
- The agent reads its model when it starts: after changing `config.learning.model`, or adding or
  removing a key, restart the `openbot-intelligence-learning-agent` Deployment.
- The chart README's upgrade section says what to do when the Learning queue Job runs out of time,
  and why to give your values again rather than `--reuse-values` after a failed revision.

### OpenBot runs on CopilotKit 1.85.0

`@copilotkit/runtime`, `react-core` and `shared` move from 1.83.0, and `@copilotkit/learning` from a
patched 0.0.1. AG-UI stays 1.0.2, the version CopilotKit 1.85.0 itself pins. A run keeps its
conversation until its last events reach the back end, so a failed run's error is no longer lost,
and lets go of it itself when it ends, so the next run, such as the one that carries a command's
result back to a Bot, starts at once. With product telemetry on, each run's analytics context
reaches the back end. Generated interfaces write A2UI's version as `1.0`, and the ones a Bot drew on
0.3.0 and 0.3.1, written `v1.0`, still draw when their conversation is reopened.

### Smaller changes

- A conversation's failed last run shows its error again after a reload or when you come back to
  it. A stopped run is not a failure.
- A Bot knows that an answer it got from another Bot with `message_bot` is that Bot's. Asked to
  quote what Knowledge said, General Assistant quotes it, instead of saying it never arrived or
  calling the words its own.
- Every Bot knows its own name. "Ask the Knowledge Bot for one sentence on Helm", sent to Knowledge,
  is answered by Knowledge; a Bot that tries `message_bot` on itself is told nothing was sent,
  before any approval is asked.
- A new conversation's sidebar name no longer waits a minute when the summary runs before the
  conversation's first run has reached the back end. That miss is retried in 15 seconds, and no
  longer logs `THREAD_NOT_FOUND`.
- On a narrow window, such as Desktop's, the Computer sheet and a Bot's details sheet show the
  conversation's waiting approvals at their top, where the approval used to sit hidden behind them.
  Answering there answers in the conversation.
- Approvals and a Bot's questions are drawn as one kind of card: each answer is a row saying what
  it does, the first is picked, and one button sends the pick and is named for it. Keys 1 to 9 pick
  a row and Enter sends it, on the newest card waiting and never while you are typing. A Bot's
  approval takes words instead in a last row ("Tell the Bot something else…"), which replaces the
  reason field, and a Bot's question in "Answer something else…". Answering folds the card into one
  line with the answer; an app's approval then folds away into the conversation's line for that
  action.
- The model picker under the message box is a CPU icon, with the model and its thinking in the
  tooltip. For a model with thinking levels it opens on two columns, the models and the levels, and
  stays open after a model is picked so its thinking can be picked next.
- Save sits on the right of its form, with Cancel (or "Don't save", "Don't create") before it:
  Profile, Passwords, app consent, a Bot's proposed skill or Bot, and Automatic Learning.
- The personal edition's home page has a **Meet OpenBot for Business** link at the top right, which
  stays closed for the session once you close it.
- A quotation's source no longer starts with a comma.
- The notifications prompt over the message box has the message box's background.
- After a person hands a Bot's browser back, the Bot no longer has to take a snapshot before it
  opens another page. Only clicking, typing, pressing keys and scrolling on the page the person
  left still wait for one. The wait no longer survives a restart, so the first page a new
  conversation opens after OpenBot was quit and reopened no longer fails with "Take a fresh browser
  snapshot after handback before acting." A conversation never shows that instruction, which is
  meant for the Bot.

## 0.3.1

**Before upgrading.** There are no migrations: the database stays at `0077_channel_opening`. Ten
things change for an existing deployment:
- On OpenBot Desktop, the first Start after the app updates to this release moves the installed
  OpenBot to it too. Until now an installation kept the release it was installed at until you moved
  it under Runtime updates. While the old release keeps running, Start checks the installation
  against its release's published manifest and downloads the new release and its images; then it
  stops OpenBot, backs up the database, installs the new release and starts it, which can take a few
  minutes. A move that fails is undone, database included, and the old release starts. Pinned builds
  (internal and candidates), and an installation already on a newer release than the app, are left
  as they are (below).
- OpenBot Desktop installations signed in to CopilotKit with no Composio key get one at their next
  Start: the bundled CopilotKit CLI asks CopilotKit for this installation's own Composio project,
  and the key goes to the app's protected store, never to `.env`. Apps, unavailable on Desktop since
  0.3.0, become available. A `COMPOSIO_API_KEY` in `~/OpenBot/.env` or the environment, or an Arcade
  choice, still wins, and then nothing is asked (below).
- When nobody has picked a model, built-in Bots now answer on `BOT_MODEL` while the provider lists
  it, and otherwise on the middle of the provider's current line: the newest model of each line,
  ordered by price, and the one in the middle (on 2026-11-05, `gpt-6.1-terra`, `claude-sonnet-5-5`,
  `gemini-3.8-flash` and `grok-4.7`). With no `BOT_MODEL`, that replaces the tenant package's
  `default_model` (`gpt-5.6-terra` in the bundled packages) or, on Anthropic, `claude-sonnet-5-5`.
  On OpenAI's own API, `BOT_MODEL` now applies to built-in Bots, where it used to be ignored. A
  `BOT_MODEL` the provider doesn't list gives way to the middle: a ChatGPT plan given `gpt-5.5` runs
  the plan's middle model. Behind a gateway in `OPENAI_BASE_URL`, the configured model stays the
  default while the gateway lists it, and until the provider's list has been read the configured
  model is used. The Bot framework picked at setup, when it is OpenBot's own LangGraph or Claude
  Agent SDK harness, is sent the same model on every run (below).
- Nothing writes a `BOT_MODEL` on your behalf any more, so an unset one means the middle of the
  line. `docker-compose.yml` gives the picked harness an empty `BOT_MODEL` when it is unset, rather
  than `gpt-5.5`. OpenBot Desktop no longer writes `BOT_MODEL=claude-sonnet-5-5` for an Anthropic
  key, and takes out the one it wrote at the next Start; a model chosen on a Desktop setup screen
  (an OpenAI-compatible endpoint's, or a Google or xAI sign-in's) is still written and stays the
  default. The harness answers on the model the server sends each run, and only when the server
  sends none, because it has not read the provider's list, on the provider spec file's model for it
  (`gpt-4o-mini` on OpenAI).
- The server now reads the provider's model list (a plan's own, through its harness) and
  `https://models.dev/api.json` when it starts and every six hours after, whether or not anybody
  picks, and again at once, at most once a minute, when a provider refuses a model as unknown or
  unsupported. A refresh that fails keeps the last good list. `OPENBOT_MODEL_CAPABILITIES_URL`
  points at a mirror of models.dev, or `off` reads none, and then the default is the configured
  model while the provider lists it.
- With `OPENBOT_SINGLE_USER=true` (OpenBot Desktop and the personal edition among them), the one
  person is offered every model the provider lists, with no switch and no allowlist. Admin →
  Providers shows neither, and a model allowlist saved earlier no longer applies.
- In a team, people pick among the models an admin allows under Admin → Providers → Allowed models,
  plus the default, and "Let people choose a model" is gone. Until an admin allows one, people get
  the default and see no picker: a team that let people pick before upgrading has no picker until
  models are allowed there, and one whose list already holds models now shows them, whatever the old
  switch said. A pick on a model no longer allowed, or no longer listed by the provider, runs on the
  default and is kept for when it is offered again. "Only allowed models" still refuses a run on any
  model not allowed, the default included, so with it on, allow the new default (above) or runs
  nobody picked a model for are refused.
- A Bot's commands now run in one interactive bash on its computer, one for each Bot a person uses,
  instead of a fresh `bash -c` each (below). `cd` and exported variables carry over to the next
  command. A command's stdout and stderr come back together as its output, with `stderr` empty, as a
  terminal shows them. Something a command starts in the background with `&` keeps running after the
  command returns, even while it still prints; such a process used to hold the command open until
  its time limit stopped both. Two commands from the same Bot and person run one after the other,
  and the wait counts against each one's time limit. Commands see `TERM=xterm-256color`, and
  `PAGER=cat`, `GIT_PAGER=cat` and `GIT_TERMINAL_PROMPT=0` unless `COMPUTER_SHELL_ENV` passes
  others.
- Upgrade the server and its computers together. A computer from 0.3.0 has no terminal for the
  Computer panel's new Terminal tab to connect to, and refuses every pointer move made with no
  button held, which the live screen now sends as you hover.
- The Python LangGraph and Pydantic AI Bots set no upper bound on `google-genai`, so an image of
  either built from source since 3.0.0 came out on 2026-11-06 installed it, and 3.0.0 sends Gemini
  requests to `/v1` instead of `/v1beta`. Both now hold `google-genai` at 2.34 or later and below 3,
  and the Google ADK Bot names the same range, so Gemini is called on `/v1beta` as before.

### A Bot's commands run in one live shell you can watch and take control of

The Computer panel has a Terminal tab beside the Screen: a real terminal where you watch each of the
Bot's commands typed and its output stream, in colour. Whoever may watch a Bot's screen may watch
its terminal. Take control gives you its keyboard, as it does the browser's, and the Bot waits until
you hand back, then carries on in the same shell. The panel opens on the view the Bot last worked
in, the terminal after a command and the screen after a page; a tab you pick, or a command you click
in the conversation, holds until the panel closes.

- **The Bot gets what it got before.** Each command's output and exit code come back within the same
  time limit (120 seconds unless the Bot asks for up to 600) and the same 64 KB of output, and
  approvals and policy for commands are unchanged. What changes is under Before upgrading.
- **Commands in the conversation and in Activity are terminal blocks**: the prompt and the command,
  the last lines of output with "Show all N lines" for the rest, and how it ended, as "Exit 0",
  "Exit 1", "Running", "Blocked", "Declined" or "Done by you". Clicking one opens the Computer panel
  on its terminal.
- **A shell left busy is not typed over.** If you hand back with something still running in the
  foreground, the Bot's next command is not run and the Bot is told why. A command the Bot sends
  unfinished (an unclosed quote, bracket or here-document) is abandoned at once with exit code 2,
  instead of waiting out its time limit.
- **The shell ends** when the computer is stopped or reset, or after an hour nobody used or watched
  it, and a new one starts when it is next needed.

### Taking over a Bot's screen feels like using your own browser

- **Clicks land at once.** Your browser sends at most one pointer position per screen refresh and
  adds scrolls together, and the Bot's computer replaces a waiting move with the newer one instead
  of playing every move before your click. Clicks, keys and pastes are never merged or dropped, and
  land in the order you made them.
- **The picture is the page as it is now.** The computer sends the next frame only once the last has
  gone out, with at most two on their way to your browser, and a newer frame replaces one still
  waiting, so a slow connection no longer shows frames seconds old. The once-a-second screenshot
  stops while the full-size live view is open, and a hidden tab draws nothing until you come back.
- **Keys and the mouse behave as on your own page.** Hovering is a hover, not a drag with the left
  button held. Letting go of the mouse outside the screen lets go on the page, and releasing Command
  releases the keys held with it. Emoji type as text, Firefox scrolls normal distances, and the
  cursor is an arrow rather than a crosshair.
- **A missed input is a note, not an error screen.** One key or click that doesn't land shows a
  short note in the corner for a few seconds, and the screen stays live. One missed check of who has
  control no longer pauses your input; two in a row do, and the computer still refuses input from
  anyone not in control. A click made the moment the screen appears is held until the connection to
  the computer opens, not lost.

### OpenBot Desktop moves your OpenBot to the app's release when it starts

An updated app used to keep running the OpenBot it was first installed with, so server fixes never
reached an existing installation. Now Start moves a stable app's installation to the app's own
release, through the same path as Runtime updates, and says "Updating OpenBot from v0.3.0 to v0.3.1.
Your Bots, sign-ins and data stay as they are." while it runs. A modified installation is refused
before anything stops.

- A move that fails before OpenBot stopped changes nothing, and the next Start tries again. One that
  fails after is undone, the database restored from its backup, and the old release starts with a
  note saying so. Start does not try that release again by itself; Runtime updates can.
- Stop or Quit during a move stops it, and the next Start recovers it as any interrupted update.
- Runtime updates, and this move, download only the images this installation runs: eight for 0.3.0,
  where the release names nineteen. Staging an update no longer fails on an Apple silicon Mac with
  "no matching manifest for linux/arm64/v8" over the all-in-one `openbot` image, which Desktop never
  runs and which 0.3.0 published for x86-64 only.

### OpenBot Desktop gets your apps from your CopilotKit sign-in again

0.3.0 started every Desktop installation without a Composio key, so apps were unavailable unless you
put your own `COMPOSIO_API_KEY` in `~/OpenBot/.env`. The Account step now connects your apps once
you have signed in ("Connecting your apps…"): the bundled CopilotKit CLI, with its own sign-in,
makes or reuses this installation's Composio project, and the app keeps the key in its protected
store. If that fails, the step says so, with Connect apps to try again and Continue to go on without
apps, and every Start tries again by itself without ever stopping Start. An installation signed in
under 0.3.0 gets its key at its next Start, without signing in again.

### Signing in with ChatGPT in Desktop setup no longer ends on "localhost refused to connect"

- A browser tab that comes back after the sign-in finished (from "Open the sign-in page", or from
  approving again at OpenAI) gets an OpenBot page saying OpenBot is signed in and the tab isn't
  needed. OpenBot answers that address for 15 minutes after a sign-in ends, then gives the port up,
  and gives it up sooner to a new sign-in or to the Codex CLI.
- Starting a sign-in again no longer fails with "port is already allocated". The earlier sign-in is
  stopped first, and so is one you leave by picking another provider, Change, Escape or leaving the
  screen, whose tab then says the sign-in ended rather than "You're signed in". Quit stops it too.
- A tab left over from an earlier attempt can no longer end the attempt in progress: it is told its
  link is out of date.

### Pick the model and thinking effort for every Bot, from the provider's live list

The composer's model picker is now a text button naming the model and its thinking effort ("Claude
Sonnet 5.5 · High"), and its list adds a Thinking group with the levels the model in use accepts,
its default marked. A model is only ever shown, saved and sent the levels it takes, and switching to
a model that doesn't take the chosen effort clears it. The pick is still kept per person and
conversation, a change applies from the next message, and a new conversation saves both before its
first message.

- **Who picks from what.** One person on their own machine picks from every model the provider
  lists. In a team, people pick among the models an admin allows under Admin → Providers → Allowed
  models, which lists each with its maker's mark and thinking levels, and see no picker until one is
  allowed (above).
- **More Bots and every sign-in.** It is offered for the Bot framework picked at setup when it is
  OpenBot's own LangGraph or Claude Agent SDK harness, and on OpenAI, Anthropic, Google and xAI keys
  and sign-ins, any OpenAI-compatible endpoint, and ChatGPT and Claude plans, each listed from its
  own source (see The model list in `docs/configuration.md`). A Bot on any other framework, or a
  harness somebody brought, still picks its own model.
- **Fixed: every message failed on a ChatGPT plan** with "The 'gpt-5.5' model is not supported when
  using Codex with a ChatGPT account". A plan now runs only a model its own list offers.
- **Out of credit says so.** A provider refusing because the account is out of credit or at its
  spending limit now reads as that, naming the provider and quoting it, on built-in Bots (which
  showed "Forbidden" or a retry count) and on the LangGraph harness (which asked you to sign in
  again, and flagged the sign-in as failed). Any other refusal from the provider ends the harness's
  run with the provider's own words, where the run used to stop with no answer.
- Admin → Providers names who serves the model: OpenAI, Anthropic, Google, xAI, ChatGPT plan, Claude
  plan or OpenAI-compatible endpoint, with Google, xAI and Claude marks beside OpenAI's and
  Anthropic's. Each run logs one `run-model` line with its Bot, run id, model and effort.
- `CHATGPT_CODEX_CLIENT_VERSION` (default `0.167.0`) is the Codex client version the LangGraph
  harness names when it reads a ChatGPT plan's list.

### Every step a Bot takes with one of OpenBot's own tools reads as words

Each tool OpenBot itself gives a Bot is named in words chosen for it, in the present while it runs
and the past once done ("Using a skill", then "Used a skill"; "Saved a memory"; "Checked existing
Bots"), where most showed words split from their identifier ("Copilotkit load skill", "Remember
personal fact"). That covers skills, memory, follow-ups, check-ins, responsibilities, asking a
person or another Bot, subtasks, the browser, and files and commands on the Bot's computer or yours.

### The Mastra Bot's image installs from a lockfile

The Mastra Bot was the one Bot image built from version ranges with no lockfile, so two builds of
one release could ship different code, and a build could fail on a package npm had only just
published. It now installs from `agent-mastra/bun.lock` with `--frozen-lockfile`.

## 0.3.0

**Before upgrading.** Forty things change for an existing deployment:
- Migrations `0066_recorder_extension`, `0067_recorder_activity` and
  `0068_recorder_organization_session_expiry` add six tables for the OpenBot Recorder and each
  person's own Learning space (`recorder_connect_codes`, `recorder_connections`,
  `recorder_trajectory_bindings`, `learning_person_spaces`, `learning_skill_sharing`,
  `learning_open_skills`), then nullable columns on the first two. Nothing existing changes, and
  they stay empty until somebody uses Teach a Bot, connects a browser or changes Settings →
  Learning.
- "Teach a browser workflow" is gone, with its routes under `/api/demonstrations`, its instant
  Skill draft, "Save and use with this Bot" and "Run on a schedule". Skills saved from it stay, as
  ordinary Skills, and its recordings stay in the database, unread. Record in Teach a Bot or in a
  Bot's browser replaces it (below).
- Routines is now always on, in every edition. At start, OpenBot adds the Routines app if it is
  missing and gives its tools to every Bot, including Bots made later. It can no longer be removed,
  and a Bot's Routines tools can no longer be taken away (both answer 403). An MCP allowlist never
  refuses it.
- With `BOT_PROVIDER=anthropic` and no `BOT_MODEL`, Bots move from `claude-sonnet-4-5`, which
  Anthropic retires on 2026-11-30, to `claude-sonnet-5-5`, and choosing Anthropic in Desktop setup
  writes `claude-sonnet-5-5`. A `BOT_MODEL` you set is left alone.
- A Bot that deletes, sends, shares or posts, on a schedule too, now waits for approval every time,
  in both editions. An Always allow saved for one of these, including one given on a private-share
  card for a send, no longer applies. Through an app, removing something and a scheduled send now
  ask every time, and paying an invoice or order, running payroll, and upgrading, downgrading or
  changing a paid plan are handed to the person.
- A hosted computer's browser now runs headed by default (full Chromium on the computer's own
  virtual display), which uses a little more memory. `COMPUTER_BROWSER_MODE=headless` (Helm:
  `computers.browserMode: headless`) keeps headless.
- A computer now closes browsers nobody is using when its memory reaches 85% of its limit (in the
  `openbot` image that share counts the database and the API server too), and a Bot's background
  tabs after ten minutes untouched. `COMPUTER_MEMORY_HIGH_PERCENT=0` and `COMPUTER_TAB_IDLE_MS=0`
  (Helm: `computers.memoryHighPercent`, `computers.tabIdleMs`) keep the old behaviour. Helm's
  `computers.browserIdleMs` and `computers.maxBrowsers` now take effect on `sandbox` computers, and
  wherever a value rendered in exponent form (an hour as `3.6e+06`) or was `0`.
- Bots now share one computer per person. Migration `0069_isolated_bots` adds
  `agent_profiles.isolated`, off for every existing Bot. The supervisor stops the old per-Bot
  containers when it starts and leaves their volumes for you to remove. A private Bot's logins move
  to its owner (with the supervisor, its files too); people sign in again once to public Bots, and
  on Helm `sandbox` to every Bot. Helm's computer memory defaults rise to a 2Gi request and an 8Gi
  limit.
- Computers the supervisor or Helm `sandbox` runs are replaced or restarted the first time each is
  used after upgrading, to take a token of their own (and, under the supervisor, the permissions
  package installs need). Files and sign-ins are kept.
- A single-user OpenBot now refuses a request addressed to a host name no setting names and, run on
  your own machine with no address beyond it configured, any other machine. Set
  `OPENBOT_PUBLIC_URL`, `OPENBOT_APP_URL` or `TRUSTED_ORIGINS` to the address other machines use, or
  configure sign-in. A page on another origin that calls OpenBot from a browser must be listed in
  `TRUSTED_ORIGINS`.
- A Bot's endpoint no longer receives `Authorization` or `x-*` headers from the person's request. A
  remote Bot that read one must be given it as one of the Bot's own headers.
- In the `openbot` image, `sudo apt-get` and the other package commands are refused. A Bot uses
  `sudo openbot-apt install <package>`, as its tool description now says.
- Migration `0054_memory_on_intelligence` adds two columns to `personal_memories`. On a deployment
  entitled to Intelligence memory, the memory sweep then copies existing reviewed, switched-on
  memories into Intelligence, a few people at a time each minute; it is idempotent and safe to
  interrupt. Memories awaiting review, paused or forgotten stay local until that changes.
- With nothing saved under Admin → Automatic Learning and no
  `CPK_INTELLIGENCE_LEARNING_CONTAINER_ID`, the server assigns the project's `openbot` Learning
  container once it exists (below). A saved setting, including off, is never changed;
  `OPENBOT_LEARNING_AUTO_ASSIGN=false` (Helm: `config.learning.autoAssign: false`) prevents it.
- Migration `0055_default_opt_outs` adds `default_opt_outs`, where a person's removal of a default
  memory source or check-in is recorded. Each app a person connected with their own account
  then becomes a memory source for each of their Bots that can read it (below). Only removals from
  now on are recorded: a source somebody deleted before the upgrade comes back on that Bot's next
  turn for them (one turned off and kept stays off). `OPENBOT_MEMORY_SOURCE_DEFAULTS=false` (Helm:
  `config.memory.sourceDefaults: false`) prevents it.
- Migrations `0071_proactive_check_ins`, `0072_check_in_read_labels` and `0075_individual_check_ins`
  add the check-in tables, `mcp_tools.declared_read`, and `proactive_settings.subject` and
  `source_link`, and let a Bot hold more than one check-in. Background research already set up keeps
  running as a check-in on everything the person connected (below). It now reads only apps they
  connected with their own account, is skipped when the Bot can read none of them, and what it finds
  reaches them through Needs you and one message an hour instead of a message per suggestion. No
  check-in is switched on by itself unless `OPENBOT_PROACTIVE_DEFAULTS=true`.
- Migration `0070_memory_dedup_per_bot` rebuilds one unique index on `personal_memories` to include
  the Bot that formed the memory (below). It keeps every row. While it rolls out, a server still on
  0.2.0 fails to save a newly formed Bot memory until it is replaced; nothing else is affected.
- OpenBot Desktop now sends OpenBot's product usage events by default (below). This release showed
  no notice of it; a later release says so on the first setup screen. Launching it with
  `DO_NOT_TRACK=1` or `COPILOTKIT_TELEMETRY_DISABLED=1` turns them off with the rest of its
  telemetry.
- Migration `0060_app_access_requests` adds one table, `app_access_requests`, which keeps people's
  requests that an admin switch on an app, grant it to a Bot or connect a Shared app's team account.
  It starts empty.
- Migration `0073_entra_scope` adds a nullable `mcp_servers.entra_scope`. Servers without it behave
  as before.
- Migration `0074_single_user_identity` adds the `brokered_identities` table and lets
  `pending_authorizations.action` be null. **A single-user deployment on Composio connects each of
  its apps once more after upgrading.** At its next start it gets its own user id at the broker
  (below), and its connections recorded under `dev-local-user` are removed from OpenBot, because no
  broker can move a connection to another user id. Nothing is ended at Composio, since other
  OpenBots on the same key may be using those accounts. Deployments that sign people in keep their
  ids.
- Behind an `OPENAI_BASE_URL` that is not OpenAI or Azure, the built-in Bots now reach most
  `openai/...` models through Chat Completions instead of the Responses API (below). A gateway that
  serves only the Responses API needs `COPILOTKIT_OPENAI_API=responses`.
- Interfaces a Bot drew before the upgrade (A2UI 0.9) no longer draw when a conversation is
  reopened. The messages around them stay.
- With both `COMPOSIO_API_KEY` and `ARCADE_API_KEY` set and no `OPENBOT_BROKER_PROVIDER`, the server
  now refuses to start. Set `OPENBOT_BROKER_PROVIDER=composio`, or unset the Arcade key. Migration
  `0058_arcade_provider_backfill` also marks Personal any Composio app that holds accounts but had
  no account mode, which the server used to refuse to call.
- With both `CPK_INTELLIGENCE_API_KEY` and `INTELLIGENCE_API_KEY` set, the server now uses
  `CPK_INTELLIGENCE_API_KEY`. If that one is left over from an older project, remove it.
- A source checkout with no `COMPOSIO_API_KEY` and no Arcade key now has `scripts/start.sh` create a
  Composio project and write its key to `.env`, with `.env.openbot-installation-id` naming the
  installation to CopilotKit. Keep that file across restarts and never copy it to another
  installation.
- OpenBot Desktop for Mac installed from v0.2.0 or earlier cannot update itself. Install a signed
  `.dmg` from this release by hand once; the app it installs offers later releases itself. Building
  the Desktop app from source now needs Rust 1.90 or newer.
- Migrations `0061_suggestion_superseded` to `0065_owner_shared_audience` only add to existing
  tables: a `superseded` status for `proactive_suggestions`, an empty `action_policy.labels`
  (existing boundary rules show as "Custom rule" until named), an index on `work_items`, and the
  nullable `mcp_servers.owner_grants`, `plugin_grants.granted_as` and
  `shared_use_approvals.approved_as`.
- On one shared computer (Helm `computers.mode: shared`, or no supervisor), each person's files for
  each Bot now live in `computers/<person id>~<Bot id>` on the workspace volume (below). Files saved
  before the upgrade stay at the root, where no Bot sees them; move them into a folder to keep them.
- Migration `0056_sign_in_code_step` widens the check on `sign_in_requests.status` to allow
  `code_required`. Upgrade a server and its computers together: an older computer has no
  `/sign-in/code`.
- A "Never submit a form" boundary rule added before this release still reads `key == "Enter"`, so
  Shift+Enter, Control+Enter and Space get past it. Add the preset again, or change `key == "Enter"`
  to `intent == "activate"` in your copy (and in `AGENT_COMPUTER_POLICY` if you took the line from
  `.env.example`).
- The built-in safety rules now hand a refund to the person. A Bot that issued refunds on its own,
  for example with `SHOPIFY_CREATE_REFUND`, hands each one back to you instead.
- With `OPENBOT_SINGLE_USER=true`, an address with no scheme (such as `example.com:3010`) in
  `OPENBOT_PUBLIC_URL`, `OPENBOT_APP_URL` or `TRUSTED_ORIGINS` now stops the server starting instead
  of only warning. Write it with its scheme so it is judged by its host.
- A Bot on the Claude Agent SDK harness starts a new Claude process for every turn instead of
  keeping one per conversation, so each turn starts a little later (about a second or two), and a
  conversation past about 100,000 tokens now leaves out its oldest messages.
- Picking the Bot for an untagged message from home now calls `claude-haiku-5-5` (Anthropic) or
  `gpt-6-luna` (OpenAI) on the deployment's key, and falls back to the Bots' model when the provider
  refuses it. `ROUTER_MODEL` names another. Behind `OPENAI_BASE_URL` or `ANTHROPIC_BASE_URL`, or
  with a model allowlist that leaves it out, routing stays on the Bots' model.
- Admin → Enterprise controls is gone: `/admin/enterprise` opens the Admin overview, and its
  switches are on Permissions, Providers, Identity providers, Computers, Plugins, Automatic learning
  and Audit (below).
- OpenBot Desktop no longer connects to a hosted or self-hosted Intelligence. An installation set
  up that way opens at the first screen and sets up Intelligence on this computer, keeping its
  install, database and Bots; its conversations stay in the old Intelligence.
- On a Podman machine an earlier OpenBot Desktop made, local Intelligence will not start until you
  stop the machine, run `podman machine set --rootful` and start it again. OpenBot's data stays.
- The Helm chart now installs its own Intelligence. A release on managed Intelligence or one of its
  own needs `--set intelligence.enabled=false`; until then the chart refuses the upgrade,
  `--reuse-values` included. `routines.enabled` now defaults to `true`, and a changed value under
  `secrets` restarts the server.
- Migration `0077_channel_opening` adds a nullable `channels.opening`.

### Teach a Bot: do a task once in your own browser, and your Bots learn it

The OpenBot Recorder is a Chrome and Edge extension that records a task while a person does it and
sends it, masked in the browser first, straight to Intelligence as a trajectory in that person's
own Learning space. Every Bot they use then gets the Skills learned from it (next section). OpenBot
hands out a pass for each recording and is told only that one is running: its name, when it started
and how many steps it has. **Teach a Bot** in the sidebar is where a person starts, in every
edition, and it carries a red dot named for the recording while any of their Recorders records.

- **On OpenBot Desktop, and in the personal edition**, Teach a Bot opens your installed Google
  Chrome (or Microsoft Edge where Chrome is missing) as a window on your desktop, in an OpenBot
  profile of its own, with the Recorder in it and already connected as you. The page takes you
  through three steps: what it does, the task's name and narration, then **Open browser and
  record**. Stop from the Recorder's mark at the top of a recorded page, which asks whether to save
  or discard, or with Stop on the page, which says what was saved. Without Chrome or Edge (a Flatpak
  build does not count), Desktop shows a browser inside the page instead and says why.
- **On hosted OpenBot**, Teach a Bot is the computer's Chromium shown in the page, with tabs, an
  address bar, back, forward, reload and Record. It runs on a computer of its own (a supervisor's
  or a Sandbox), only you can see or use it, and it reaches the open web, OpenBot and the
  Intelligence gateway, never anything else inside the deployment. Where every Bot shares one
  computer, Teach a Bot is hidden.
- **In a Bot's own browser**, with nothing to install: open the Bot's screen full size, take control
  and press Record. Only you are recorded: handing control back, or the Bot's request ending, stops
  the recording, and the Bot acts again only after it. Each recording gets its own Recorder
  connection, ended at Stop. Record works where each person has a computer of their own (the
  supervisor, which OpenBot Desktop and laptops use, or a Sandbox) and in the personal edition.
  Where every Bot shares one computer (Helm `shared`, or `AGENT_COMPUTER_URL` with no supervisor),
  it is refused and the panel says why: another Bot's shell could read the Recorder's connection
  there.

What a recording holds is said before the first one, in the Recorder, in Settings → Browsers and in
Teach a Bot: every tab you use until you stop (each shows that it is recorded, with a button that
leaves that site out of this and every later recording), the pages and what is on them, your clicks
and typing, the request and answer of a step that saves something, the conversation with an AI
assistant on the page that speaks AG-UI (OpenBot's own chat included, your messages too), and your
narration once you turn it on, turned into text on your own computer. Passwords, one-time codes,
secret fields, card numbers, email addresses, keys and sign-in tokens are masked in the browser
before anything leaves it; names, phone numbers and amounts are not.

**Settings → Browsers** connects the Recorder in the browser you are using and lists every browser
connected as you, a Bot's browser during a recording included, each with a Disconnect that signs
its Recorder out at once. A connection also ends when your sign-in ends (signing out, signing out
everywhere, an admin removing you or requiring SSO, your organization's session ending) or after it
goes unused as long as a sign-in lasts, and a recording kept for a person who never connects again
is deleted unsent after 7 days. Connecting to another OpenBot, or as another person, always asks
first. The Recorder is not yet in the Chrome Web Store or Edge Add-ons; until it is, OpenBot Desktop
does not add it to your everyday Chrome or Edge.

### A personal edition for one person on one computer

`OPENBOT_EDITION=personal` runs OpenBot for one person on their own machine, without the screens
that govern other people. Unset, or `team`, is OpenBot as before. `scripts/use-personal-edition.sh`
writes its settings into `.env`, and `scripts/start.sh` then starts one computer, no Bot containers
and one Personal Assistant, which runs inside the server. The server refuses to start, naming the
variable to change, unless `OPENBOT_SINGLE_USER=true`, no sign-in provider or
`OPENBOT_ORGANIZATION_AUTH_URL` is set, and `AGENT_COMPUTER_URL` names the one computer with no
`COMPUTER_SUPERVISOR_URL` or `COMPUTER_SANDBOX_NAMESPACE`.

- **Ordinary changes run without asking.** Ask before making changes is off until the person turns
  it on, at onboarding or in Settings → Approvals, and a choice already saved is kept. Paying and
  buying are handed to them, and deleting, sending, sharing and posting ask, as in the team edition
  (below).
- **Web search works from the first start.** The personal edition adds Parallel Search, Parallel's
  free web search with no key, once, so every Bot, including ones made later, can search the web and
  read pages; queries and the addresses of pages a Bot reads go to Parallel. Turned off, it stays
  off (`personal_default_apps` in `enterprise_settings` remembers it). Startup does not wait for it:
  offline, the server asks Parallel for its tools again in the background and on each start until it
  answers.
- **Connections is the one place for apps.** One press connects an app and gives every Bot every
  tool it lists, writes included; an app cannot be taken from one Bot. A Bot that needs an app not
  yet connected offers Connect in the conversation, which turns it on and opens its sign-in.
- **Fixed, with no screen to change them:** local computer access, Slack and Teams, Team Bots,
  Isolated Bots, SSO, action recording, model and MCP allowlists and Skill sharing are off, and the
  computer is never stopped for being idle. Values a team deployment left in the database are not
  read.
- **The menu is Bots, Connections and Settings.** Settings holds saved logins, keys, Skills,
  Computer and Activity. Admin becomes OpenBot for Business, a short list of what the team edition
  adds, and the API behind team-only screens answers 404 (people, identity providers, enterprise
  controls except `/api/admin/enterprise/me`, the admin learning and check-in settings, SCIM, SSO).
- **Teach a Bot works here too.** `scripts/start.sh` starts your installed Chrome or Edge with the
  Recorder in it, as OpenBot Desktop does (`scripts/stop.sh` stops it), and starts the one computer
  as yours (`COMPUTER_PERSON_ID`), so Record works in your Bots' browsers.

See `docs/personal-edition.md`.

### OpenBot Desktop runs CopilotKit Intelligence on your own computer, set up from the app alone

OpenBot Desktop now sets up OpenBot for one person with CopilotKit Intelligence on the same
computer: Account (sign in to CopilotKit and accept the Intelligence evaluation licence), Install,
AI and Start. Install starts on the first click and shows each image's size and speed. The installer
carries a CopilotKit CLI preview (`copilotkit` 4.33.1-pre.256cc68, pinned in
`desktop/intelligence-cli.json`) that installs Intelligence 0.16.0-rc.5, a release candidate and the
same release the Helm chart installs, and its Node, checked against pinned digests. The CLI runs the
Intelligence; sign-in shows OpenBot's own page when the CLI offers it. OpenBot opens once
Intelligence is ready with a valid licence, and the app warns five days before the licence expires.

- **Only this Intelligence.** No hosted or self-hosted option, organization sign-in or Bot picker.
- **OpenBot runs in containers**, from the published `openbot-server` image, not as Bun processes
  the app installed. New installations are Compose project `openbot-desktop`, apart from a source
  checkout's; an earlier one keeps its project and data.
- **A new Podman machine is rootful**, as Intelligence needs. On Windows, setup turns on WSL 2 with
  one prompt and a restart, and says when the machine cannot run it.
- **Settings → This computer**, in the Desktop app only, shows each part's memory, with Restart,
  Stop and Copy diagnostics. Stop and Quit stop Intelligence too, if the app created it.
- **Apps need your own `COMPOSIO_API_KEY`** in `~/OpenBot/.env`.

### Deleting, sending, sharing and posting always ask first

In both editions a Bot now asks before it deletes or removes something, sends to other people (a
scheduled send too), shares or posts, whatever Ask before making changes, a rule or Auto-review
says. The card offers Allow once or Deny: Always allow is not offered, and the server refuses one.
Paying and buying are still handed to you to do yourself, and now also cover an app tool named for a
transfer of money, a payout, withdrawal, charge or order, paying an invoice or order, a payroll run,
an app subscription, or upgrading, downgrading or changing a plan, and buttons such as Transfer,
Place your order, Send $20, Upgrade, Change plan, and Subscribe for a paid plan. Moving a
repository or ownership is not a payment.

The four are recognised only by what the action is called: an app tool's first verb
(`GMAIL_SEND_EMAIL`, `GOOGLEDRIVE_DELETE_FILE`), so marking a comment as spam, liking a post,
cancelling a scheduled send or a request named for the web's POST method
(`STRIPE_POST_V1_PLANS_OVERVIEW`) is neither a send nor a post; or a browser button whose label
starts with the action (Delete, Send, Share, Post) or is exactly Remove, Comment or Reply. Removing
somebody's access asks as sharing. An app call with an email address in `to`, `cc` or any argument
named for attendees, invitees or guests is a send, so a meeting invitation asks through every
calendar app, and so are Cmd+Enter or Ctrl+Enter, and Enter in a box for a message, reply or
comment. Drafts, edits, labels, events with no guests, a Bot's memory, and files and commands on its
own computer stay ordinary. An action whose tool or button doesn't name it (an unlabelled icon,
trashing mail by relabelling it) isn't caught: Auto-review, Ask before making changes or a rule
covers those.

You are asked once: a connector send asks on the send itself, not on a private-share card first,
and a Bot OpenBot runs is told not to put its own approval card in front. See `docs/approvals.md`.

### Each person's Bots share one computer, and a Bot can have its own

Every Bot used to have a computer of its own: on a laptop or Desktop a container per Bot running all
the time, and for a public Bot one set of logins shared by everyone who used it. Now all the Bots a
person uses run on that person's one computer, each with its own browser profile and folder, so a
login belongs to the person and the Bot. Tick **Isolated** when making a Bot, or in its Setup, to
give it a computer of its own; everyone who uses that Bot shares it and whatever is signed in there,
which its Setup says. Admin → Permissions → Isolated Bots decides who may: on for everyone
by default, or limited to roles and groups. A Bot whose owner loses the switch runs on the owner's
computer from its next run, and its Setup says why. A deployment with one shared computer (Helm
`shared`, or no supervisor) cannot isolate a Bot, and the checkbox says so.

The Bots on one person's computer are not kept from each other: a command any of them runs, a public
Bot somebody else made included, can reach anything on that computer. Admin → Computers says so; a
Bot that must be kept apart is made Isolated. Removing a person or deleting an isolated Bot leaves
its computer until an administrator resets it there, which signs every Bot on it out.

With the supervisor on a shared network (Compose), a computer whose container name is longer than
DNS allows (63 characters, which a longer `COMPUTER_NAMESPACE` reaches) is now reached by its short
container id. Before, it started healthy and the server could not reach it.

### OpenBot answers only its own pages, and a single-user install only its own machine

- **Other websites.** The CopilotKit runtime answered CORS for every origin, so a page on any
  website could use OpenBot through your browser. It now answers only OpenBot's own origins (the
  public and app URLs, `TRUSTED_ORIGINS`, and on a single-user install the app's port on loopback
  and on each configured host) and the Recorder. A request that changes something, and every
  WebSocket, from another site's page is refused with 403 in every auth mode. Requests with no
  `Origin` and no `Sec-Fetch-Site` (webhooks, the worker, Bots calling back, the mobile app, CLIs)
  are unaffected, and `/api/auth/*` keeps Better Auth's own check.
- **Single-user installs** (`OPENBOT_SINGLE_USER=true`, OpenBot Desktop among them) admit the
  administrator only for a request addressed to `localhost`, a loopback address or a configured
  URL's host, which stops DNS rebinding; in a container, or once an address beyond this machine is
  configured, any IP address too. Run on the person's own machine with no such address, only a
  caller on that machine is admitted, and `app/serve.ts` and the Vite dev server answer only that
  machine. OpenBot's images set `OPENBOT_IN_CONTAINER=true`, so containers keep admitting callers
  through the container engine.
- **Computer tokens.** Each person's computer and each isolated Bot's, under the supervisor or Helm
  `sandbox`, now holds its own token derived from `COMPUTER_TOKEN`, so a Bot that reads its
  computer's token can open that computer and no other. The one shared computer is unchanged.
- **A Bot's endpoint** no longer receives `Authorization` or any `x-*` header from the request of
  the person running it. The Bot's own key and the deployment's agent token are still sent.

### Bots offer check-ins and tell you when something needs you

Background research is now check-ins, and a Bot asks before it starts one. After it reads something
that keeps changing (a document, a project page, your inbox), it can offer a check-in on that one
thing: a card in the conversation with Turn on, Not now and how often (once a day unless you pick
twice a day, every four hours or every hour). Nothing runs until you accept. A Bot can watch several
things, each listed by name on its Memory page.

A check-in only reads, only in apps the person connected with their own account (never a Shared
app's team account or the deployment's own key), and only what is new since the last check-in that
read everything. When something needs the person it raises an item saying why and where it came
from; when nothing does, nothing is sent. The person hears at most once an hour, with every Bot's
items in one message: in Needs you with a badge and a browser notification, by phone push, and on
Slack, Teams or SMS where they already talk to a Bot. Work on it opens a task in a new conversation
with that Bot, which asks before every send or change. Dismiss keeps an item from coming back from
any of their Bots for 30 days.

Settings → Notifications holds a Check-ins switch for all of a person's Bots and "Something needs
you", where these messages go. Admin → Check-ins turns them off for everyone, sets the daily limit
(24 a day per Bot for each person) and shows counts per Bot. `OPENBOT_PROACTIVE_DEFAULTS=true`
switches on an hourly check-in on everything a Bot can read the first time a person talks to it
alone.

### Each app on a Bot says whether you can use it, and you can ask an admin for the rest

A Bot's page now says, for every work app the Bot holds, what that app is for the person looking:
ready, not connected yet, needing reconnecting, waiting on the team account or on an admin's
approval of who the Bot reaches, not switched on or not set up, or not given to this Bot. On
somebody else's Team Bot it also says whose account the app runs on. Each state comes with the one
step that fixes it: Connect or Reconnect your own account, or Request access where only an admin
can help.

In a conversation, a Bot that needs an app it cannot use puts the same card in front of you instead
of a sentence, including, through a new `show_app_access` tool every Bot holds, an app that is
switched off or not granted to it. The card reads the app's state when it is drawn, so it never
offers a step already taken. Connect on it opens the vendor's consent in a new tab, so the
conversation stays where it was, and it says connected only once the server lists the account. Each
app's card is drawn once per turn.

Admins see waiting requests at the top of Plugins, a count on each app's row and a Requests section
on the app's page. Approve switches the app on and grants the Bot the app's read-only actions in one
press (or says what has to happen first), and Dismiss closes the request. A person may have 20
requests waiting at once.

An account the vendor has lost now reads as lost once a call finds out: a Composio account the
vendor no longer holds is removed so it can be connected again, and a Google Drive or Notion
connection whose refresh token is refused is withdrawn, with Reconnect on the card. Without a
`COMPOSIO_API_KEY`, Connections no longer lists Composio apps nobody could connect.

### Every Bot gives parts of its work to subagents

A Bot, built in or an AG-UI agent somebody brings, can hand a piece of its work to a subagent: a
fresh run of the same Bot, as the same person, with the same tools, approval rules and standing
instructions, that sees none of the conversation and hands back only its answer. Bots are told to
use subagents only when a request falls into several independent parts that each need a lot of
reading (up to five for one answer), to do a single question or search themselves, and to keep
decisions and the answer. A subagent never waits on the person: an action that needs approval is
handed back, and the Bot asks in the conversation. A subtask is a step in the Bot's work line beside
its searches ("Searched the web, read 5 pages and ran 2 subtasks") and opens to its task, its
answer and its steps; one that stopped before an approval says Handed back. OpenBot runs the tool
itself, so a remote agent needs no change.

### People can pick the model a built-in Bot answers on, per conversation

A brain icon in the composer opens a searchable list of models, read from the provider, or from the
gateway in `OPENAI_BASE_URL`, filtered to chat models and to the model allowlist. It is offered in a
conversation with one built-in Bot, and on a new conversation before its first message. The pick is
kept on the server per person and conversation (migration `0076_model_selection` adds a nullable
column), every run there uses it, routines too, and the allowlist and usage records judge the
picked model. Off by default in the team edition: an admin turns on "Let people choose a model"
under Admin → Providers. Off, every run uses the configured model and saved picks are kept. Always
on in the personal edition. Bots on their own framework, and built-in Bots on a ChatGPT or Claude
subscription, keep their own model.

The composer is now two rows: the message box, then attach and the model on the left, dictation and
send on the right. It draws no focus ring, and opening a conversation puts the caret in it.

### OpenBot Desktop installers are signed and at fixed links, and the Mac app updates itself

Each release carries OpenBot Desktop for Mac (Apple silicon and Intel), signed with a Developer ID
and notarized so macOS opens it without Open Anyway, and for Windows x64, code-signed. The newest
stable release's are at `https://downloads.copilotkit.ai/latest/` and
`https://github.com/CopilotKit/OpenBot/releases/latest/download/`, as `OpenBot-mac-arm64.dmg`,
`OpenBot-mac-x64.dmg` and `OpenBot-windows-x64-setup.exe`. A release becomes Latest only once its
signed installers are on it, so these never give an unsigned build or a candidate.

The Mac app checks GitHub's Latest release when it opens and offers **Update and restart**. Nothing
downloads until you press it, and an update not signed with OpenBot's update key is refused.
Windows has no updater. A release candidate is a GitHub prerelease, linked by its version; its app
has no updater and always runs its own release, laid over the folder's installation, data kept.

### An installation moves to a newer release only when you ask, with a backup first

A normal start changes nothing: each installation keeps its release until you move it. In the
Desktop setup window, **Runtime updates** takes a release tag, checks the move is allowed and
downloads the release while OpenBot keeps running; once you accept the downtime it stops OpenBot,
backs up the database, swaps the files and starts the new release, and puts the previous one back if
that fails (with **Restore previous release** when the database changed). In a source checkout, `bun
scripts/update.ts local plan` and `apply` do the same for Docker Compose or host processes, and
`scripts/start.sh` will not start a checkout whose update was interrupted. On Kubernetes, `bun
scripts/update.ts kubernetes plan`, `apply` and `gitops` move a Helm release to the new chart and
image digests, keeping its values, pausing scheduled work and running your backup command first.
Each checks the release's published `release-manifest.json` against a policy you keep, so they start
from a release that published one: this one onwards, not v0.2.0. The server answers `/release` with
its version, commit and repository to a caller on its own machine, and the chart adds
`routines.suspend`. See `docs/desktop-updates.md`, `docs/local-updates.md`,
`docs/kubernetes-upgrades.md` and, for a fork, `docs/upstream-upgrades.md`.

### Arcade can be the deployment's app provider instead of Composio

Set `ARCADE_API_KEY` and an admin can enable Arcade's apps from `/admin/plugins/arcade`, give their
actions to Bots, and let each person connect their own account, as with Composio. A deployment uses
one provider at a time: with both keys set, `OPENBOT_BROKER_PROVIDER` (`composio` or `arcade`) says
which, and switching is refused while the other still holds connections. An app's page says how many
permissions its actions ask for, and warns when Arcade has not said which only read, so every call
will ask for approval. Each Arcade provider needs an OAuth app of your own. On every deployment, an
action whose name no model accepts is listed on its app's page instead of failing the app, and a
call to Composio or Arcade from a screen gives up after 10 seconds. Migrations
`0057_arcade_provider`, `0058_arcade_provider_backfill` and `0059_skipped_tools` add
`pending_authorizations`, `mcp_tools.vendor_name` and `mcp_servers.skipped_tools`. See
[Arcade](docs/plugins/arcade.md).

After a consent, Arcade sends the person to its project's user verifier, which must be this
deployment's `/api/plugins/arcade/verify`. A single-user install points it there through Arcade's
API before each Connect and reads it back, so several on one key take turns. A deployment that signs
people in treats the project as shared and never changes it: until it names this deployment, Connect
is refused before any consent screen, with the exact address to set in Arcade's dashboard, which the
server also names at start. See [Arcade](docs/plugins/arcade.md#the-verifier-url).

An Arcade app has Connect, under Connections and on a Bot's app card, which asks Arcade for
everything the app's actions need in one consent; the action list still approves one action at a
time. Every Arcade connection is recorded in OpenBot, and a Bot's call needs it, as on Composio. A
consent that exists only at Arcade is recorded, with no new consent, when the person opens the app
under Connections or presses Connect. A call Arcade refuses shows the Reconnect card, and Reconnect
asks for the whole app again with no Disconnect first. The connection is cleared only when Arcade
holds nothing for the app, so actions already approved keep working. See
[Arcade](docs/plugins/arcade.md#connect-asks-for-the-whole-app-and-each-action-can-still-be-approved-alone).

### First run takes three clicks at most, and Settings → Setup says what is missing

- Onboarding is an animated Welcome with the Ask before making changes switch (as in Settings →
  Approvals); then, on a single-user OpenBot (`OPENBOT_SINGLE_USER=true`, Desktop included), Talk
  to us, whose Book a call opens CopilotKit's booking page; then the person's name, unless sign-in
  gave one. The step is saved as they go, so a reload or browser Back keeps it.
  `/api/capabilities` gains `localEvaluation`, true in single-user mode.
- A conversation offers notifications once, after the person's first message.
- New Settings → Setup, for admins and single-user installs, reads the new `GET /api/setup`: whether
  Intelligence, the model key, the Bot computer, more apps, and Slack and Teams work, with the page
  or variables that close each gap. The Settings sidebar counts what an admin can fix. Check again
  asks again, at most every 10 seconds; no computer is woken to answer.

### A Bot's owner can give it their own apps

The owner of a Bot can let it use an app they connected themselves, without an admin: from the app
card ("Let Research Bot use your Gmail?"), under Your apps on the Bot's page, or on the New Bot
sheet. Calls under such a grant use the asking person's own account, even on a published Team Bot.
By default this covers apps each person connects for themselves, and Routines; an admin decides per
app, can let owners give a Shared app's team account, and can take away the "Give apps to their own
Bots" capability. Once an app a Bot stopped for is ready, its card sends "Gmail is ready now. Please
carry on." and the Bot resumes; an admin sees the fix itself, such as "Turn on and give it to
Sales".

### Each person's recordings teach every Bot they use, and they choose whose Bots learn too

Every recording joins the person's own Intelligence Learning container, `user-` and 32 hex digits
derived from their OpenBot user id. OpenBot makes it when they first connect a browser, with the
credential that makes the `openbot` container: a service token on a CopilotKit local evaluation
install, or a CopilotKit CLI login against managed Intelligence (Intelligence's runtime key
cannot). Without one, a missing space cannot be made, and the Recorder says Learning will not see
the recording. A run now gets the Bot's own learned Skills, then the person's own, then any another
person opened; on a name clash the Bot's own wins, then the person's. A missing or unreachable space
never fails a run, and Automatic Learning off, or the Bot excluded, still means no learned Skills.

**Settings → Learning** chooses who else's Bots use a person's Skills: only their own (the
default), every Bot in the deployment, or Skills they open one by one. Opening any needs **Admin →
Automatic learning → Skill sharing**, off by default; while it is off nothing is shared, and each
person's choice is kept for when it is turned on.

For recordings to reach Intelligence it needs Product Trajectories (in its licence, and
`FF_LEARNING_TRAJECTORIES`), people's browsers must reach `INTELLIGENCE_GATEWAY_WS_URL`, and the
address the Recorder reaches OpenBot at (`OPENBOT_PUBLIC_URL`, else `BETTER_AUTH_URL` or the app's
own) must be https, or http on `127.0.0.1` or `[::1]`. `OPENBOT_RECORDER_EXTRA_EXTENSION_IDS`
trusts other Recorder builds (a fork, another signing key): each 32 letters from a to p, comma
separated, and any other value stops the server at boot. `OPENBOT_BROWSER_URL` runs people's own
browsers on a separate computer, as OpenBot Desktop and the personal edition do. A computer puts
the Recorder from `OPENBOT_RECORDER_DIR` (its image sets it) in the browsers it opens, and without
it refuses to open a person's browser. A tenant package can no longer name a Bot `person-` and 32
hex digits, the shape of a person's browser. Audited as `recorder.connected`, `recorder.revoked`,
`recorder.connect_refused`, `recorder.bearer_refused`, `recorder.trajectory_refused`,
`recorder.sign_out_failed`, `learning.sharing_changed`, `learning.skill_opened` and
`learning.skill_closed`.

### A Bot's screen is a browser you can work in

A Bot's screen, opened full size, now has tabs, an address bar, back, forward and reload above the
page. Take control and the bar is yours, from the keyboard too; while the Bot has control it shows
where the Bot is, read only. Taking control now records who took it, so on a shared Bot only that
person can use the bar or record.

- **What you type stays yours.** After you hand back, the Bot reads a field you filled as "filled
  in by the person", never its value, in its page snapshot, its page text and its screenshots.
- **A Bot's request for help shows in the conversation**, with its reason and Take control, and
  folds into one line once answered. After you hand back, the Bot is told what you did and says what
  it does next; if it still stops without a word, the card says so and offers Carry on.
- **Clear browser data**, beside reload in a Bot's browser and in your own, asks "Clear this
  browser?" and deletes its profile: cookies, saved passwords, history and site storage, so it
  starts signed out of everything. OpenBot's own Passwords stay. Only the person holding a Bot's
  control can clear its browser. Audited as `computer.browser_cleared`.
- Leaving a conversation while you hold a Bot's control no longer leaves it blank: the Bot's reply
  after you hand back is there when you return.

### Enterprise controls moved onto the Admin pages each part governs

What people may do is on a new Permissions page; the model switch, the model allowlist and model
usage are on a new Providers page; Require SSO and SCIM are on Identity providers; the network
policy and stopping idle computers are on Computers; the MCP server allowlist is on Plugins; Skill
sharing is on Automatic learning; Action Recording and the OpenTelemetry export are on Audit. An old
link to Enterprise controls opens the Admin overview. The model allowlist is now picked from the
provider's own list, searchable, with the configured model marked; a model the list lacks, such as a
remote Bot's, is added by its `provider/model` name.

### A message sent from home opens its conversation at once

Pressing send on the home page opens the conversation straight away, showing the message, while a
Bot is picked and the conversation is made behind it. The real conversation replaces it if you are
still there, and Back opens it if you left. A start that fails returns you to home with the message
in the box and the reason under it. Picking the Bot for an untagged message now runs on a lighter
model (see Before upgrading), and a message that names its Bot with `@` no longer waits for the
audit record of that choice.

### Built-in Bots know today's date, and a run always ends with an answer

Built-in Bots are told today's date (UTC), so "this quarter" or "last week" no longer starts a guess
or a `date` command that waits for approval. The last step a built-in Bot's run is allowed is sent
with no tools, so a Bot that spent its steps searching answers from what it found instead of
stopping with nothing said. Every Bot is told to draw a table or chart once, with its result.

### The Helm chart installs CopilotKit Intelligence with OpenBot

By default (`intelligence.enabled: true`), one `helm install` with `secrets.licenseToken` and
`secrets.modelApiKey` is the whole product: Intelligence 0.16.0-rc.5, a release candidate,
self-hosted on its own PostgreSQL, Redis and object store. Its bootstrap creates OpenBot's project
and `openbot` Learning container, with a runtime key the chart generates, and nobody signs in.
Automatic Learning, on `secrets.modelApiKey` with `openai/gpt-5.5`, and trajectories are on. The
server carries the browser's socket to Intelligence's gateway (`INTELLIGENCE_GATEWAY_PROXY=on`), so
one `kubectl port-forward` reaches everything.

- With the bundled database the chart generates the database password, `secrets.keyEncryptionKey`
  and `secrets.computerToken`, reads them back on upgrade and keeps them on uninstall. `helm
  template` (Argo CD) cannot read them back, so set them there.
- Every workload that reads the database waits for it and its migrations, so `--wait` works on a
  first install.
- The Ingress, and a `LoadBalancer` server Service, carry the tag
  `aws-apn-id-058264219587=pc:avjdxr516uh0mgsqob730tzgy`, which credits CopilotKit through AWS
  Partner Revenue Measurement. No setting turns it off.

### A Bot asked by another Bot answers in its own name

The asked Bot is told who it is and which Bot asked, and gets your conversation as quoted context.
Its answer appears in your conversation word for word under its own name, not retold by the Bot
that asked. Bots are matched the way people say them ("the Knowledge Bot"). An answer for a busy
conversation waits without using up its retries, and one never delivered is audited as
`agent.handoff_failed`.

### Fewer "Verify you are human" pages

Sites behind Cloudflare challenged a Bot's browser on sight, and opening one could restart the
computer and leave the person a blank page to solve.

- A hosted computer runs headed Chromium on its own virtual display by default, behind the same live
  screen. Headless Chromium is what bot checks catch first, and a computer still run headless no
  longer calls itself `HeadlessChrome`.
- The computer no longer restarts on such a page. Images and Desktop run Bun 1.4.3, which fixes the
  connection crash behind it, and the network filter connects to one checked address at a time.
- When the computer or its browser restarts while a Bot waits for a person, the page the request was
  raised on is opened again, through the usual network and page rules, so the person who takes
  control has the check to solve.
- Web Bot Auth, off unless switched on: with `WEB_BOT_AUTH=on` (Helm: `config.webBotAuth: "on"`) and
  an https public URL, every request a Bot's browser sends is signed, with a key derived from
  `KEY_ENCRYPTION_KEY` unless `WEB_BOT_AUTH_KEY` gives one, published at
  `/.well-known/http-message-signatures-directory`. Register the deployment once with Cloudflare
  (docs/configuration.md) for sites that let signed agents through. Every site a Bot visits then
  sees the deployment's URL. `on` without an https public URL stops the server at start.
- On Helm, `computers.egressProxy` sends every computer's traffic through a proxy, such as a
  residential or ISP one, with its URL in a Secret. Off by default; elsewhere `EGRESS_PROXY_DEFAULT`
  does the same, as before.

### A computer closes browsers nobody is using when its memory runs high

A computer's only limits were a count of browsers and half an hour untouched, so a few heavy pages
could take its container past its memory limit, and the kernel then killed processes whichever Bot
was busy (on Kubernetes, every browser at once). A computer now reads its memory as the kubelet
does, before it starts a browser and once a minute. At 85% of its limit it closes browsers one at a
time, least recently used first, until it is under 75%. Never closed: the one being started, the
most recently used, any used in the last minute, a person's own browser, and a Bot's whose wheel a
person holds or has been asked to take. A Bot whose browser was closed starts again on its next
step, still signed in. In the `openbot` image the share counts the database and the API server,
which this protects; a computer outside a container closes nothing for memory. Each close is logged
as `computer-browser-closed-for-memory`. `COMPUTER_MEMORY_HIGH_PERCENT` (Helm:
`computers.memoryHighPercent`) sets the share, and `0` switches it off.

A Bot's background tabs, such as a sign-in popup's opener, are closed after ten minutes unused. The
page the Bot is on, a person's own browser and a Bot whose wheel a person holds keep theirs.
`COMPUTER_TAB_IDLE_MS` (Helm: `computers.tabIdleMs`) sets the time, and `0` keeps them.

Through Helm, `computers.browserIdleMs` and `computers.maxBrowsers` now reach the computer as
written (an hour rendered as `3.6e+06` and was ignored, and `0` was dropped), and all four settings
now reach `computers.mode: sandbox` computers too.

### A Bot can install packages on its computer, and gets no other root

On a computer the supervisor runs (laptop, Desktop, Compose), package installs failed: the container
dropped the permissions `apt-get` needs even as root. It now keeps those few (changing file owners
and switching user) and no others. In the `openbot` image (one container, and every Helm computer
pod), the Bot's user could run `apt-get`, `apt`, `dpkg`, `apt-key` and `apt-cache` through `sudo`,
and an apt option runs any command as root, where the deployment's secrets are. `sudo` now runs only
`openbot-apt`: `sudo openbot-apt update` and `sudo openbot-apt install <package>`, package names
only (`-y` is accepted and changes nothing). `/app`, the API's code and the page it serves, is no
longer the Bot's user's. A Bot's tool description says which to use, by whether its shell is root.

### The Bot's screen opens only when there is something to watch

- Reading, writing or listing a file and running a command no longer open the Bot's screen beside
  the conversation; only work on the screen does. An action refused by a policy, a switch or a
  network rule closes the screen it opened, unless an earlier action in the run opened it; one that
  was allowed and failed keeps it.
- In a conversation, a Bot is no longer offered computer tools that the Cloud browser use, Cloud
  computer use or Cloud network access switches (Admin → Permissions) would refuse, so it
  stops reaching for one and spending the turn saying it was refused.
- Opening the Computer panel shows the screen at once. It could stay on "Waiting for the Bot's
  screen" while the Bot browsed.
- The full-size screen has a close button, including while you have control; closing leaves control
  where it is. While you hold it, the small view says so on an amber band, and that the Bot waits
  until you hand it back.

### The Computer panel's Activity lists every command and file step

Activity was written by the page's own tool handlers and kept only until the tab closed. It is now
read from the conversation, so it lists every command the Bot runs and every file it reads, saves or
lists, with what it printed, once each: run at once, after you allowed it, or not at all. A
conversation opened again shows the same list. A step you declined, on an approval request or the
Bot's own approval card, reads "Declined" with "You declined it."; one you did yourself shows as
done by you; any other step not done says why in your words rather than the sentence the Bot is
told, and its line in the conversation says the same. A step shows a time only if the page saw it
run. Resetting a computer from Admin clears the Activity of every Bot that ran on it, and on that
browser a reload or another tab no longer brings it back.

### Following a link is judged as opening its address

A Bot's click on a link to another page now opens that address, judged exactly as
`computer_navigate` is: a read, with the same allowlist, policy, approval and audit. As a click it
was a change, so the built-in payments requirement handed a Bot back to the person for following a
link to `/purchase-orders/...` while typing the address went through. Buttons, same-page `#` links,
`javascript:` and `mailto:` links, links in an iframe and links with no address are still clicked. A
rule on the link (`element.name`) still applies, and one on where pages open (`page.url`) now does
too. Snapshots carry each top-page link's absolute address as `url`. Stop cancels a followed link,
even while it waits for approval, and a link from a page that has since moved on is refused as
stale.

### Memory lives in CopilotKit Intelligence

A deployment entitled to Intelligence memory now keeps its people's memories there: Intelligence
holds the content and ranks recall, and memories another app on the same project formed for a
person appear in their Memory page and reach their Bots. OpenBot still records each memory's
provenance, review state and which Bot or source it came from, and applies those rules to
everything Intelligence returns, so a Bot-formed memory still reaches only the Bot that formed it.
Without Intelligence memory nothing changes: OpenBot's own tables remain the store.

### Each app you connect becomes a memory source for your Bots

Connected-app memory sources used to wait for somebody to set them up, one Bot and one app at a
time. Now, when a Bot takes a turn for a person, each app the person connected with their own
account that the Bot can read becomes a memory source for that Bot, except on a Team Bot somebody
else published, where their accounts need their consent. Sources read as the person, their facts
reach that Bot only, and imported facts wait for the person's review, as with a source made by
hand. Shared apps and apps that need no account are not added. Turning a source off keeps it off,
and removing one is remembered, through a Bot reset too. `OPENBOT_MEMORY_SOURCE_DEFAULTS=false`
(Helm: `config.memory.sourceDefaults: false`) stops new ones for the whole deployment; nothing
already saved changes.

### Automatic Learning assigns its `openbot` container, and creates it where it can

Automatic Learning was on by default but collected nothing until somebody assigned a container.
Now, with nothing saved under Admin → Automatic Learning and no
`CPK_INTELLIGENCE_LEARNING_CONTAINER_ID`, the server assigns its Intelligence project's `openbot`
container as soon as it exists (it checks at start and every ten minutes until then), records that
in the audit log, and Admin says so. A saved setting, including off, is never changed.
`OPENBOT_LEARNING_AUTO_ASSIGN=false` (Helm: `config.learning.autoAssign: false`) turns this off.

The server first creates it with the runtime key, which Intelligence after 0.15.1 allows. On
0.15.1 and earlier, OpenBot creates it with a credential that can:
- `bun scripts/setup-learning.ts`, which `scripts/start.sh` now runs on every start without a
  prompt, uses a CopilotKit CLI login, even with no project selected, once the login's organization
  and project match the runtime key's. On Windows it starts the CLI through `cmd.exe`.
- The server creates it at start, and from a "Create the openbot container" button under Admin →
  Automatic Learning, with a CLI login on its machine or `INTELLIGENCE_SERVICE_TOKEN` with
  `INTELLIGENCE_PROJECT_ID` (a service token counts only on a CopilotKit local evaluation install).
  It refuses to start with only one of those two.
- The Helm chart runs a setup Job on each install and upgrade when `config.learning.setup` names a
  CLI-login Secret or a service-token Secret.

Without one, Admin and the server log say what to run.

### OpenBot can send product usage events

OpenBot can now send usage events to CopilotKit through the telemetry channel the CopilotKit
runtime already uses: when a run a person, routine, subagent or Bot-to-Bot hop started begins and
ends, and how (a stop reads `cancelled`, a headless turn's deadline `timeout`); use of connections,
approvals, Bot and routine setup, the computer and Learning sharing, read from the audit log; and
when an answer is seen on screen or copied, which the browser reports to
`POST /api/telemetry/product-events`. Runs the runtime makes for itself (naming a conversation,
suggestions) are not counted. A person appears only as a pseudonym keyed with
`KEY_ENCRYPTION_KEY`; no names, prompts, tool arguments, results or URLs are sent. Nothing is
stored and there is no migration.

A server sends these only with `OPENBOT_PRODUCT_TELEMETRY=1`. OpenBot Desktop sends them by default;
this release showed no notice of it, and later releases say so on the first setup screen.
`OPENBOT_PRODUCT_TELEMETRY=0`, `DO_NOT_TRACK=1` or
`COPILOTKIT_TELEMETRY_DISABLED=1` turns them off. The CopilotKit runtime's own events now carry
`app_id=openbot`, and this deployment's ID only while product telemetry is on.

### Naming a conversation and offering suggestions run the Bot with none of its tools

The CopilotKit runtime names a new conversation by running its Bot again on a title prompt, and
answers its suggestions route by running the Bot on what the caller sent. Both runs held every tool
the Bot had, out of the person's sight; with subagents, a naming run was seen starting one that
acted with all the Bot's permissions and kept going after Stop. Both now run with none of the Bot's
tools, and a remote Bot's naming run is sent no signed run, so a callback from it is refused. A
person's own runs, the subagents they start, headless turns and hops keep every tool.

### Capabilities and Connections sit beside Bots in the sidebar

The sidebar's Skills entry becomes two. **Capabilities** (`/capabilities`) holds Skills and Memory
as tabs, and Memory leaves Settings. **Connections** (`/connections`) is one searchable list of the
apps your Bots use as you: apps you connect, apps on the team account (marked "Team account") and
your GitHub and Slack links, those in use first, each with its own page. GitHub's page holds your
link and the repositories whose events can start a responsibility. The reset for what you let
shared Bots use moves to Settings → Approvals, as **Shared Bots**. `/skills`,
`/settings/connected-accounts` (and any app beneath it) and `/settings/memory` redirect to the new
places, keeping their query, so a consent begun before upgrading still lands.

Settings, Admin, Connections, Capabilities and each Bot's pages now share one column width, 768px
(it was 630px). The audit log stays wider.

### A Bot can send, draft and reply in Gmail

OpenBot left out every Composio action that takes a file, including those where the file is
optional, so Gmail's send, draft, reply and update-draft never appeared. They are now offered
without the optional file; a call that passes one anyway is refused with a message saying to try
again without it. An action that needs a file, such as a Google Drive upload, is still left out.
For an app that is already on, press Refresh tools on its page in Admin, then grant the new actions
to a Bot.

### Generated interfaces use CopilotKit's standard catalog on A2UI 1.0

With generative UI on, a Bot builds an interface from CopilotKit's standard catalog on A2UI 1.0
instead of the 18 A2UI 0.9 basic components: 65 components for layout, text, inputs, tables,
charts, media and composites such as entity cards and image grids, including the A2UI basic
components. They take OpenBot's colours, radii and font, in light and dark. Four are left out: Map
needs a map library OpenBot does not ship, and Favicon, LinkCard and Citation would send every
linked domain to Google's favicon service. None is listed in the components gallery or can be
turned off per Bot. Granted gallery components are unchanged, and `OPENBOT_GENERATIVE_UI=false`
still switches it all off, on the server too. Code and markdown blocks in a generated interface
are drawn like a reply's: highlighted in light and dark, with the same copy and download buttons,
tables and document links.

### OpenBot runs on CopilotKit 1.83

OpenBot now runs on CopilotKit 1.83.0 (`@copilotkit/runtime` and `@copilotkit/react-core`, from
1.77.0) and AG-UI 1.0.2 (`@ag-ui/core` and `@ag-ui/client`, from 1.0.1).

Behind an `OPENAI_BASE_URL` that is not OpenAI or Azure, the built-in Bots now call the endpoint's
Chat Completions API (`/chat/completions`), which every OpenAI-compatible endpoint serves, instead
of the Responses API. A model that takes tools only through the Responses API (`gpt-5.6` and later,
the default `gpt-5.6-terra` among them, and the `-pro` and `-codex` models, also under a gateway's
`openai/` name) still gets the Responses API: OpenBot sets `COPILOTKIT_OPENAI_API=responses` for
it at start and logs `openai-api`. A value you set always wins: `responses` or `chat` picks one API
for every model, and any other value is an error when a built-in Bot runs. On Chat Completions,
Responses-only features such as reasoning summaries are dropped without an error. Deployments on
OpenAI or Azure are unchanged.

### Company systems behind Microsoft Entra, reached as the signed-in person

An admin can add an MCP server by URL with an Entra scope (`entraScope`), and each call then goes
out with a token Entra issues for the person asking, through the on-behalf-of exchange: from the
Entra token their app sent, or otherwise from their stored Microsoft sign-in, which routines and
check-ins use. Apps listed by client id in `MICROSOFT_OAUTH_ALLOWED_CLIENTS` can call OpenBot's API
with a person's Entra token for `MICROSOFT_OAUTH_API_SCOPE`; a token issued to any other app is
refused. Unset, no app can. A value that is not a client id stops the server at start. See
[Company systems behind Microsoft Entra](docs/configuration.md#company-systems-behind-microsoft-entra).

### Each single-user OpenBot has its own Composio and Arcade identity

Every single-user OpenBot is `dev-local-user`, and that was also the user id it filed connections
under at the broker. So two single-user OpenBots on one `COMPOSIO_API_KEY` were one Composio user:
each listed and used the other's accounts, a disconnect in one ended the account in both, and a call
that named no account could run in whichever was connected last. Each now has its own id at its
broker, `dev-local-user:` and a random part, given at its first start with that broker and kept in
its database, so restarts and replicas agree. Threads and memory stay with `dev-local-user`. See
[configuration.md](docs/configuration.md#authentication).

### Shopify and other Composio apps on a server-to-server grant can be connected

Composio publishes some apps, Shopify among them, with only `OAUTH2` and `S2S_OAUTH2`, so they were
hidden from the picker and refused at enable. Set `COMPOSIO_<SLUG>_CLIENT_ID` and
`COMPOSIO_<SLUG>_CLIENT_SECRET` (for Shopify, `COMPOSIO_SHOPIFY_CLIENT_ID` and
`COMPOSIO_SHOPIFY_CLIENT_SECRET`) to the OAuth client you registered with the vendor, and the app
can be enabled and connected. Because the credential is the deployment's, such an app connects
only as a Shared app: an admin connects it and grants it to Bots, and a personal Connect is
refused. See [rotating the client](docs/configuration.md#rotating-a-composio-apps-own-client).
Without them, nothing changes.

A Shopify store connected with a key is now checked with `SHOPIFY_GET_SHOP_DETAILS`. The check used
`SHOPIFY_COUNT_BLOGS`, which needs a scope a store app with only order and product scopes lacks, so
a working key was reported as rejected.

### A Bot sees the images its tools return

An image a tool returned, such as a Gmail attachment fetched through Composio, reached the model as
a storage link it could not open. The server now downloads it and puts the picture in front of the
model beside the tool's answer: https only, only from Composio's file storage hosts, never from an
address that is not public, at most 8 MB each and the newest four in a run. A picture that cannot
be downloaded, such as one whose link has expired, is replaced by a sentence saying it is missing.
Each picture is sent again on every later step, so expect more input tokens.

### A built-in Bot can hold hundreds of tools

A built-in Bot whose run would send more than 50 tools no longer sends all of them on every step.
Its own tools stay in front of the model, and an app's tools wait behind one search tool: the model
searches in a few words and calls what it found from its next step. Every call still goes through
the grant, the approval rules and the audit trail. A question that needs an app's tool makes one
more model call than before. A run at or under 50 tools is sent exactly what it was.

A run that would still send more than 128 tools at once, counting room for a search's answer, is
refused before the model is called wherever search is on or the model is reached through Chat
Completions, which refuses more itself. The person is told why, and the audit log records it under
Blocked as "Too many tools for its model".

### Public-web research works with Exa and Firecrawl, not only Parallel

Four catalogue entries give a Bot web search and page reading without its browser: **Exa Search**
(free, rate-limited), **Exa Search (API key)**, **Firecrawl** (free) and **Firecrawl (API key)**,
beside the two Parallel entries. In the team edition none is granted to a Bot until an admin does
it. See [docs/web-research.md](docs/web-research.md).

- **Research guidance follows whichever provider a Bot holds**, and a Bot holding more than one
  uses the one the person asks for.
- **A Bot holding a research provider searches without being asked** when an answer depends on
  facts that change, such as current figures or recent events, and stops after a search or two.
- **The conversation does not name the provider.** Research calls show as "Search the web" and "Read
  web pages".
- **Skills declare roles.** The shipped `research-public-web` skill now names `@research/search` and
  `@research/fetch`, which match every granted provider's search and fetch tools. A role grants
  nothing.
- **Exa and Firecrawl list their reads**, so every other tool they offer is treated as a write.
  Exa's deployment key is sent in its own `x-api-key` header.

### A run of tool calls folds into one line

A Bot's consecutive tool calls, research and browser steps now fold into one line that says what was
done, such as "Searched the web and read 2 pages" or "Used 5 tools", with an icon for each kind of
step. It names the step in progress while the Bot works and counts steps that were blocked or
failed. Opened, it lists each step, and each step opens to what it was given and what came back.
A lone call keeps its own line, and approvals, connection requests and anything drawn as an
interface stay outside the fold.

### A source checkout sets up Composio from your CopilotKit login

With no Composio key, `scripts/start.sh` uses your CopilotKit CLI login to create or reuse one
Composio project for the installation and writes `COMPOSIO_API_KEY` to `.env`; `bun run
setup:composio` runs that step alone. If it fails, OpenBot starts with apps unavailable. A key you
set always wins, and a deployment on Arcade is left alone. OpenBot Desktop, a server, a container
or a Helm release still needs the key set.

### The server image runs the routines worker too, and Compose can run OpenBot from it

The published `openbot-server` image now also carries the routines worker (`bun
../worker/src/index.ts`), so the API, the app and the worker can run from one image.
`docker-compose.yml` has `server` and `worker` services built that way behind the `openbot` profile
(`docker compose --profile openbot up -d`), publishing the app on `APP_PORT` and `SERVER_PORT` on
loopback only; `scripts/start.sh` and a plain `docker compose up` do not start them.
`INTELLIGENCE_BROWSER_GATEWAY_WS_URL` gives the browser a different gateway address from the
server's where it needs one. The image also carries the computer's egress rules, which the server
imports; without them it exited at start when run as the API, in 0.2.0 too.

### Bots answer with components when an answer has structure, and answers are wider

Built-in Bots, and remote Bots through the standing role OpenBot sends them, are now told to use a
component when an answer has structure: a chart for figures, a checklist or table for steps, a
record card for one thing's details, a card to choose from for a decision. Short replies stay plain
text. Code in replies, tool results and group chat is highlighted in light and dark. A coding Bot's
Claude Code steps get cards of their own (a command with its output, an edit as a diff, its to-do
list), and a step that failed or was refused no longer shows as done. The answer column is 768px
wide, up from 672px; skins keep their own widths.

### A new Bot starts from its name, and OpenBot knows yours

New Bot opens a sheet on the Bot itself: a name, optional instructions and who can see it. Create
Bot makes one that runs here; Connect a custom agent goes on to the frameworks, and choosing one
goes to its address, which Continue checks before anything is created. The To: list of a new
conversation has New Bot at its top, which makes a Bot and adds it without losing the message.
Settings has a Profile form for your name (`PATCH /api/me/profile`), the home screen greets you by
it, and Bots that run here are told it on each run. The frameworks list Claude Agent SDK, Google
ADK, Google Antigravity and LangGraph first.

### The Desktop app opens the Docker Desktop you already use instead of installing Podman

On a Mac or Windows PC with Docker Desktop installed but quit, setup installed Podman beside it. It
now opens Docker Desktop and uses it when it has run on that computer before; one never opened is
left alone and the computer gets Podman as before. Each installation keeps the engine it was set up
on, because its images and database are there, and Start brings that engine up, so an installation
reopened after a restart no longer stops with "podman is installed but not answering". Linux is
unchanged.

### Bots on other frameworks answer from the whole conversation, in their role

OpenBot sends a Bot the whole conversation on every run, behind its role and a summary of the tools
it holds. Several harnesses dropped part of that. Each now gives the model the conversation as
OpenBot sent it, with the current role and tools summary, so a restart or another replica no
longer changes what the Bot knows, and a changed grant reaches it on the next run. Only that role
and summary are its instructions: any other system message, such as a skill you pick, reaches it
labelled as part of the conversation.

- **Claude Agent SDK.** After its container restarted, or the conversation sat idle for 30
  minutes, it answered only the newest message, and it never received its role or tools summary.
  A long conversation now sends its newest messages, up to about 100,000 tokens, and tells the Bot
  that older ones are left out. Built-in Bots on a Claude subscription run through this harness and
  get the same limit.
- **Agno.** It was sent only the newest message, so it never remembered an earlier turn, and it
  never received its role or tools summary. A long conversation is cut the same way, at 100,000
  tokens or half the model's window. A tool result that reaches a restarted harness or another
  replica is answered from the conversation instead of failing the run.
- **Google ADK.** After about 20 idle minutes it saw only the newest message. It kept only the
  first system message OpenBot sends, so it never had its tools summary, nor its role when personal
  memory came first. A tool result that reaches another replica or a restarted harness now carries
  on from the call, so the tool runs once; that replica used to call it again (a message sent
  twice) or end the run with nothing said.
- **LangGraph.** It dropped the first system message, usually its role, so it often answered as a
  plain assistant, and a running harness kept an old tools summary. After you approve something it
  stopped to ask about, it now carries on from the conversation; it used to stop without answering,
  or answer with none of the conversation.
- **Mastra.** It now receives the context the app sends with a run, such as a component catalogue,
  after its role, and a skill's instructions and your personal memory, which it never saw.
- **Strands.** It never received its role, its tools summary or a skill's instructions, so it
  answered as a plain assistant. Its role and summary are now its instructions on every run, so a
  new role or grant applies on the next message without a restart.

The Agno, ADK and LangGraph harnesses also no longer keep a copy of every finished conversation in
memory for the life of the process.

### Google Antigravity can be a Bot

OpenBot Desktop's setup and the New Bot sheet offer Google Antigravity, from the new
`openbot-agent-antigravity` image. It works only with Google's models: it reads `GOOGLE_API_KEY` (or
`GEMINI_API_KEY`) and `GOOGLE_GENERATIVE_AI_BASE_URL`, stays on Google whatever `BOT_PROVIDER` says,
and takes `BOT_MODEL` for the Gemini model (default `gemini-3.6-flash`). Checking the address of the
deployment's own Bot, or of the framework picked in Desktop setup, now sends the deployment's token
as a run does and stops at the first event, so a working Bot is no longer reported as refused or
broken. It answers from the whole conversation OpenBot sends, in its role and with the summary of
its tools, after a restart too; a change to either starts its session again, and a long conversation
is sent from its newest messages with a note that earlier ones are left out.

### A Bot's turn rides through a network blip without losing its conversation

Headless turns (routines, responsibilities, background research, wake-ups, group turns) and
Bot-to-Bot handoffs renew a lock on the conversation. Any failed renewal used to stop a headless
turn, which is retried from the start, so a blip could make a Bot send an email twice; a handoff
ignored failures and kept writing, even after the person started typing. Now both stop only when
Intelligence says the lock is another run's (409), or when no renewal has landed for nearly the
lock's 120 seconds. A handoff to a paused or disallowed Bot is refused before it takes the lock.

### The Helm chart pins by digest, mounts a tenant package, and takes a Composio key

- `image.digest` (`sha256:` and 64 hex characters, from a release's `container-images.json`) runs
  every workload as `repository:tag@digest`.
- `config.extraVolumes` and `config.extraVolumeMounts` mount volumes on the server and the routines
  and computer-culler CronJobs, so a tenant package from a ConfigMap needs no custom image.
- `secrets.composioApiKey`, or `composio-api-key` in `externalSecrets.data` or
  `secrets.existingSecret`, reaches the server alone as `COMPOSIO_API_KEY`.

Unset, the chart renders as before.

### Each Bot on a shared computer has its own files

A computer many Bots share kept one folder of files, so a note one Bot saved was a file every other
Bot could read. Each person's use of each Bot now gets its own folder, where its commands start. It
is on for Helm's `shared` computer and the Compose `agent-computer`;
`COMPUTER_SEPARATE_WORKSPACES=on` turns it on for the all-in-one image. A command can still read
other folders: keep people apart with `computers.mode: sandbox`.

### Every chart says where its figures came from

A chart a Bot draws ends with what its figures were read from and when they are from ("Sources:
World Bank · As of 2025"), or "From the Bot's own knowledge. Not checked against a source." Bots are
told to look up figures that change over time before charting them. Slack and Teams replies carry
the line.

### OpenBot has a new look, and plainer words

Pages sit in a panel inset from a darker frame shared with the sidebar, in a lilac palette with a
plum dark mode, and share one spacing, row and empty-state design. Each Bot is an orb in its own
colors, and a conversation opens with its Bot's orb, name and role. The app says **Bot** everywhere
("agent" only for an outside program you connect), **admin**, and **conversation** rather than
channel, with shorter text that says what to do next. Text written for the model is unchanged.

### Boundaries are named rules, the audit log is a table, and a Bot's page is shorter

- Admin → Boundaries lists named rules ("Bots may never…"). A new one starts from a template or a
  blank rule, and each opens to a page with what it has stopped lately. Adding a credential is a
  page too, not a dialog.
- Admin → Audit is one filterable table, newest first, with the full date and time, blocked rows
  red and actions that did not happen amber. Search and the Outcome, Bot and Started by filters
  narrow the events loaded.
- A Bot's page shows at most three things running or scheduled; the full lists move to its Activity
  page. A conversation's gear panel gains Pin and Delete, and Home's @ menu opens at the caret.

### Each person can pick a skin: OpenDuet, OpenDots or OpenMuse

Settings → Preferences → Skin changes how OpenBot looks for you, not what it does: OpenDuet (one
phone-width column), OpenDots (a rail, a sidebar of Bots, the Bot's computer beside the chat) or
OpenMuse (one Bot at the centre). Each draws an open-source template's layout over OpenBot's own
features and keeps the name from `brand.yaml`. The choice is saved on your account. Template
features with no OpenBot server, such as OpenDots' Spaces, are left out.

### A sign-in's verification code is asked for after the password

The private sign-in form asked for a username, a password and "a verification code, if the site
asks for one" all at once, so a person had to guess whether a code was coming and type it before
the site had sent it. The form now asks for the username and password alone. If the site, once it
has the password, shows a one-time-code field, the request waits in a new `code_required` state and
the form asks for that code on its own. A wrong code asks again, a code nobody enters expires with
the request, and the person can still take over the browser or cancel. The Bot is told only how it
ended, never the code, and a saved login never stores one. The step is audited as
`computer.sign_in_code_requested`, and a failed code as `computer.sign_in_failed` with
`step: "code"`.

### The safety rules judge what an action does, not words that happen to be in it

The built-in safety rules (credentials, security settings, paying or moving money) hand an action
to the person whatever the other rules say. They now read it more accurately:

- What a Bot types is no longer read, only the field, the page and the button. A CRM note about a
  customer's purchase orders, or a source field reading "Business Wire", was stopped as moving
  money in the middle of a form. A card number field, a checkout page or a new password field still
  goes to you, whatever is typed.
- A news wire (business, news or press wire) no longer counts as wiring money. Wiring money still
  does.
- A field the Bot left empty no longer counts. A note on a Shopify order was handed to you because
  the action has a `billing_address` field nobody filled in.
- A refund now counts as moving money. `SHOPIFY_CREATE_REFUND` and other refund actions used to
  pass straight through.

### A page visit an approval rule covers asks you

With an approval rule that asks before a Bot opens, reads or scrolls a page, the Bot was told the
action "was not started from a conversation that can ask you", did nothing, and said it could not
get an approval in this chat. The visit now waits on the approval card in the conversation, as a
click or a command does: Allow opens the page and the Bot carries on, Deny tells the Bot it was
declined. Page visits no rule asks about still go straight to the computer.

### A Bot can choose from a dropdown

A Bot could not set a native `<select>` in its browser, such as a CRM's Industry or Stage. Typing
into one waited until it timed out and was reported as a field that had gone from the page, so the
Bot took a fresh snapshot and tried the same thing again. Typing into a dropdown now chooses the
option whose label (or failing that, value) matches the text, ignoring case, and the page sees the
same change a person's choice makes. Text that matches no option is refused with a message saying
so. A page snapshot lists each dropdown's options (up to 50) and the one it shows.

### A Bot carries on after a browser step fails

When a click, typed entry, key press, command or file write the Bot made on its computer failed or
was refused, the Bot's turn ended on the spot and it said nothing more. The failure now reaches the
Bot as a result, so it can take a fresh snapshot, try another way, or tell you what stopped it.

### Boundary rules catch two spellings that used to get past them

- Enter or Space with a modifier is an activation. `computer_key` names keys the way Playwright
  does, and the browser submits a form on `Shift+Enter` as on Enter, but only the bare `Enter`,
  `NumpadEnter` and `Space` counted as `intent == "activate"`. Now `Shift+Enter`, `Control+Enter`,
  `Shift+Space`, `\n` and `\r` do too. The shipped "Never submit a form" rule (the Boundaries preset
  and the `AGENT_COMPUTER_POLICY` example in `.env.example`) now refuses a keypress on
  `intent == "activate"` instead of `key == "Enter"`.
- `page.host` drops the root dot a host can end with, so `https://intranet.example.com./` no
  longer slips past `page.host == "intranet.example.com"`. The port stays.

### A Bot's question waits above the composer, with the answers it expects

When a Bot stops to ask you something, the conversation it asked in now shows the question and why
in a drawer above the composer, however far you scroll, and what you send there is your answer. A
Bot can put one decision or up to six in a question, each with the answers it expects (which time
zone to use, say); the drawer takes them one at a time, an option or your own words, and a reply
from the composer answers the whole. Dismiss puts a question down unanswered, with nothing sent to
the Bot (also `POST /api/approvals/questions/:id/dismiss`).

### Each browser on a computer is held to its own network policy, and Google loads behind it

The computer's network filter now asks every browser whose it is. Before, browsers' connections
arrived anonymous and were judged by every policy on that computer, strictest first, so a Bot
allowed to reach a service was refused because another browser on the same computer was not. A
shell command's connections are judged as before. Google's pages also load in a browser behind the
filter: they never finished loading (Chromium restarts the request when Google asks for client
hints, and the restart was lost), and every browser behind the filter now launches with that
restart switched off.

### OpenBot Desktop installs and starts more reliably

- A new Desktop install of v0.2.0 stopped at start with `Cannot find module
  '../../../agent-computer/src/egress'`, because Desktop did not lay out `agent-computer`. It does
  now, and lays out again, keeping settings and data, an installation an earlier Desktop left
  without it.
- Opened from Finder or the Dock, the app could stop at Start with `bun: command not found` in its
  log. Every process Desktop starts now has the directory of the Bun it runs first on its `PATH`.
- The window keeps answering while Desktop downloads software: bringing it forward, or the setup
  page loading again, no longer shows a spinning cursor until the download ends.
- A new installation made after the old one's folder was deleted no longer silently reuses what that
  one left in the container engine: each Bot's workspace files and browser profile, with its website
  sign-ins (only the database was checked). Start lists those volumes and stopped containers and
  offers **Start fresh**, which deletes exactly those and then starts; to keep them, restore the old
  folder. A container from it that is still running blocks the deletion. An installation with its
  saved key keeps its data as before.

### The approval card for an app's call appears in the conversation

When OpenBot stops a Bot to ask about an app's call (sending an invitation, deleting a file), the
approval card now appears in the conversation where the call is, as soon as the run stops. It used
to appear only on the Bots page, while the conversation showed the call still running.

### A skill in a new conversation's first message reaches the Bot

A `/` skill picked in the first message of a new conversation showed its chip, but its instructions
were left out, for every kind of Bot. The first message now carries them, as later ones did.

### Conversations go by your first message until named, and are named on Anthropic too

Until a conversation is named, the sidebar and every skin show your first message as plain text,
not the Bot's reply with its Markdown, and search matches it. Names are stored as plain text. With
Bots on Anthropic, naming sent the Anthropic key to OpenAI and no conversation was ever named; it
now asks Anthropic.

### A routine asked for in a conversation posts in that conversation

It used to post into the one conversation you share with the Bot, or have the Bot ask which. The
Routines page names conversations by their title.

### Admin → Automatic learning reviews and publishes proposed skills

The page lists Learning's proposed skills, each with its SKILL.md, files and what it was learned
from, to approve and publish or reject, both audited. **Learn now** starts a run. It works on an
Intelligence with no dashboard, and says when Learning is off in Intelligence.

### An allowed site on a non-default port opens

With a network allowlist, a Bot opening an allowed site on a port other than the scheme's default,
such as `http://erp.internal:8080`, was refused whatever the rule said: the server compared the host
with its port attached against the allowlist's domains. It now compares host and port apart, as the
computer's own filter does.

### The computer image is smaller

`openbot-agent-computer` no longer carries Playwright's headless shell, a second Chromium it never
starts, or the package cache left from installing the browser: about 100 MB less to download and
about 300 MB less unpacked. The `openbot` image drops the same. The browser is unchanged.

### A computer run on a laptop can stay off the local network

A computer run straight on a machine rather than in a container listened on every interface, leaving
its token-protected API reachable from the local network. `COMPUTER_BIND=127.0.0.1` now keeps it to
the machine. Unset, nothing changes; a computer driving a native Chrome (OpenBot Desktop's) always
listens on loopback.

### Each Bot keeps a fact it formed, even when another Bot formed it first

A memory a Bot forms from what it read was deduplicated per person, but each Bot recalls only the
memories it formed itself. So when a second Bot formed a fact the first already held, it was told
the fact was remembered and could then never recall it. Each Bot now keeps its own copy, and
resetting one Bot leaves the other's alone. Forgetting stays the person's: a fact forgotten from
any Bot is not formed again by another.

### A licence token from a store reaches the server

The Helm chart passed `COPILOTKIT_LICENSE_TOKEN` to the server only when `secrets.licenseToken` was
written as a literal. A token synced through `externalSecrets` reached the Secret and never the
pod, so the deployment ran unlicensed with nothing saying why. It is now passed whenever
`externalSecrets.data` names `license-token`, and as an optional reference with
`secrets.existingSecret`, where the chart cannot see the Secret's keys.

### The server says at start-up when Intelligence or the model key will refuse it

Both checks ask once, log what they find and never delay start-up:
- A self-hosted Intelligence without its own licence refuses memory and other licensed features
  while conversations carry on. The server logs `intelligence-entitlement-not-ready` with the code
  and where the licence goes, or `intelligence-entitlement-unreadable` when Intelligence cannot be
  asked.
- A key without access to the tenant package's `default_model` passed every start-up check and
  failed at the first message. The server asks OpenAI or Anthropic and logs `model-unavailable` with
  the model and the fix, or `model-credential-rejected` for a refused key. It does not ask another
  endpoint set by `OPENAI_BASE_URL` or `ANTHROPIC_BASE_URL`, and says nothing while no key is
  configured.

### A responsibility hears about large pull requests

GitHub events for a responsibility were refused above 32 KB, and most `pull_request` deliveries are
larger, since the pull request repeats its repository under `head` and `base`. They were answered
503, which GitHub does not deliver again on its own, so the responsibility never ran.
`/api/events/github/:bindingId` now takes up to 256 KB, like the event triggers, and stores an event
over 32 KB as its short top-level fields (`action`, `number`) and an excerpt from the start of the
rest. A body over 256 KB is answered 413.

### Routines describe a repeated minute once, and concurrent edits keep the limit

- A schedule like `0,30,0 9 * * *` fires at 09:00 and 09:30, but the routines page and the model
  were told "Every day at 09:00, 09:00 and 09:30". A repeated minute is now said once.
- An edit now reads the routine under the same per-person lock that counts and writes it, so an
  enable queued behind another cannot take a person past 20 switched-on routines, and concurrent
  schedule and time zone edits work out the next run from the schedule actually saved.

### A title that arrives after its conversation was deleted is dropped

It no longer renames the deleted conversation or announces a new title.

### A paused hand-off closes its run before it gives up

When a person pauses a Bot while another Bot's hand-off to it is running, OpenBot now waits for that
run to close on Intelligence before giving up on the hand-off. It used to let go at once, and the
run stayed open there with no end.

### Connect works for an app Composio already holds your account for

Connect could be refused because Composio already held an account for the app that OpenBot had no
record of, with advice to disconnect an app the page showed as not connected. Connect now records
the account Composio holds and shows the app as connected. A Shared app's team account is still
recorded only by an admin.

### A Bot holding apps keeps its browser, and each step is drawn once and named for the app

- **The browser works beside apps.** A Bot that held any app or research tool could not open a
  page, click or type in a conversation: every browser step came back unavailable. It now works as
  it does for a Bot that holds none.
- **Each tool call is drawn once.** The LangGraph Bot named its tool calls' message differently from
  the conversation store, so every call was kept twice, drawn twice (also after a reload) and sent
  back to the model on the next turn. Each is now kept once, and drawn once even in a conversation
  that already holds a copy.
- **Steps name the app, not the broker.** "Used Composio Airtable" and "Airtable list bases" now
  read "Used Airtable" and "List bases", and app cards say "Gmail", not "Composio Gmail".

### Approving a Bot for a Shared app either completes or can be tried again

Deciding a Shared app request now commits the decision and the access it grants together. If they
cannot be saved, the request stays pending, where it used to read as approved with no access
granted. Approving a Bot whose published audience and assigned groups name the same group no longer
fails. Concurrent approvals of the same Bot and app wait for each other instead of deadlocking.

### A server that cannot read an app's OAuth client no longer replaces it

When a server could not decrypt an app's stored OAuth client, Connect registered a new client,
replacing the one every replica that could still read it was using. It now fails that Connect with
a retryable error and records `mcp.oauth_client_read_failed` on the audit trail, with nothing of
the credential. A missing, revoked or malformed client is still registered afresh.

### A message naming different Bots' apps stays on the default Bot when routing is unsure

When the router could not decide, a message naming apps held by different Bots went to whichever
Bot came first in the roster. It now stays on the default Bot. One Bot holding every named app, or
a confident routing decision, still wins.

### A Bot's Slack link code works only in a direct message, and the audit trail names who used it

The `link <code>` message from a Bot's Reaching you now links on Slack only when sent to the app in
a direct message. Sent in a channel, it is cancelled and the sender is told to make a new one, as a
code from Connections already was. Teams codes still link wherever they are sent. The
`delivery.linked` audit row now names the Slack or Teams account that sent the code, not only the
workspace; SMS and push rows still carry no phone number or device token.

### A freshly built Microsoft Agent Framework Bot starts

`agent-framework-ag-ui` 1.7.0, released after v0.2.0, refuses to build an AG-UI endpoint that does
not declare how it authorizes, so a Microsoft Agent Framework Bot built with it failed at startup.
It is now pinned below 1.7.

### The audit trail can be exported as CSV

Admin → Audit has Export CSV, which downloads the events the open view matches, up to the newest
5,000 (`GET /api/admin/audit-events?format=csv`; a cut export says so and sets
`X-Audit-Export-Truncated`). A cell starting with `=`, `+`, `-` or `@` gets a leading `'`, so a
spreadsheet reads it as text. Each export is recorded as `audit.exported`. The enterprise
`models/usage?days=` and `actions?limit=` routes now answer 400 to a value that is not a whole
number instead of using their defaults.

### OpenBot reads the Intelligence key the CopilotKit CLI writes

`npx copilotkit project select` writes the key as `CPK_INTELLIGENCE_API_KEY`, which OpenBot did not
read. The server, `scripts/setup-learning.ts` and the Learning setup job now read it first and fall
back to `INTELLIGENCE_API_KEY`; `scripts/start.sh` accepts either, and OpenBot Desktop writes both.

### A local Intelligence install signs in through its own dashboard

Connecting an Intelligence install made with `copilotkit local` failed with `invalid_redirect_uri`.
`bun scripts/setup-learning.ts` now asks the newest CopilotKit CLI on the machine (installed or in
npm's npx cache) for its dashboard and signs in there. Any other Intelligence signs in at its API
address as before.

### A new conversation starts with no Bot chosen

To: starts empty with the list open, unless the address names a Bot (`?agent=`), and Tab goes from
To: straight to the message box. When a Bot's computer stops during a hand-over, the notice says so
in plain words: if you had control it asks you to check the page and hand it back, and otherwise it
says the Bot will ask again if it still needs you.

### A Bot's steps act for that Bot after you leave its conversation

A Bot keeps working after you leave its conversation, but its later steps were decided by whatever
was on screen: a component it drew could show "Not shown", and in another Bot's conversation its
command or page could go to that Bot's computer. Each step now acts for the Bot whose run it is,
with that Bot's own components and tools, wherever you are in the app.

### The private sign-in button shows while a Bot waits for you

When a Bot asked you to sign in to a site in an open conversation, its card said "Waiting for you to
sign in" with no Open private sign-in button. The card now shows the button while the Bot waits.

### A Bot's proposed Bot or skill says when the name is taken

A card proposing a Bot or skill whose name already exists now says so ("Create Researcher, again",
or "Replace" with whose skill it is); it used to check a list that had not loaded. A Bot's own
`list_skills`, `read_skill` and `list_skill_tools` no longer answer "No skills exist here yet" while
skills exist.

### The all-in-one image waits for its database before migrating

With its embedded database, the `openbot` image could start migrating while PostgreSQL was still
starting, fail with `the database system is starting up`, and stay up with no server answering. It
now waits up to 60 seconds for the database, and says what it waited for if it never answers.

### A Desktop download fails only when it stops arriving

OpenBot Desktop gave up on any download that took over 30 seconds in total, which on a connection
under about 1 MB/s failed the Bun download every time ("error decoding response body"). It now gives
up only after 30 seconds with nothing arriving.

### Each source checkout starts its own routine worker

`scripts/start.sh` skipped starting the routine worker whenever any OpenBot worker ran on the
machine, so a second checkout never ran its routines. On macOS and Linux it now counts only a worker
from its own checkout, and stops and says so when it cannot tell.

### A conversation opens at the bottom and stays still while a Bot writes

A conversation opens at its newest messages, and older ones load as you scroll up without moving
the view. Charts, tables and cards grow in place as they stream instead of flashing "not available"
first. A reply is revealed at a steady pace, followed until you scroll up or select text. A rail
beside it has a mark per turn to preview and jump to.

### A Bot is told to search with its search tool, not its browser

A Bot holding a search tool is told to use it, and to keep its browser for signing in, clicking
through a site, forms or a page the person named. Without one it is told never to open a search
engine, to answer from what it knows saying it has not checked, and to show a card for a search app
the person can ask an admin for.

### A computer that is starting says so

The Computer panel said "Can't show the screen right now" while a Bot's computer was asleep or
starting. It now says starting, or off until the Bot next uses it, and shows a problem only when the
computer can't be reached or has gone two and a half minutes without a picture; looking no longer
wakes it. An action a cold start turns away reads "not done yet" and the Bot tries again. A hosted
computer's cold start answers within 45 seconds, under a load balancer's usual 60-second timeout.

### A conversation shows who it is waiting on

While a Bot asks another, the conversation ends with that Bot's avatar and "Asking Risk Analyst…",
and a routine firing into it reads "Market Scout is running a routine…"; the sidebar keeps it lit,
through a reload. A Bot at an address this deployment will not dial fails at once, not after five
minutes of retries.

### A Bot's browser step is no longer refused while it is being saved

Before a click or a typed entry runs, the server checks it against the copy saved in the
conversation. That copy is saved a moment behind, a piece at a time, and a check that read it half
saved refused the step with "That unanswered tool call is not saved in this conversation" or
"Supply a valid request", stopping a form partway. The check now waits up to five seconds for the
step to be saved whole, as it already did for a step not saved at all.

### More credentials in a command are redacted

A credential passed as the word after a flag was kept in clear: `docker login -p secret`,
`sshpass -p secret`, `redis-cli -a secret`, `-asecret` and `--pass secret`. So were a URL with a
password and no user (`redis://:secret@host`) and curl's `--proxy-user user:secret`. All are now
redacted, in the command kept for Action Recording and in the copy exported to a telemetry
collector. Each rule stops where its command does, so the port in `sshpass -p secret ssh -p 2222`,
or in a `docker run -p 8080:80` on the line after a `docker login`, is kept.

For `mysql` and `mysqldump`, the rule that scrubs secrets from a Bot's recorded and exported
commands also hid `-P`, the port, so `mysql -h db -P3306 -phunter2 app` was kept with the password
in plain text. It now hides the password and leaves the port.

### Outside content that looks marked as untrusted is marked anyway

A connector's answer or error was passed to the model without the untrusted-data notice when its
text already started and ended like one. That text could carry a notice in its own words, or close
the tag and continue outside it. Content is now left as it is only when it is exactly the envelope
OpenBot itself writes for that source; anything else is wrapped.

### A Bot that runs on the deployment's own agent works when that agent is on a private address

A Bot created in the app with no address of its own runs on the deployment's agent,
`MANAGED_AGENT_AG_UI_URL`. Where that address is private, as on a local deployment that keeps it on
loopback, every message to the Bot failed with "This deployment will not dial". The deployment's own
agent addresses (`MANAGED_AGENT_AG_UI_URL`, and `PICKED_HARNESS_URL` when `PICKED_HARNESS_IMAGE` is
set) are now allowed at exactly those URLs, when a Bot is saved, in Test connection and on every
run. Another path on the same host and port, and a redirect onto those addresses, are still refused.

### An email trigger reads the mail as the sender wrote it

A base64 or quoted-printable part was always read as UTF-8, so an `iso-8859-1` mail reached the Bot
with every accented letter turned into `�`. Each part is now decoded in the charset its Content-Type
names, and one the runtime does not know still reads as UTF-8. An HTML-only mail kept its character
references once the tags were stripped (`R&amp;D`, `we&#8217;re`). Numeric references, `&amp;`,
`&lt;`, `&gt;`, `&quot;`, `&apos;` and `&nbsp;` are now decoded once, so `&amp;lt;` reads as `&lt;`.

### Long text is cut between characters, not inside an emoji

Where OpenBot shortens text, a cut that landed inside an emoji left a broken character before the
"…". It now drops the half character instead, in a text message too long for one SMS, in what an
approval shows a Bot is about to type, write or send (and each field on the OpenTag card), in the
preview of a private share, and in a tool's link fields and a vendor's refusal the Bot reads.

### No sign-in refuses an address it cannot place

With `OPENBOT_SINGLE_USER=true`, an address with no scheme, such as `example.com:3010`, in
`OPENBOT_PUBLIC_URL`, `OPENBOT_APP_URL` or `TRUSTED_ORIGINS` counted as a private network address
and only warned, though its host could not be read. It now stops the server starting, as an address
the public internet reaches does.

## 0.2.0

**Before upgrading.** Two things change for an existing deployment:
- Migration `0052_shared_brokered_accounts` copies every Composio connection into a new
  `brokered_connections` table and leaves `composio_connections` in place, unwritten. Rolling back to
  0.1.2 works, but accounts connected after the upgrade are invisible to it.
- A handoff now records what started the run it came from. Older remote Bots' signed runs carry no
  such record for up to ten minutes after the upgrade, and calls they make to a Shared app in that
  window are refused.

### The desktop asks before every command that can edit a folder

When a Bot runs a command in a folder shared from the desktop app, the person sees a prompt that can
offer "Always allow in this folder". That choice now covers commands that only read the folder. A
command that can change or delete files in it shows the prompt every time, without the "Always
allow" option. Folders already set to "Always allow" work as before for read-only commands.

### One Bots list, and one page per Bot

Agents, Team Bots and Bots were three lists of the same Bots. `/bots` is now the only one — pinned,
yours, shared with you, and the ones you hid — with **New Bot** at the top. A Bot's page holds
everything about it: its routines, its skills and what it may reach, who it is shared with, and its
name, role and connection. Where updates reach you and your answers to shared Bots moved to
Settings. `/agents` and `/team-bots` still work and open the new places. A Team Bot an administrator
assigns to a group is pinned at the top of its members' Bots list instead of sitting in their
sidebar.

The sidebar no longer lists each Bot that needs you. A badge on Bots counts the questions, approvals
and stalled hand-offs waiting across all of them, and Bots lists those Bots first, under Needs you.
Browser notifications when a Bot starts needing you are unchanged.

The sidebar is now Bots and Skills. Each Bot's page holds what that Bot is waiting on you for, its
suggested next steps, its responsibilities, where it reaches you, its memory sources and background
research, and its approval rules. `/approvals`, `/memory`, `/reachability` and `/responsibilities`
still work and open the new places. Messages from Bots, Slack and Teams that named those pages now
point at the Bot's page.

A group conversation is started like any other: put two or more Bots in the To: field of a new
conversation, in the order they should answer. The separate group button and `/group/new` screen
are gone; `/group/new` opens the new-conversation screen.

Settings now also holds whether your Bots ask before acting, rules for every Bot, your memories, your
devices and recent deliveries, and GitHub event sources. Team approval settings and shared account
requests moved to Admin → Approvals.

### People can link their Slack and GitHub accounts

Settings → Connected accounts gains a Linked accounts section with one card per account a person can
link. Slack links through a one-time code sent to the OpenTag app in a direct message; a code posted
in a channel is cancelled. GitHub links through a GitHub App's user sign-in, set with
`GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET` (both or neither); the server refuses to start
with them and no public URL. Nothing reads the links yet: they are what GitHub alerts and reviews will
build on. Migration `0053_identity_links` only adds tables.

### An app's account can belong to the team

An administrator can make a Composio app Shared: one account, connected once, that every Bot granted
the app acts as. Who may use it through each Bot is approved per Bot — owner only, named people and
groups, or everyone, and separately whether email, Slack or webhook input may — and checked on every
call. Requests to widen it wait in the Approvals inbox. Writes through a Shared app ask the person
first.

### A new deployment starts with two coworkers, not twelve

The example package loaded every coworker in `examples/fintech/agents/`, so a fresh deployment opened
with General Assistant, Knowledge and ten more at once. The ten now live in `examples/fintech/catalog/`,
which is not loaded, and a new deployment starts with General Assistant and Knowledge. Risk Analyst
and the picked harness still register when their endpoints are configured. To keep any of the ten,
copy its file from `catalog/` into `agents/`.

A deployment that already registered them keeps them. A coworker dropped from the package is not
retired on the next boot: its row stays, still listed and still refused by delete as protected,
because only a remote coworker with a blank endpoint is retired automatically. To remove the ten
from such a deployment, set `deleted_at` on their `agent_profiles` rows after upgrading (see
[configuration.md](docs/configuration.md#agents)).

## 0.1.2

### CopilotKit 1.77 and AG-UI 1.0

OpenBot now runs on CopilotKit 1.77.0 (`@copilotkit/runtime`, `react-core` and `a2ui-renderer`,
from 1.73.1), which carries the Intelligence client, and on AG-UI 1.0 (`@ag-ui/core` and
`@ag-ui/client` 1.0.1, from 0.0.59). A managed Intelligence project needs nothing changed; it is the
client in the server that moved. Among what comes with it: thread naming falls back to the first
message, the realtime connection keeps its place across a repeated checkpoint, an interrupt resume
gets a run id of its own, and generated A2UI controls no longer submit the page's own forms.

Bots served from their own endpoint keep working as they are. AG-UI 1.0 still accepts the earlier
event shapes, so `agent-bot`, `agent-langgraph` and the Python Bots were not changed.

A tool result's `error` field is gone from the `TOOL_CALL_RESULT` event, because AG-UI 1.0 does not
define one. The refusal is still in the result's text and on the tool message, which is where a
Bot's next turn reads it.

## 0.1.1

- A password given to `curl` as `-uuser:password`, `--user=user:password` or `-u "user:pass word"` is
  now redacted in a Bot's recorded shell command. Only `-u user:password` with a space and no quotes
  was recognised, so the other spellings kept the password in the command that was stored or exported.
- A password, token or API key sent as a JSON field in a shell command is now redacted before the
  command is kept or exported. `curl -d '{"password":"x"}'` was recorded with the secret in clear,
  because only `NAME=value` and `--name value` forms were recognised and a quoted JSON key was
  neither. The key is still shown, so the command reads the same.

- A Bot's browser is now refused names under `.localhost`, such as `http://admin.localhost:5432`, the
  same as bare `localhost`. The whole `.localhost` zone is loopback and Chromium resolves it without
  DNS, but only the exact name `localhost` was on the refused list, so a deployment that had not opted
  into private hosts could still be pointed at its own services this way.

- `OPENBOT_SINGLE_USER` is now refused with a public name that starts with `127.`, such as
  `https://127.example.com` or `https://127.0.0.1.nip.io`. The check for a loopback address matched
  any host beginning `127.`, so a public address like that read as this machine and the no-sign-in
  administrator was allowed on it. Only a full 127.x.x.x address counts as loopback now.
- A cancellation the native host never collected is now dropped instead of being reported as
  pending forever. Every timed-out, stopped or revoked host operation queues a cancel for the desktop
  worker, and only that worker ever removed it: a worker that stopped polling left the entry in
  memory for the life of the process, so the Host access panel showed an operation that could never
  finish. A desktop that reconnects within the operation timeout is still told to stop.
- A Bot's shell now honours a Stop that landed before the command was spawned, not only one that
  arrives afterwards. A person who pressed Stop in the window between the request reaching the
  computer and the command starting got no answer until that command finished on its own.
- A file download refused because the computer's response carried no usable byte length now releases
  the connection before reporting the refusal. The unread body could be as large as the whole
  download budget, so a computer reached through a proxy that re-chunks left a transfer running and a
  connection checked out of the pool on every attempt.



- A conversation title cut at 60 characters no longer ends in half an emoji. `slice` counts UTF-16
  code units and an emoji is two of them, so a title cut between the halves rendered a replacement
  character in the sidebar and the picker, where the character itself should have been.

- A tool result that arrives before the call it answers is now paired with that call by the LangGraph
  Bot, as the sibling Bots already did. Read back from the durable thread store the result arrives
  first, which is a payload no provider accepts: a tool message with no preceding call, then a call
  with nothing following it. The model answers that with silence rather than an error, so the Bot
  stopped responding for the rest of the conversation.

- Pressing Stop now stops the computer even when the desktop worker never collects the instruction.
  A stop was queued with no timeout and the worker was the only thing that could ever remove it, so a
  worker that stopped polling left the entry in memory for the life of the process and the Host
  access panel showed an operation that could never finish, growing by one per press. Pressing Stop a
  second time also withdrew the first Stop before the desktop could collect it, and rejected a request
  that nobody was waiting for, which the server treats as fatal. A desktop that reconnects within the
  operation timeout is still told to stop.

### A computer refuses the cloud metadata address written through the NAT64 prefix

A Bot's computer is now refused the cloud metadata address when it is written through the NAT64
prefix (`64:ff9b::a9fe:a9fe` is 169.254.169.254), under every network policy including allow-all.
Only the plain and IPv4-mapped spellings were refused, so on a network with a NAT64 gateway the
metadata endpoint was one rewrite away. Browsing already refused this spelling; the computer's
filter now agrees.

### `?sslmode=require` on `DATABASE_URL` now connects to a managed database

A deployment pointed at RDS, Cloud SQL or Azure Database could not start. The server sent
`sslmode` to Postgres as a connection parameter instead of turning TLS on, so the connection went
out unencrypted and was refused with `no pg_hba.conf entry for host ... no encryption`, the very
error the Helm chart's README says `?sslmode=require` avoids. Migrations were unaffected, which is
why a deployment got as far as a migrated database and then crash-looped. `sslmode=require` now
encrypts the connection, and `sslmode=disable` turns TLS off. `sslmode=verify-full`, with an
optional `sslrootcert`, checks the certificate on Bun 1.4 and later and is refused on Bun 1.3,
which connects to any certificate. `verify-ca`, `prefer` and `allow` are refused with a message
naming the modes that work.

### A coworker the message speaks to is routed to without asking a model

Addressing a coworker by name went to the intent router like any other message, so the deployment
paid a model call to be told what the person had already said, and sometimes was told something
else. A message that speaks to a coworker by its full name now routes straight to them: it opens
with the name ("Risk Analyst, please check this"), names it with `@`, or asks it ("ask Risk Analyst
to review this"). It is recorded as `matched a coworker’s name in the message` with
`viaNameMatch: true` on the same `channel.routed` row. A name in passing ("don't send this to Risk
Analyst") and a word that only ends a name ("review this contract", "my meeting notes") still go
to the router. When the message addresses more than one coworker, or two share the addressed name,
it is refused with distinct labels, and the composer keeps the draft and asks the person to choose
instead of starting the default coworker. Explicit picker choices still use `viaMention: true`.

### A Bot's turn in a group is no longer offered coordination tools it cannot call

A Bot answering another Bot in a group conversation was offered `ask_person`, and `message_bot`
when hops allowed it, but every call was refused with "This run no longer has permission to
coordinate work in this conversation" and an `mcp.callback_refused` row nobody had caused. A run is
now offered these tools only when a call from it would be allowed, so that turn is offered neither.
A call that is refused anyway, from a schema offered earlier, is still refused and audited.

## 0.1.0

**Before upgrading.** Six things change for an existing deployment:
- Automatic Learning is on unless an administrator saved it off. It does nothing until a Learning
  container is assigned; see below.
- A Bot's computer refuses the network until the server pushes its policy. A computer run without
  an API server can set `EGRESS_POLICY_REQUIRED=0` for the old behaviour.
- The upgrade runs migrations `0042_user_preferences`, `0043_plugin_logos`, `0044_voice_sessions`,
  `0045_channel_activity_source`, `0046_automatic_learning`, `0047_agent_pinning`,
  `0048_coworker_parity`, `0049_coworker_parity_lanes`, `0050_review_fixes` and
  `0051_routine_enabled_at`.
- An existing Windows clone checks text files out with LF only after
  `git rm -r --cached . && git reset --hard` on a clean tree.
- The signed-in app shows a bar offering CopilotKit's help self-hosting OpenBot, unless the
  deployment is on a paid Intelligence plan. Set `OPENBOT_SELF_HOST_BANNER=false` to remove it for
  everybody.
- An egress rule with a malformed IP range, such as `10.0.0.5/`, used to be read as `/0` and allow
  every IPv4 address. It is now refused, and a saved network policy that contains one is refused as
  a whole: the Bots under it fall back to an allowlist with nothing on it, so they reach nothing
  until the rule is corrected under Admin → Enterprise.

### A group reply the owner allows still reaches the Bot it names

A reply held until its owner allowed it to be shown in a group was written into the transcript and then stopped. The same reply allowed immediately was handed to the Bot it named. Allowing it now hands it on the same way.

**Before upgrading.** Four things change for an existing deployment:

### The app offers help self-hosting OpenBot, until you close it

A slim bar at the top of the signed-in app links to CopilotKit's engineers for help self-hosting
OpenBot. Closing it is saved to your preferences, so it stays closed on every device. A deployment
on a paid Intelligence plan (`pro`, `team`, `team_self_hosted` or `enterprise`, or a licence bought
through AWS Marketplace) never shows it; any other plan, or an entitlement that cannot be read,
shows it. A fork running OpenBot for its own organization hides it for everybody with
`OPENBOT_SELF_HOST_BANNER=false`.

### A request to the approvals API that is not JSON answers 400

A body that could not be parsed as JSON, sent to any approvals route that reads one, such as
`PATCH /api/approvals/preferences` or `POST /api/approvals/rules`, answered 500 with the parser's own
message. It now answers 400 "Supply a valid request.", as the delivery routes do.

### Syncing a memory source a policy refuses says why

When a connected app's policy refused the read behind a memory source's sync, `POST
/api/memory/sources/:id/sync` answered 503 "Memory is unavailable. Try again.", although the
refusal's own sentence was already saved on the source. It now answers 400 with that sentence, as
the plugin routes do for the same refusal.

### `@Ops Lead` in a group addresses Ops Lead, not Ops as well

In a group conversation, a reply naming `@Ops Lead` also addressed a Bot called Ops, because the
shorter name matched at the same `@`, so both answered. An email address addressed a Bot by its
domain: `jo@sam.com` reached a Bot called Sam. Where two names start at the same `@`, only the
longer one is now addressed, and an `@` straight after a letter or digit is not a mention.

### A webhook with many long top-level fields no longer stops the server

A trigger's event is cut to 32 KiB before it is recorded, keeping each top-level text field up to
1000 characters and an excerpt of the rest. A flat payload whose fields alone came to more than
that, such as forty 1000-character fields, left the excerpt nothing to give up, and the loop
trimming it never ended. That loop runs on the server's only thread, so every request stopped being
answered. The kept fields now get at most half the space, and the rest is still in the excerpt.

### A malformed IP range in an egress rule is refused instead of widening the rule

An egress `cidr` rule written `10.0.0.5/` was stored as `10.0.0.5/0`, which is every IPv4
address, so a typo for one host opened an allow-list to all of them. `/0x8` and `10.0.0.0/8/9` were
accepted the same way. A zone id such as `fe80::1%eth0` was accepted too, and then threw from the
filter on the first connection that policy judged. Each is now refused when the rule is saved, with
the sentence a malformed range already got. A rule like this saved earlier matches nothing.

### Deleting a channel twice is recorded once

A second `DELETE` of the same channel, from a retry or a second tab, still answers 204 as before.
It no longer tells every member again, and no longer writes another `channel.deleted` row to the
audit trail for a deletion that did not happen.

### A Bot's saved reply in a group is no longer replaced by a later error

In a group conversation, a Bot's reply was saved, then handed on: to Activity, to any consent
cards, and to the Bots it named. A fault in that hand-on, such as the audit trail being
unreachable, wrote the error's text over the saved reply and marked it failed, and a retry did not
bring the reply back. The reply now stays as saved, the fault is logged as
`group-turn-after-reply-error`, and any consent cards or handoff the fault interrupted are still
posted.

### The egress filter reaches an IPv6 upstream proxy and asks it for IPv6 hosts correctly

An upstream proxy configured at an IPv6 address, such as `http://[fd00::1]:3128`, could not be
reached: the filter handed the address to the socket with its brackets, and the socket looked it up
as a name. A `CONNECT` to an IPv6 host was also sent to the upstream without the brackets an
authority needs, as `CONNECT ::1:443`. Both now work.

### The Helm chart configures Slack, Teams, text messages, push, SCIM, inbound email and OpenTelemetry

These settings had no chart values and could only be passed through `config.extraEnv`. They now have
their own: `config.opentag`, `config.sms`, `config.push`, `config.deliveryPublicUrl`, `config.scim`,
`config.inboundEmail` and `config.otel`, with the OpenTag secret, the Twilio auth token, the Expo
access token, the SCIM bearer tokens and the OpenTelemetry headers under `secrets` (or an existing
Secret or store, by key). The install refuses what the server would refuse at boot, such as an
OpenTag secret under 32 characters or a partial set of Twilio settings. With none of them set, the
chart renders exactly as before, so a deployment already passing these through `config.extraEnv`
keeps working unchanged until it moves them across.

### A coworker at its own endpoint can hand work to another Bot

A grant letting a remote Bot (a coworker at its own endpoint) hand work to another Bot was accepted and stored, but the grant read kept only built-in Bots, so the remote Bot was never
offered `message_bot` and a call it made anyway was refused as not granted. The read now counts a
grant whatever the Bot's type, so a remote Bot hands work on through the same signed callback, grant
check, caps and audit rows as a built-in one, to a built-in Bot or to another remote Bot. The
coworker's handoff panel now offers it the same switches.

### A channel cursor with a malformed time reads as the first page, not a 500

`GET /api/channels` only checked that a cursor's time was a string before casting it with
`::timestamptz`, so a hand-edited or corrupted cursor such as `{"recency": "not-a-date"}` answered
500. A time that is not the UTC timestamp the list writes now reads as the first page, the way every
other malformed cursor already did.

### A playground component's Published switch publishes its source too

The Published switch on an admin component page called the generic publication endpoint for every
kind. For a browser-authored component that endpoint promoted the description and marked it
published without copying the playground draft, so Bots were offered a component the renderer could
not draw. Playground components now publish and withdraw both rows in one transaction; a missing or
empty description or HTML is refused instead of leaving a half-published component, and repeating
an unchanged publish no longer advances the revision.

### A proxy password containing `%` no longer stops every shell command

A proxy password with a `%` that does not start an escape, such as `p%zz`, made decoding it throw.
- In the computer's shell, which strips proxy credentials before every command, every `/exec`
  failed as a result.
- Resolving a Bot's egress proxy failed the same way.

Such a password is now taken as written, and it is still kept out of the shell's environment.

### Revoking a credential twice says so, instead of answering a server error

Revoking a credential that was already revoked, or that does not exist, now answers 404 with the
reason. Rotating one that is gone answers 404, and rotating one that is revoked or does not match
the key answers 409. Before, each answered a plain-text 500, as if the deployment were broken; a
double click on Revoke was enough to cause it. The refused-rotation audit row is written as before.

### The channel list no longer skips channels made in the same millisecond

The channel list's page cursor kept the last channel's time to the millisecond, while PostgreSQL
keeps it to the microsecond. Channels later in that same millisecond, as a package sync or an
import makes them, sorted after the cursor and were on no page. The cursor now carries the time to
the microsecond, as the audit trail's cursor already did.

### A package skill's slug has the same shape as one made in the app

The skills screen, the skills API and the store all accept a slug of 2 to 40 lowercase letters,
digits and hyphens that starts and ends with a letter or digit. `skills.yaml` accepted any length
and a trailing hyphen, so a package could seed `a`, `a-` or a sixty-character slug that nobody
could then edit. A package with such a slug is now refused at load, with a sentence naming it.
Every slug in `examples/fintech` already has the shape.

### A tenant package that repeats itself is refused by name, instead of failing at boot

Validation now refuses each of these, with a sentence naming the file and the repeated id:
- A skill named twice by one agent, or an agent listed twice in one channel's `permitted_agents`.
  Before, the server stopped at boot with a raw SQL error.
- An agent id repeated within `agents.yaml`, a channel id within `channels.yaml`, or a skill slug
  within `skills.yaml`. Before, the last entry silently won, though two files declaring the same
  agent were already refused.
- A remote agent left blank in `agents.yaml` but declared with an endpoint under `agents/` was
  dropped from every channel that named it. It is now treated as declared.

### `start.sh` and `stop.sh` see their own processes on Windows

In Git Bash on Windows, which has no `lsof`, `pgrep` or `pkill`, every process and port lookup in
the two scripts came back empty.
- `bash scripts/stop.sh` reported the app, the routine worker and the API server as not running,
  and left all three up.
- `start.sh` could not see a port held by another process.
- `start.sh` started another routine worker on every rerun, then reported that the one it had just
  started "did not stay up".

Where those tools are missing on Windows, the scripts now ask PowerShell, which ships with Windows.
Everywhere the tools exist they are used exactly as before.

### The supervisor and the Python Bots compare their tokens in constant time

The supervisor compared its bearer token with a plain string comparison, and the eleven Python Bots
compared the shared agent token as text, which answered 500 rather than 401 on a header carrying a
non-ASCII character. Both now compare bytes in constant time, as the server and the computer already
did. A wrong or missing token is refused exactly as before.

### A clone on Windows builds an image that starts

On Windows, where Git converts line endings by default, a clone checked every text file out with
CRLF. `docker build` copied the s6 service files into the image that way, so a service's `type`
read `longrun\r` and its scripts stopped on `set: -: invalid option`, and `bun run format:check`
failed on every file. `.gitattributes` now checks text files out with LF on every system. An
existing clone with nothing uncommitted picks this up after `git rm -r --cached . && git reset --hard`.

### A routine switched back on gets a fresh count of failures

A routine that fails ten times in a row is switched off, and someone has to switch it back on.
- **Before:** the failure count ignored that, so the first failure after re-enabling counted as the
  eleventh. The routine was switched straight off again with "failed ten times in a row", and the
  first-failure message never appeared.
- **Now:** failures are counted from when the routine was last switched on, recorded in a new
  `routines.enabled_at` column. The migration sets it to the time of the upgrade, so any failure
  streak already under way starts again from zero at that point. Adds migration
  `0051_routine_enabled_at`.

### Generated workspace files can be downloaded intact

`GET /api/computers/:botId/files/download?path=...` streams a generated file as an opaque
attachment instead of returning the 64 KB UTF-8 text extract. Downloads use the separate
`computer_download_file` / `download_file` permission, remain confined to the Bot workspace, are
capped at 100 MiB with `413`, and are recorded on the computer audit trail. Switching off **Cloud
computer use** under Admin → Enterprise refuses downloads as it refuses reads. Existing read, list
and write APIs are unchanged.

### Bots work as coworkers

A Bot can now carry on without anyone watching it. It runs standing **Responsibilities** fed by
schedules, signed webhooks, GitHub, Linear, Sentry, PagerDuty, inbound email and Slack messages,
drives its own computer while the app is closed, and keeps its browser profile, cookies and files
across restarts. Its questions and approval requests reach the person who owns the conversation in
Slack or Microsoft Teams (through OpenTag), by text message or by push, and the conversation
resumes when they answer; charts reach Slack and Teams as native charts. **Reachability** links
each of those places to a conversation.

Approvals become one personal flow across the browser, connected apps, shell, files, the host and
remote Bots, with custom rules, auto-review and host command modes (**Approvals**). Bots can
message each other, share a group conversation with attributed speakers, and be published to
teammates as **Team Bots**. **Memory** imports facts from connected apps with their source, and
optional background research suggests next steps. A browser demonstration can be recorded and
turned into a skill. Administrators get capability toggles, SSO-required sign-in, SCIM, network
egress policy, action recording, OpenTelemetry export, and **Passwords** with private sign-in
requests.

Upgrading runs migrations `0048_coworker_parity`, `0049_coworker_parity_lanes` and
`0050_review_fixes`.

### A Bot's computer refuses the network until its policy arrives

A computer used to allow every connection until the server had pushed its Bot's network policy,
which left up to 30 seconds of unfiltered access after every wake. It now refuses until the policy
arrives, and the server pushes it as the computer wakes. Cloud metadata and link-local addresses are
refused in every mode, including `allow_all`, and the browser's WebRTC traffic now goes through the
filter instead of around it. A computer run without an API server can set
`EGRESS_POLICY_REQUIRED=0` to keep the old behaviour.

### Parallel Search is in the plugin catalogue

Two catalogue entries reach Parallel's public-web search and extraction at
`https://search.parallel.ai/mcp`: **Parallel Search**, anonymous with provider-managed limits, and
**Parallel Search (API key)**, which sends a deployment credential as a bearer token. Nothing is
granted automatically. When a Bot holds both `web_search` and `web_fetch`, the built-in Bot guidance
describes them for public-web research, and the fintech example's Research Desk ships a
`research-public-web` skill that declares them. See
[Public-web research with Parallel](docs/web-research.md).

### `lodash-es` is pinned to the patched 4.18.0

A root `overrides` entry pins the transitive `lodash-es` to 4.18.0, the patched release, wherever a
dependency pulls it in.

### Provider and Bot lookups ignore inherited object properties

Unknown names such as `constructor` and `__proto__` no longer return an inherited
JavaScript object as a provider or Bot entry. Unknown providers return no spec, and
missing Bots raise the existing startup error. Configured providers and Bots are unchanged.

### A malformed `%` in a stream URL no longer returns a 500

A request to `/api/computers/<id>/stream` whose id held a broken percent-escape, such as `%zz`,
made the server throw and answer 500. It is now treated as not matching the stream route and goes
through normal routing. Valid ids behave as before.

### `start.sh` names the port to change on macOS

When the API server's or the app's port was held by another process, `start.sh` was meant to say
which setting to change, such as `Re-run with SERVER_PORT=<free port>`. On macOS, whose bash is
3.2, the run ended on `bad substitution` before printing it, because the hint upper-cased the
name with a bash 4 expansion. It is upper-cased with `tr` now, so the hint prints on either bash.

### `start.sh` starts the Docker services on Compose v5

On Docker Compose v5, `bash scripts/start.sh` stopped at
**1/4 Docker services** with `failed to get console: provided file is not a console`. The script
sends compose's output to `/dev/null` while its errors still reach the terminal. Compose saw that
terminal, chose its interactive build display, and could not draw it. The script now asks compose
for quiet progress through `COMPOSE_PROGRESS`, which older Compose versions ignore, so nothing
changes where it already worked.

### The skills pages say when the skills could not be read

When `GET /api/plugins` failed, **Agent Skills** said "You don't have any skills yet.", **Admin →
Skills** said "No skills yet.", and opening a skill to edit said "That skill no longer exists, or it
is not yours to edit.", to people who may have written a dozen. They now say the skills could not
be loaded. A list that arrived empty still reads as before, and a failed refetch over a list already
on screen keeps that list.

### A coworker can be pinned to the top of the Agents screen

A coworker's Manage tab has a **Pin** switch beside Hide, and pinned coworkers move into a
**Pinned** section at the top of `/agents`. Like hiding, pinning is personal: it changes nothing for
anyone else. It is stored next to `hidden_at` in `agent_preferences` as a new `pinned_at` column
(migration `0047_agent_pinning`), and each write sets only its own column, so pinning a hidden
coworker keeps it hidden and it comes back pinned when unhidden. `POST /api/agents/:id/pin` and
`/unpin` record `bot.pinned` and `bot.unpinned` on the trail, as hiding does.

### A hidden coworker can be found again on the Agents screen

Hiding a coworker took it off both lists on `/agents`, and Unhide is only in the coworker's dialog,
which only its card opens, so a hidden coworker had no way back short of typing its id into the
address bar. The screen now ends with a collapsed **Hidden** section listing them, each card opening
the dialog as before. It appears only when something is hidden. Hiding still changes nothing for
anyone else, and nothing on the server changed: the screen reads the `GET /api/agents?hidden=true`
list the server already served.

### A connector's own pages say when the plugin list could not be read

When `GET /api/plugins` failed, a connector's admin page said "Not a plugin", a tool's page said
"This deployment has not enabled that connector.", and a person's connected-account page said "This
is not a service you connect for yourself.", each about a connector that may be added and granted
right now. They now say the list could not be loaded, as the per-Bot grant page beside them already
did. A list that arrived without the connector still reads as before.

### Boundaries says when the policy could not be read

When `GET /api/computers/policy` failed, the Boundaries screen showed its title over nothing, for as
long as it was open. It now says "The boundary could not be read.", or the server's own reason, as
it did before the screen's read moved into a query.

### Browser controls are visible in chat and the Computer sidebar

Channel chats and standalone Bot chats now have a labeled Computer button and always-visible
Take control or Hand back controls. The same ownership state is shown in the chat, live Computer
sidebar, and full-size viewer. Standalone Bot chats can open the current live browser alongside
the conversation without losing the selected Bot or chat history.

### An administrator cannot grant a skill nobody has written

`POST /api/plugins/grants` checked that a skill existed for everybody except an administrator, whose
grant was stored whatever it named. A Bot's skills are read by slug alone, so the row waited for
whoever wrote a skill under that name next, and on a Bot the deployment shares that was one person's
instructions answering everybody. It is now refused with "There is no skill called …", as a grant
naming no app already was. Revoking one by hand still works.

### A remote Bot keeps answering when it asks for a learned skill that is not there

With Automatic Learning delivering skills, a Bot reached at an AG-UI endpoint (every shipped Bot
except a built-in one) ended the whole turn with "Skill is unavailable." in place of an answer when
its model asked for a skill by a name the snapshot does not hold, for a file the skill does not
list, or sent arguments that were not JSON. A built-in Bot's model is handed that sentence as the
call's result and carries on. A remote Bot's model now gets the same result and carries on too.

### An app or skill cannot be granted to a Bot that does not exist

An administrator's `POST /api/plugins/grants` for an app or a skill checked that the app or skill
existed but not the Bot, so a mistyped Bot id reached the insert, failed on the `plugin_grants`
foreign key, and answered 500 with no body. It is now refused with "There is no such Bot.", the
sentence the `bot` kind already used, and nothing is stored. Revoking still checks nothing.

### A malformed OAuth client is refused with a 400, not a 500

`POST /api/plugins/servers/:id/oauth-client` called `.trim()` on the client id and secret without
checking they were strings, so `{"clientId": 12345, "clientSecret": "s"}`, or a secret of `{}`, threw
outside the route's try and answered 500. It now answers the same 400 as an empty value, as the
other plugin routes do for their own fields, before the store or the audit trail is touched.

### Browser challenges can be handed to a person without losing the Bot's page

Bots pause for actionable browser challenges and resume from a fresh page snapshot after an explicit
handback. Requests survive viewer reconnects and distinguish completion from cancellation, expiry,
or an interrupted browser session. Managed browsing now uses full Chromium in headless or headed
mode. Local API deployments can opt into installed Chrome with dedicated per-Bot profiles, the same
in-app viewer, a loopback-only computer endpoint, and host shell execution disabled.

### A hidden Bot's app grants stay on the Plugins screens

Hiding a Bot from your own roster took it off the Plugins screens too: its row went from By Bot and
from each tool's switches, the counts could read "3 of 2 Bots", and its own page said there was no
such Bot. Its grants stayed in force, and nothing on any screen could take them away. The Plugins
screens now follow the rule the Handoff panel already does: a hidden Bot is shown when it holds one
of the grants the screen is about, marked "Hidden from your roster", and its own page draws its
grants. Nothing on the server changed.

### Revoking a function from a component that does not exist answers 404

`DELETE /api/components/:name/functions/:function` was the one grant write that did not check the
component exists. Against a name nobody has, it deleted nothing, answered `revoked: true` and wrote a
`component.function_revoked` row naming a component that was never there. It now answers 404 and
writes nothing, as granting a function and withholding a component already do. A function grant
cannot outlive its component, so there is no stored row this stops anybody removing.

### A wiped or restarted shared computer no longer leaves refs pointing at the dead page

Snapshots are ordered on the run of the browser that took them as well as the generation, so a
computer that is replaced cannot have its old page mistaken for its new one. That ordering was
reaching only the deployments that give each Bot its own container or sandbox, because the run was
read off the infrastructure and the deployment with one shared computer has none to read.

Two failures followed there, and both are fixed. A snapshot still in flight when somebody pressed
Reset brought the wiped page back, and the boundary went on deciding about its elements: a rule about
"Confirm transfer" firing on a click nowhere near one, or failing to fire on one that is. And a
computer that restarted counted generations from one again, so its first snapshots were dropped as
stale and refs kept resolving against a page nobody was on until the counter climbed back past it.

The computer now mints a run for each Bot's browser session, mints a new one when the Bot is reset,
and answers which run it is on. Nothing changes for a deployment that already reports one, and a
computer too old to answer leaves the ordering exactly where it was rather than refusing anything.

### `scripts/start.sh` no longer needs python3

The runtime health check in step 3 was a `python3` heredoc. On a machine without Python, and on
Windows, where `python3` is usually the Microsoft Store alias that exits 49, the run stopped there
with the server and worker up and the app never started. The check now runs in Bun, which the
script already requires, with the same output and exit status, and `python3` is gone from the
prerequisites in `docs/development.md`.

### An MCP tool that answers with a resource link is no longer read as an empty name

A tool that points at a file or a page often returns a `resource_link`: a URI, a name, and a
sentence of what it is, rather than the contents themselves. That part was named `[resource_link]`
and the URI was dropped, so the model was told a link arrived and never shown where it went. A
search that answered with pages produced no page it could open. The URI, name and description are
now read, each on its own labelled line. The URI leads and the name and description are bounded, so
a long name cannot push the pointer past the result cap; a server's `title` is shown over its `name`
when it gives one. A part that already carried text is unchanged.

### The Microsoft Agent Framework Bot answers on a plain OpenAI key

Picked with an OpenAI key, the Microsoft Agent Framework Bot failed every run with "Connection
error.". Compose writes `OPENAI_BASE_URL` empty when the choice is a plain OpenAI key, and the
OpenAI SDK only defaults an absent URL, so it was given "" as the address. The Bot now falls back to
`https://api.openai.com/v1` for an empty value, as its Anthropic branch already did for
`ANTHROPIC_BASE_URL`. An OpenAI-compatible endpoint is unchanged.

### `OPENBOT_ONE_COMPUTER_EACH=false` in `.env` is honoured by `start.sh`

`scripts/start.sh` read `OPENBOT_ONE_COMPUTER_EACH` from the environment alone, so the line that
`docs/configuration.md` tells people to put in `.env` was ignored: the supervisor was still started
and the server still told to give each Bot its own computer. It now reads the key as it reads every
other setting, the environment first, then `.env`, then the default of `true`.

### Skill selection keeps capabilities named across multiple JSON replies

When a model wraps its skill choice in prose or sends a revised JSON object, OpenBot reads each
complete `skills` list and offers the union of the named skills' granted tools. This also works with
Anthropic's OpenAI-compatible endpoint, which may ignore the request for bare JSON. Previously a
reply containing multiple objects fell back to offering every tool; replies with no valid `skills`
list still do.

### The AG2 Bot answers on a plain OpenAI key

Picked with an OpenAI key, the AG2 Bot failed every run. Compose writes `OPENAI_BASE_URL` empty when
the choice is a plain OpenAI key, and the OpenAI SDK only defaults an absent URL, so it was given ""
as the address. The Bot now falls back to `https://api.openai.com/v1` for an empty value, as its
Anthropic branch already did for `ANTHROPIC_BASE_URL`. An OpenAI-compatible endpoint is unchanged.

### The live screen keeps reconnecting after it has recovered

A dropped live screen retries five times, waiting half a second, then one, two, four and eight, and
then asks for Retry. The count of retries never went back to zero after a retry worked, so a screen
left open through five short drops over an afternoon gave up on the sixth, although each had
recovered within a second. The count now starts over once a reconnected screen shows a frame again,
so only five failures in a row end in Retry.

### A failed save of a Bot's browser control leaves no copy behind

The computer keeps who holds a Bot's browser, and its handoff requests, in one file per Bot under
the profiles volume, written to a temporary file first and renamed over it. When the write or the
rename failed, the temporary file stayed, a readable copy of that state beside the real one, and
every later failure added another. It is now removed whether or not the save succeeds, as the
learning setup and the model sign-in file already do.

### Every Bot's provider defaults live in one spec file

`shared/model-providers.json` now holds the provider facts and the default provider and model of
the thirteen Bots that read it: the three TypeScript Bots through `shared/model-providers.ts` and the
ten Python Bots through `shared/model_providers.py`. The Claude Agent SDK Bot does not read it.
`BOT_PROVIDER` and `BOT_MODEL` still win over both, and each Bot keeps its existing default,
including Mastra's `gpt-4o-mini`. Moving a Bot to a different model is one row in one file.

Both loaders check the file against their own list of providers and refuse in the same words, so a
wrong row now stops all thirteen at startup, naming the key, where the Python Bots used to start
clean and meet it at their first model call. The Mastra Bot also refuses a `BOT_PROVIDER` it does
not recognize (such as `google`) instead of quietly answering through OpenAI with a different model.

Compose used to substitute `gpt-5.5` for `agent-langgraph` whenever `BOT_MODEL` was unset, whatever
`BOT_PROVIDER` named. It now passes the unset value through, so the Bot's own row answers: an OpenAI
deployment keeps `gpt-5.5`, and a Google or Anthropic one stops being handed a model its vendor has
never heard of. The picked harness in Compose now also receives `GOOGLE_API_KEY` and
`GOOGLE_GENERATIVE_AI_BASE_URL`, so a harness picked on `BOT_PROVIDER=google` has its key.

### Automatic Learning, on by default

Every shipped Bot can now contribute completed conversations to a CopilotKit Intelligence Learning
container and receive the skills published from it. **Admin → Automatic Learning** chooses a default
container, overrides or excludes individual Bots, and pauses Learning. Chat, channels, routines and
handoffs all follow the same settings.

Learning is on unless an administrator has saved it off, and a saved off stays off. It collects and
delivers nothing until a container exists in the Intelligence project and is assigned:
`bun scripts/setup-learning.ts` creates or reuses one called `openbot` and writes it to `.env`, or
set `CPK_INTELLIGENCE_LEARNING_CONTAINER_ID` (Helm: `config.learning.containerId`), or enter it on
the Admin page. OpenBot starts and chats without one. Skills are reviewed and published in
Intelligence; nothing is approved automatically. See
[Automatic Learning](docs/automatic-learning.md). Adds migration `0046_automatic_learning`.

### Dictate messages and talk to a coworker in a live voice call

Deployments can configure transcription separately from their Bots' models, with a waveform composer
for recording, cancelling, transcribing, or sending speech. Optional OpenAI Realtime and Grok voice
adapters add a floating call widget. The live model handles conversation directly and delegates tools
and actions to the existing Bot in the same thread. Ending a call saves its transcript and a short
summary; later voice calls and typed messages receive that history. Calls start silently, and muting
affects the person's microphone. See [configuration](docs/configuration.md#live-voice-calls).

Voice summaries use the configured chat provider, including Anthropic keys and Claude or ChatGPT
plan sign-in. Retrying a failed summary refreshes its sidebar preview without replacing newer
activity. A call the voice service turns down says why, such as "The voice service is busy. Please
retry shortly.", and a call that cannot be saved says "Could not save this voice chat." and stays on
its card to retry. Caps on a call's context, captions and answers cut between characters, never
inside an emoji.

### The Pydantic AI Bot answers on a plain OpenAI key or an Anthropic key

Picked with either key, the Pydantic AI Bot failed every run. Compose writes the endpoint the choice
did not need as empty (`OPENAI_BASE_URL` for a plain OpenAI key, `ANTHROPIC_BASE_URL` for an
Anthropic key), and Pydantic AI builds each provider's client from the environment, so the SDK was
given "" as the address. The Bot now removes an empty value before building the model, as
`agent-langgraph-agui` already does, so the SDK uses its own endpoint. A real endpoint is unchanged.

### The Langroid Bot answers on a plain OpenAI key

Picked with an OpenAI key, the Langroid Bot failed every run with "Connection error.". Compose
writes `OPENAI_BASE_URL` empty when the choice is a plain OpenAI key, and the OpenAI SDK only
defaults an absent URL, so it was given "" as the address. The Bot now drops an empty
`OPENAI_BASE_URL` before it builds its client, as it already does for an empty `OPENAI_API_KEY`.
An OpenAI-compatible endpoint is unchanged.

### Find older conversations and keep chat preferences across devices

The sidebar loads older conversations as the person scrolls. Settings save the choice to emphasize
the agent or thread name in the database, with a preview. Agent directory cards have more space,
connected accounts use individual entries with stored app logos, and browser steps appear in a compact
expandable group instead of filling the conversation with screenshots.

## 0.0.15

### A model provider's own sign-in can stand in for an API key

`OPENBOT_MODEL_OAUTH_FILE` names a credential file holding a Google or xAI OAuth grant. Set it and
the server mounts `POST /api/model-provider/v1/chat/completions`, which answers an ordinary Chat
Completions request using that grant, refreshing the access token 120 seconds before it expires and
again on a provider 401, and persisting the rotation under a lock the writer and the desktop share.
Leave it unset, which is every deployment that does not set it, and the route does not exist.

The caller authenticates with a separate local bearer taken from that file, compared in constant
time, never with the provider's own token: a refresh token never leaves the server process. The file
itself is refused unless it is a regular file under 64KB owned readable by nobody else, and a Google
grant must name a quota project. The upstream host, path and headers are fixed, so nothing a caller
sends can redirect the request.

Google is reached through its native generation API rather than a compatibility endpoint, with a
translation layer that carries streaming, tool calls and their results, inline images and
function-call thought signatures across in both directions. An API-key connection is unchanged and
still uses the compatibility endpoint.

**A provider 403 no longer reads as an expired sign-in.** It usually means a missing project or
resource permission, which signing in again cannot fix, so only a 401 now raises "sign in again".

### Desktop setup shows progress, chooses its own local ports, and can sign in to a provider

Downloads report transferred bytes, every running step reports elapsed time, and running, completed
and failed stages are told apart. Back preserves the connections already entered.

OpenBot now chooses its local ports by binding them rather than assuming them, holds them until the
whole set is settled, and writes them to the deployment's `.env` so a restart keeps the same
addresses. That covers a port another program holds and a port Windows has reserved, neither of
which the old fixed defaults survived. A port that becomes unavailable between choosing and starting
now says so and asks for another Start, where it previously refused before trying.

Setup can create a CopilotKit project, and offers Google Gemini and xAI as API-key choices alongside
OAuth sign-in. Google sign-in requires this build's own registered desktop client and quota project,
set at build time or by environment variable, and refuses with a message saying so when it has
neither; xAI falls back to a public client and works in any build. `desktop/PROVIDER_OAUTH.md`
describes what a distributor configures.

A deployment left behind by an earlier installation can be detected and reset from the app, which
removes that deployment's database volume and nothing else.

Startup failures keep enough of the log to name the cause, with every secret value redacted, and
carry a support link a whitelabel build can point elsewhere.

### A Bot's image pull finds the Docker credential helper beside Docker

A Docker install whose credential helper sits next to the `docker` binary rather than on the desktop
app's own PATH failed the pull with a PATH error naming the helper. The directory holding the
resolved `docker`, and the directory holding what it points at when it is a symlink, are now appended
to the PATH the engine is invoked with. Appended, so an existing helper still wins, and the inherited
PATH is now kept rather than replaced, which it was not before.

### OpenBot starts only on the Bun it pins

An installed or cached Bun that is not the pinned version is no longer accepted, on install and on
every start, and OpenBot acquires its own copy instead. The version already on the machine is left
exactly as it is and simply not used.

### Organization sign-in survives a callback that arrives in pieces

The loopback listener that receives an organization or provider sign-in read the callback once and
gave up if the whole request had not arrived, and on Windows the accepted socket inherited the
listener's non-blocking mode, so a timeout did not apply. A good sign-in could be answered "Sign-in
did not match". Both paths now read until the request line is complete, with a real timeout.

### Compose file lists separate correctly on Windows

The separator between Compose files fell back to `:` everywhere, which is right on macOS and Linux
and wrong on Windows, where a drive letter contains one. It now follows the platform. This is
reachable on every platform now that a port overlay is passed, where before it was macOS only.

## 0.0.14

### A tool cannot be granted for an app this deployment has not added

Granting a Bot a connector's tool checked only that the person asking was an administrator, so a
grant naming an app that was never added was stored and then invisible — the page that reports a
grant nothing advertises is built from the connector's own row, and there was none. Adding that app
later put every such grant straight onto its Bots, with nobody having granted anything and nothing in
the trail saying so. The grant is now refused, naming the app. Taking a grant away is unaffected, so
a dead row an administrator can see is still one they can remove, and a tool a connector has stopped
advertising can still be granted: what a vendor lists today is not what somebody decided yesterday.

### The LiteLLM Bots keep the chosen provider on a model name that contains a slash

A model name the endpoint publishes with a slash in it — `qwen/qwen3-8b`, or the docs example
`openai/gpt-5.6-terra` — was treated as already carrying a provider. LiteLLM then took the first
half as the provider and sent only the rest, so a compatibility endpoint either failed with
`LLM Provider NOT provided` or received `gpt-5.6-terra` instead of the namespaced name. The ADK,
Strands, Agno, LlamaIndex and CrewAI Bots now keep the chosen provider in front, and the whole
model name reaches the endpoint.

### A Google Drive shortcut is read as the file it points at

Search and recent files return shortcuts as ordinary hits, and reading one by that id was refused
as a binary `application/vnd.google-apps.shortcut`. A document somebody had starred or filed as a
shortcut — the usual way a shared drive file is kept at hand — could be named and not opened. The
connector now follows the target once and reads that file the same way it would have if search had
returned it directly. A shortcut that names nothing, or another shortcut, is still declined.

### An MCP tool that answers in structuredContent is no longer read as empty

A tool that declares an output schema often puts the answer in `structuredContent` and leaves the
content list empty. That empty list was reported as "nothing was found", so the model filled the
gap from memory while the vendor had answered. The structured object is now read when the content
list had nothing to say. A tool that already sent text is unchanged.
The slash no longer names the provider on those five Bots, so a `BOT_MODEL` that relied on it to
reach somewhere other than `BOT_PROVIDER` is now read as part of the model name: `bedrock/…`,
`azure/…` and `openrouter/…` reach the provider `BOT_PROVIDER` names rather than the one written in
front of the slash. `BOT_PROVIDER` is the setting for that, and a model name written bare beside it
behaves as it did. The framework Bot `agent-langgraph` and the Langroid Bot are unchanged, because
neither read the slash that way.

### A Bot's computer no longer runs as root on Kubernetes

The image already builds `pwuser`, chowns `/workspace`, `/profiles` and `/app` to it, and the
all-in-one image drops to it through s6. A computer pod overrides the command to run the browser
process alone, so it never reached s6 and ran as uid 0. It now runs as `pwuser` in both the modes
this chart runs a computer in, `shared` and `sandbox`, with `HOME` and `BUN_INSTALL` set the way s6
sets them. `BUN_INSTALL` moves because its default is root-owned, and `bun add` in a Bot's shell
would otherwise stop working the moment the pod stopped being root.

**Kubernetes only.** The Compose and supervisor paths run `agent-computer/Dockerfile`, which builds
no such user and is still uid 0. That is the rest of the residual #261 named and is not this change.

**What it buys, and what it does not.** It is not a containment boundary against a Bot's own shell:
the image grants `pwuser` passwordless sudo for apt-get/apt/dpkg, which escalate to root by design,
and gVisor plus a computer per Bot remain the actual boundary. Nor does it change which Pod
Security Standard the pod meets: `runAsNonRoot` is a **restricted** control, not a baseline one,
and restricted also wants `allowPrivilegeEscalation: false`, `capabilities.drop: [ALL]` and a
seccomp profile, which are deliberately not set here for the sudo reason above. The pod met
baseline before this and still does not meet restricted after it. What it does buy is the org
policies and admission rules that reject uid 0 outright, that root-owned data stops accumulating
in the volumes, and that a bug yielding a constrained primitive lands as 1001.

**Before upgrading an existing release, two things.** The kubelet applies `fsGroup` only where the
volume plugin says it can: the EBS, PD and Azure Disk CSI drivers do, `hostPath` does not, and
hostPath is what rancher/local-path-provisioner hands out by default, which is the default
StorageClass on k3s. On storage that cannot, the computer now refuses to start and says so, rather
than coming up healthy with a browser profile Chromium silently replaced, which is what it did
before this release. Chown the directory, or set `computers.podSecurityContext: null`. And an
upgrade run with `helm upgrade --reuse-values` does not pick up a new key at all, so it keeps
running as root and says nothing; pass the value or drop the flag.

**In `computers.mode: sandbox`, existing Bots keep their old computer.** The server copies the pod
template into a Sandbox when it creates one and never updates it, so only Bots created after the
upgrade run as 1001. The server does restart, because the template checksum changes, which makes it
look like the change landed everywhere. The only lever today is `reset`, which deletes that Bot's
volumes and its logins.

`fsGroupChangePolicy: OnRootMismatch` is set deliberately. Unset means `Always`, which walks every
file on every mount; a real Chromium profile is tens of thousands of small ones, and in `sandbox`
mode that pass would run again on every resume from idle.

### Which email domains may sign in, decided by the deployment rather than the provider

Nothing in OpenBot filtered who could sign in. `INITIAL_ADMIN_EMAILS` decides who is an
administrator once they are in, which is a different question. The providers do not answer it
either: `MICROSOFT_OAUTH_TENANT_ID` defaults to `common`, which is any Microsoft account including
personal ones, and Okta has no equivalent setting. So a deployment reachable from the internet
admitted anybody who could complete the flow, as a non-administrator with access to its Bots.

`SIGNIN_ALLOWED_EMAIL_DOMAINS`, or `config.allowedEmailDomains` on the chart, names the domains
admitted. It is checked against the address the provider returns, in the same two hooks the removal
deny list uses, so it covers a first sign-in and an account that already exists. A refusal writes a
`session.refused` audit row naming the reason. Empty means no opinion, so nothing changes for a
deployment that does not set it.

Matching is exact with no wildcards, for the reason `AGENT_ENDPOINT_ALLOWED_HOSTS` gives:
`example.com` admits neither `sub.example.com` nor `evil-example.com`. Both sides go through the
same IDNA normalisation, so a list may be written `@Example.COM.` or in punycode and still mean
what it says.

**It is a filter, not a boundary, and the deployment is told so.** OpenBot does not require a
verified address, and Entra's `email` claim comes from a directory attribute that the signing-in
tenant's own administrator writes. Two consequences, both now enforced at start-up rather than
documented and hoped for:

- Naming domains while `MICROSOFT_OAUTH_TENANT_ID` names no directory is **refused**. That is
  `common`, and equally `organizations`, which Microsoft describes as admitting any work or school
  account in any directory, and `consumers`. Anybody can create a tenant and write your domain into
  their own user, so the list would refuse the honest and admit the rest while reading as a
  control. Set your directory GUID.
- A list that names nothing, which `SIGNIN_ALLOWED_EMAIL_DOMAINS=@` and a stray `.` both produce, is
  **refused**. It is a non-empty list no address can match, and left to run it turns every visitor
  away with nothing said at boot.

A deployment that names no domains and leaves the tenant multi-tenant warns instead of refusing,
because genuinely multi-tenant is a real deployment.

### No sign-in cannot be combined with a public address

`OPENBOT_SINGLE_USER=true` admits every request as one administrator. The flag is how somebody says
they meant that, and it still is. What was missing is the second question: one administrator and no
sign-in is a thing you run where only you can reach it, and nothing checked the address.

It is now refused alongside an `OPENBOT_PUBLIC_URL`, `OPENBOT_APP_URL` or `TRUSTED_ORIGINS` entry
that the public internet routes to, and the refusal names the address it objected to. This is the
rule the chart already applies twice, in `validation.yaml`, moved to where a deployment that never
goes near Helm is asked it too: `.env.example` ships the flag on so that a clone runs, and README's
"Deploy it" hands that same `.env` to `docker run`, where the only thing separating a laptop from a
server is an address.

**Public, not "not loopback", and the difference is most of the deployments this flag has.** A home
server at `192.168.1.10`, a Tailnet address, a VPN address, `openbot.local`, a bare hostname with
no dot in it: none of those is loopback and none of them is a stranger's to reach. Refusing them
would refuse the feature's own audience, and the only way out would be to turn off the flag that
describes what the operator is doing. Those run, and warn once at boot that anybody on that network
is the administrator. Loopback is silent. A value that cannot be parsed as a URL counts as public,
because a value nobody could read is not one anybody checked.

Nothing on loopback changes, so the local workflow the flag exists for is untouched, and neither is
the chart's `config.singleUser` trial mode, which sets no public address. A deployment naming an
external authority through `OPENBOT_ORGANIZATION_AUTH_URL` is unaffected too: the authority wins
before this is consulted. Explicitly NOT gated on `NODE_ENV`: the image and the chart both set it
to `production` for every deployment including that trial, so it says nothing about who can reach
a deployment.

`docs/architecture.md`, `docs/deployment.md` and `docs/configuration.md` all described the old rule
and now describe this one.

### The EKS cluster recipe puts the node's IAM role out of a Bot's reach

A Bot has a shell, and a shell reaches whatever its pod reaches, including the instance metadata
service at 169.254.169.254 that hands out the node's IAM role. The NetworkPolicy excepts that
address, but it is off by default and does nothing on EKS until the VPC CNI is told to enforce it,
so the cluster config in the chart README now sets `disableIMDSv1` and `disablePodIMDS` on the node
group, which closes it at the node whatever the CNI is doing.

`disablePodIMDS` is the line that does the work: it sets the hop limit to 1, and that governs the
IMDSv2 token PUT, so a pod one hop further out than the node cannot get a token. `disableIMDSv1` is
written beside it to say so out loud rather than to change anything, because eksctl defaults it to
true and sets `httpTokens: required` for either flag. Pods on the cluster network are covered; one
running with `hostNetwork: true` is on the node and is not.

**It costs something, and the recipe says so.** The EBS CSI driver reads instance metadata from
IMDS, and its own documentation asks for a hop limit of 2 or greater in a containerized environment.
A hop limit of 1 also rules out `MutableCSINodeAllocatableCount`, which requires IMDS to be the
driver's metadata source. Take these two lines out if you need that.

Nothing in OpenBot wants pod-level IMDS: the chart reaches AWS through IRSA. Documentation only; no
chart template changed, and an existing cluster is unaffected until its node group is recreated.

### A large text file says so on the composer before it is sent

The model reads the first 120,000 characters of an attached text file and the rest is dropped. The
part said so to the model and nothing said so to the person attaching it, so a 1MB CSV was answered
from roughly a tenth of itself with nothing on screen to explain the answer. A staged file over that
ceiling now carries "may be cut" beside its size, with the exact number on hover. Warned, never
refused: the whole file is still uploaded and still stored.

Whether a file is text is decided by what the server read in its bytes, not by what the browser
called it, so a file the browser labelled an image and the server read as text is warned about too.
That is the file the old reading would have missed.

### ADK and Langroid Bots can call the tools OpenBot supplies

Both answered text prompts on an OpenAI key and neither could reliably use the tools the deployment
supplies them, so a Bot on either harness could talk but could not act. ADK now registers the
documented `AGUIToolset`. Langroid now sends each run's tool schemas and its complete message
history, tool results included, so a tool's answer reaches the model that asked for it. Each run
keeps its own tool and history state.

### Built-in Bots carry a model provider's sign-in failure through as itself

A built-in or LangGraph Bot whose model credential had expired ended the run as a generic failure,
which reads as the Bot being broken. The run now ends with `OPENBOT_MODEL_AUTH_REQUIRED` and says to
sign in to the model provider again.

The built-in Bot's tool loop also moved to the server, which owns the grants that decide what a tool
may do. The harness is given model input alone, and a tool result is resolved against the call that
produced it, so a Bot can carry a multi-step task across several tool calls rather than losing the
thread after the first.

### A deployment can name an organization authority that decides who it admits

`OPENBOT_ORGANIZATION_AUTH_URL` points at an OpenBot deployment configured with Google, Microsoft or
Okta, which verifies who somebody is and what roles they currently hold. It is separate from any
Intelligence connection, and the authority keeps its own secrets.

Naming one settles the sign-in question by itself: it wins over `OPENBOT_SINGLE_USER`, so a
deployment carrying a leftover single-user flag admits verified people rather than admitting
everybody as one administrator.

### A coworker can be a file of its own

The example package declared every coworker in one `agents.yaml`, so adding one meant editing a file
somebody else was editing too, and handing somebody a coworker meant handing them a fragment to
paste into the middle of theirs. A package may now also keep a coworker per file in an `agents/`
directory beside `agents.yaml`, and both are read. A package that keeps everything in `agents.yaml`
loads exactly as before. A file holds the coworker on its own or a list under `agents:`, only
`.yaml` and `.yml` are read, and files are read in filename order. Two declarations of the same id
stop the server and both files are named, rather than one quietly winning on the order a directory
was listed in. The directory is in the package checksum, so a coworker added or edited there is a
package change a running deployment notices.

### Ten more example coworkers, each doing one job

The example package shipped three coworkers, which is enough to prove the format and not enough to
give anybody ideas, and writing a `role_description` cold is the part that decides whether a
coworker answers usefully or vaguely. Ten more ship in `examples/fintech/agents/`, one file each:
reading an expense claim against the policy as written, turning a meeting note into the follow-ups
actually in it, drafting release notes from what shipped, triaging a support ticket, answering a new
starter from the handbook, writing a brief that names what it could not find, writing up an
interview with question, answer and observation kept apart, handing an on-call shift over from the
record, assembling what is known before a renewal decision, and grouping customer feedback into
themes it can cite. Each says what the job is, what the coworker must not do, and what to say when
it cannot find something. They grant nothing: a coworker names skills, a skill names tools, and what
it may call is what an administrator has granted. Delete the ones you do not want.

### Built-in and Mastra Bots can run on Anthropic API keys

The example built-in Bots and the Mastra Bot now use the selected model provider instead of
assuming OpenAI. A deployment with `BOT_PROVIDER=anthropic`, `BOT_MODEL=claude-sonnet-4-5` and an
Anthropic key routes built-in model calls, tool selection and Mastra runs through Anthropic's native
API. Source startup no longer waits for the unused OpenAI-only sample when Anthropic is selected.

### The Agno Bot answers on an OpenAI key

Picked with an OpenAI key, the Agno Bot failed every run before reaching OpenAI. Agno sends a
temperature and a `top_p` with each request, and LiteLLM refuses both for `gpt-5.5`, the model
Compose passes when the setup screen names none, so the run ended in `UnsupportedParamsError`. A
parameter the model does not take is now dropped instead, the way the LlamaIndex Bot already does
it. The Anthropic key and an OpenAI-compatible endpoint behave as before.

### The Pydantic AI Bot starts on an Ollama model named with its tag

Ollama names every model with a tag after a colon, as in `llama3.1:8b`, and that is the name the
setup screen passes on for an OpenAI-compatible endpoint. The Pydantic AI Bot took any colon in the
model's name to mean the name already carried a provider, so Pydantic AI read `llama3.1` as one,
refused it as unknown, and the Bot never started. A model's name now carries a provider only when it
begins with the chosen provider's own, as in `anthropic:claude-sonnet-4-5`.

### The Langroid Bot starts on an Anthropic key

Picked with an Anthropic key, the Langroid Bot exited on startup asking for an OpenAI key. It names
a model from any provider but OpenAI through litellm, which its image did not install, and Langroid
builds an OpenAI client for such a model all the same, from the `OPENAI_API_KEY` Compose writes
empty when the choice was not OpenAI. The image now installs Langroid's litellm extra and an empty
OpenAI key is treated as none, so the Bot starts and answers with the Anthropic model chosen.

### The AG2 Bot answers on an Anthropic key

The AG2 Bot built an OpenAI client whatever the setup screen chose, and read `BOT_MODEL` but never
`BOT_PROVIDER`. Picked with an Anthropic key, every run failed asking for an OpenAI key, because
Compose writes that one empty when the choice was Anthropic. It now reaches Anthropic through AG2's
own Anthropic client when that is the provider chosen, and OpenAI or an OpenAI-compatible endpoint
as before otherwise.

### The Microsoft Agent Framework Bot starts on an Anthropic key

The Microsoft Agent Framework Bot built an OpenAI client whatever the setup screen chose, and read
`BOT_MODEL` but never `BOT_PROVIDER`. Picked with an Anthropic key, it exited on startup asking for
an OpenAI key, because Compose writes that one empty when the choice was Anthropic. It now reaches
Anthropic through Agent Framework's own Anthropic client when that is the provider chosen, and
OpenAI or an OpenAI-compatible endpoint as before otherwise.

## 0.0.13

### Fresh desktop setup installs its runtime before sign-in

Desktop setup installs local software before asking for an AI connection. Fresh Mac Podman
installations no longer duplicate stack port bindings. The shared installer downloads verified
prebuilt Bun binaries without developer tools; Linux setup also installs its native Podman runtime
and certificate bundle. (#604)

### Ctrl+B shows and hides the sidebar on a layout that does not write Latin letters

The sidebar toggle's tooltip names Ctrl+B, or ⌘B on a Mac, and the shortcut was recognised by the
character the key writes. On a Russian or Greek layout the B key writes "и" or "β", so the shortcut
did nothing there. It is now read the way the app's own shortcuts read it since Shift+N was fixed
for the same layouts: from the physical key when the layout writes a character outside ASCII there.

### Scrolling a Bot's browser no longer scrolls or zooms the page around it

While somebody drives a Bot's browser, a turn of the mouse wheel over its screen is sent to it, and
the screen was meant to keep the wheel from also acting on the app. React attaches its wheel handler
as a passive listener, which a browser does not allow to do that, so the wheel scrolled the frame
holding the Bot's screen along with the Bot's page, and Ctrl with the wheel zoomed the app. The
wheel is now handled by a listener that can hold it, so it reaches only the Bot's browser.

### Typing into a Bot's browser no longer triggers the app's own shortcuts

While somebody drives a Bot's browser, every keystroke is sent to it. The app's shortcuts listen for
keystrokes too, and they heard each one first, so typing a capital N into the Bot's browser, as in
"New York", started a new chat and took the person away from the Bot mid-word, and Ctrl+B there
also showed or hid the sidebar. A keystroke sent to the Bot's browser now reaches only the Bot's
browser. Escape still closes the view, and the paste shortcut still pastes.

### The Python LangGraph Bot on Anthropic answers after a skill was picked

A skill somebody picks reaches the Bot as a system message just ahead of their message, and it
stays in the conversation. Anthropic takes one system prompt, and its LangChain integration refuses
a system message that comes after a turn of the conversation, so with `BOT_PROVIDER=anthropic`
every run in that conversation failed from then on, before the model was asked. On Anthropic the
Python LangGraph Bot now puts every system message ahead of the conversation, in the order given,
where the integration joins them into its one prompt. Runs on OpenAI and Gemini are unchanged.

### The LangGraph Bot answers on Anthropic and Gemini

With `BOT_PROVIDER=anthropic` or `BOT_PROVIDER=google`, the LangGraph Bot answered nothing: every run
ended in an error before the model was asked. Those two providers take one system prompt, at the top,
and the Bot handed its model several: its own guidance, the context the app sends, and the
coworker's standing role, which the server puts at the head of every run. The provider's LangChain
integration refused the second one. On those two providers the Bot now folds them into one system
prompt, in the same order, and a skill picked for a message joins it. Runs on OpenAI are unchanged.

### The proof-of-concept Bot reads a model name set with whitespace around it

A `BOT_MODEL` carrying a leading space reached this Bot as it was written. Its startup check refuses
`gpt-5.6-*`, which rejects function tools on the API this Bot speaks, and that check matches from the
start of the name, so a padded one walked past it: the Bot started, reported healthy, and answered
nothing at all on the first turn that used a tool. An empty value was read the same way and asked the
provider for a model with no name. Both now fall back to the default, and the name is used trimmed.
`.env` was never a route to this — Compose, Bun and the desktop shell each strip the value first — so
it reached only deployments that set the variable directly, such as a Kubernetes manifest or
`docker run -e`.

### Pasting into a Bot's browser works on a layout that does not write Latin letters

While somebody drives a Bot's browser, Ctrl+V or Cmd+V is left to the local page so its paste event
can send the clipboard text across. The shortcut was recognised by the character the key writes,
and on a Russian or Greek layout the V key writes "м" or "ω", so the keystroke went to the Bot's
browser instead and nothing was pasted. The V is now read the way the app's own shortcuts read it
since Shift+N was fixed for the same layouts: from the physical key when the layout writes a
character outside ASCII there.

### Reading a large file from Google Drive no longer downloads all of it

`read_file_content` shows a Bot at most the first 20,000 characters of a file, but it downloaded the
whole file and held it in memory before cutting it. A 200 MB text file raised the server's memory by
more than 600 MB for one call, on the process that serves everybody else. The connector now stops
reading once it has more than it can show and cancels the rest of the download. What the Bot is shown
is unchanged, except that the note on a cut file no longer gives the file's full length, which is no
longer known.

### A Bot reads the text an MCP server returns as an embedded resource

A tool result can carry an embedded resource, and a text resource holds content, such as a file the
server read. The MCP connector passed text parts to the Bot and named every other part, so a text
resource reached the model as `[resource]` and its contents were dropped. GitHub's MCP server answers
`get_file_contents` for a text file this way: the Bot was told the download worked and never saw the
file. The text of an embedded resource is now passed on like a text part. A resource that carries
bytes is still named.

### The Google Drive connector reaches files in shared drives

Drive leaves shared drive items out of any `files.get` or `files.list` request that does not say it
supports shared drives, and none of the connector's requests said so. A document the person could
open in a shared drive was "File not found" to `get_file_metadata` and `read_file_content`, and never
appeared in `search_files` or `list_recent_files`. Those requests now say they support shared drives,
and the listings ask for shared drive items. Listings keep Drive's default `user` scope rather than
searching every shared drive.

### Google Drive search and recent files leave out what is in the trash

Drive's `files.list` returns trashed files unless the query excludes them, and neither `search_files`
nor `list_recent_files` did. A document somebody had thrown away came back to the Bot as a match or
as a recently changed file, with nothing in its line to say it was in the trash, so the Bot could
answer from it as though it were current. Both now ask Drive to leave the trash out. Reading a file by its
id is unchanged.

### New conversations are still named once some older ones could not be

Every pass of the job that names conversations offered at most twenty of those still without a name.
A conversation it had tried and could not name, for example because the model answered with no text
or the conversation opened with only an attachment, keeps no name, so it stayed among those twenty
and took a place on every pass, although offering it again did nothing. Once enough of them had built
up, a new conversation could miss out on every pass and keep showing its plain name in the sidebar.
A pass now skips any conversation that the job already holds work for, so new ones get a place. One
it could not name is still tried again later, as before.

### An offboarding one app refuses still records the apps that answered

Removing somebody withdraws each brokered account they connected. When the broker refused one of
those apps, the whole act stopped before anything was recorded: apps already withdrawn at Composio
kept their `composio_connections` row and left nothing on the trail saying the account had ended,
and the retry that #574 made the recovery then asked again, was told there was nothing to withdraw,
and wrote `vendorRevocationRequested: false` about a withdrawal this deployment had asked for and
got. Each app is now asked, recorded with the answer it actually gave and its row removed, and only
the apps that were refused are left standing for the retry. The act still fails and still answers
500, so a refusal is as loud as it was.

### Paging the audit trail no longer skips rows written in the same millisecond

`GET /api/admin/audit-events` hands out a `nextCursor` built from the last row's timestamp, which the
server read at millisecond precision while PostgreSQL keeps microseconds. The cursor therefore named a
moment just before that row, and the rows the next page should have started with, written earlier in
the same millisecond, were on no page at all. Anything that walked the trail page by page could miss
them without any sign of it. The cursor now carries the row's full timestamp. A cursor issued before
this change still reads.

### The New chat shortcut works on a Russian or Greek keyboard layout

Settings lists New chat as Shift+N, and the app matched the character the keystroke wrote. A layout
that writes another script has no key that writes an N: Shift and the N key write "Т" on Russian and
"Ν" on Greek, so the shortcut never fired there. When the character is not ASCII, the app now reads
the physical key instead. A layout that writes Latin letters, such as Dvorak, still goes by the letter.

### Enter that confirms a typed character no longer saves a name, a rule or a wizard step

Japanese, Chinese and Korean are typed through an input method, where Enter confirms the character
being built. In three fields that Enter also acted: editing a coworker's name or title saved it with
the character still unconfirmed, the new-coworker wizard moved on to its next step, and a boundary
rule was saved into the policy in force. Those fields now wait for the character, the way the chat
composer already does, and an ordinary Enter works as before.

### A built-in coworker can be edited where the deployment's own Bot is on localhost

A coworker created as Built in is stored pointing at the managed Bot's address. Editing its name,
title, role or visibility sent that address back as though somebody had typed it, and the server
checks an endpoint it is sent the way it checks a person's. `scripts/start.sh` puts the managed Bot on
`http://localhost:4201/ag-ui`, which that check refuses unless private hosts are opened, so every edit
failed with "That address is inside this deployment's own network, so an agent may not live there."
The dialog now leaves a built-in coworker's address where it is stored. A coworker somebody hosts
still sends its own endpoint, as before.

### A long page's text is cut between characters, not through one

A navigation hands the Bot the first 6000 UTF-16 code units of the page's readable text. When that
limit fell between the two halves of an emoji, the Bot was handed text ending on half a character,
which reads as U+FFFD: a broken character that is not on the page. It now stops one code unit short
in that case, which is what a control's name and value in a page snapshot already did.

### Tool selection reads a skill choice the model wrapped in a code fence

Before a run, the deployment's model picks which of a Bot's skills the message needs, so a Bot holding
many tools is offered only the relevant ones. The request asks for bare JSON, but an endpoint that
ignores `response_format`, as Anthropic's OpenAI-compatible one does, lets the model fence the object
or lead with a sentence. Every such answer read as no answer, so the Bot was offered every tool it
holds and the audit row said `unavailable`. The object is now read out of the answer, the way the
router already reads its own. A bare JSON answer is read as before.

### A long message reaches the coworker it is for, and is recorded

A message over 10,000 characters, such as a pasted email thread or log, was refused by the router
since it started capping the text it reads. The home composer carries on past a routing that fails,
so the message went to the default coworker rather than the one it is for, and a coworker chosen with
`@` or from the To: field started with no `channel.routed` row. The app now asks the router about the
message's opening, and the whole message still goes to the coworker. Shorter messages route as
before.

### Removing somebody is recorded even when retiring what they owned fails

Removing somebody denies their access and ends their sessions, then retires the credentials and
brokered connections they had granted this deployment. When that second half failed — a vault or
Composio not answering — the removal was already committed but nothing was written to the audit trail,
and removing them a second time reported success without retrying it, leaving those connections
standing. The removal is now recorded as soon as it takes effect, and removing somebody already
removed finishes the retirement that failed.

### Removing a connector takes its grants with it

A grant naming a connector's tool outlived the connector. Removing an app revoked every credential
and every brokered account and deleted the app itself, and left the grant rows behind, naming a
server that no longer existed. Nothing showed them: the page that reports grants a connector no
longer advertises reads them off the connector's own row, and there was none. Adding the same app
back — which mints the same id, and so the same tool names — put every action it had back on every
Bot that used to hold it, with nobody granting anything and no row in the trail saying a grant had
been made. An app's grants are now removed in the same step as the app, the removal records which
grants it released and from which Bots, and a migration drops the grants earlier removals left
behind. Grants for other connectors, and skill grants, are untouched.

### A vendor that broke no longer reads as a refusal to a Bot running its own loop

When a Bot that calls tools back from its own process, such as the LangGraph Bots, called a tool
whose vendor failed, or hit a fault in this deployment, the answer began "Refused." like a boundary
holding. The conversation drew it as blocked and the model read it as not allowed, while the audit
trail recorded a failed call. Only a refusal is marked now. A vendor that broke reads "That tool could
not be called: …", the way it already did for a Bot running here, and a refusal reads as before.

### A Bot running its own loop is told a vendor's error is the vendor's

A vendor that says no by answering with an error, the way an MCP server refuses a call, reached a Bot
running here as "The vendor reported an error: …", and reached a Bot calling tools back from its own
process, such as the LangGraph Bots, as the bare sentence. Those Bots pass the answer on as they
receive it, so their model read something like Google's "The caller does not have permission" as an
ordinary result, and could tell the person they had no access rather than that the vendor had refused.
Both kinds of Bot are now told the same thing. A result that is not an error, and this deployment's
own refusals, read as before.

### A long Composio result or failure is cut between characters, not through an emoji

A Composio action's answer over 20,000 characters, and a failure sentence as long, were cut by UTF-16
code unit. When the cut landed inside an emoji or any other character outside the Basic Multilingual
Plane, the text handed to the model ended on half of it: a lone surrogate that JSON carries as a bare
`\ud83d` and UTF-8 turns into a replacement character. The cut now stops one unit short in that case,
the way the MCP and built-in transports' cuts already do. Anything that fits is untouched, and the
note saying the answer was cut reads as before.

## 0.0.12

### A deployment can broker its Bots into a few hundred apps through Composio

Composio holds a person's connections to a few hundred SaaS apps behind one account. A deployment
that sets `COMPOSIO_API_KEY` now has that broker: each person connects their own accounts, a Bot is
granted an app's tools the way it is granted any other, and every call is decided and recorded
through the gateway like the rest. Unset, there is nothing to connect, nothing to grant and no
Composio tool for a Bot to call, and the Plugins page says so under **More apps** rather than
pretending otherwise. See [docs/plugins/composio.md](docs/plugins/composio.md).

### A skill's grants are removed when it is uninstalled

Uninstalling a skill deleted the skill but left its tool grants, which are keyed by its slug. A new
skill created under the same slug then inherited them, and was offered on the Bots the old skill had
been granted to with no grant ever made for it. Uninstalling now removes a skill's grants along with
it, in one transaction, and an upgrade drops any grants already left orphaned this way.

### Malformed requests are refused instead of coerced, and a fail-open is closed

A pass across the write and query surface answers a malformed request with a 400 that names the bad
field, rather than coercing it, failing at the store, or letting it through: the plugin server and
tool-call endpoints, the admin people search and credential input, skill tools and grant ids, blank
route ids on routines, host-access, agents and channels, the routing text length, routine dispatch
and page-frame params, and the runtime env, tokens and model content the computer and supervisor
read. The app reads these responses more defensively too, degrading rather than throwing on a shape
it did not expect.

One of these closed a hole rather than tightening an edge: a skill installed with a non-string entry
in its `tools` list had that entry silently dropped, so the skill declared nothing and installed as a
success. It is refused now.

### Naming a conversation asks the endpoint OPENAI_BASE_URL names, not OpenAI

The job that names a conversation sent its request to api.openai.com whatever `OPENAI_BASE_URL` said,
while the Bots, the router and tool selection all used the configured endpoint. A deployment behind a
gateway, a proxy or a local model therefore sent its model key, and the opening of every
conversation, to OpenAI; OpenAI refused the key, so no conversation was ever named. The request now
goes to the same endpoint as every other model call. A deployment that never set `OPENAI_BASE_URL`
behaves as before.

### A Bot's question to a person survives a route that fails

Who "a person" is, is a seam a deployment fills in with its own on-call rota or duty desk. If that
route failed by throwing rather than by returning a refusal — a timeout, a 502, a name that does not
resolve — the error came straight back out of the tool, so the Bot's run ended with nothing said to
the person waiting, and no audit row recorded that the question had reached nobody. The Bot is now
told, in a sentence it can say, that nobody could be asked and that it must not claim otherwise, and
an `agent.escalation_failed` row goes down carrying what the route actually threw. Deployments using
the shipped in-conversation route are unaffected: it cannot fail.

### Resetting a Bot's computer while the Bot is acting signs it out

On a deployment with one shared computer, which is what the published image and the Helm chart run by
default, a reset takes about two seconds to close the browser before it deletes the profile. A Bot
action that arrived in that window started a new browser from the profile about to be deleted, so the
Bot stayed signed in to everything until that browser next closed, while the reset reported success
and the audit trail recorded the saved state as deleted. A Bot's browser is no longer reopened while
it is being closed: the action waits for the reset to finish and starts signed out. Computers the
supervisor makes per Bot were not affected.

### A long control name or value in a page snapshot is cut between characters

The computer's page snapshot keeps the first 200 UTF-16 code units of each control's accessible
name and value. When that limit fell between the two halves of an emoji, the Bot was handed text
ending on half a character, which reads as U+FFFD: a broken character that is not on the page, often
at the end of a message the Bot had just typed into a text box. The cut now stops one code unit
short in that case, the same rule tool results and relayed answers already follow.

### A Bot's shell can no longer read the deployment's keys from a neighbouring process

In the all-in-one image the API and the browser ran under one account, and a Bot's shell — a child
of the browser — could read a same-account process's environment through `/proc`, whatever its own
environment had been scrubbed to. One allowed `computer_run_command` returned `KEY_ENCRYPTION_KEY`,
the session-signing secret and the database password, none of it on the audit trail. The API and its
migrations now run as their own account, so the kernel refuses that read; the browser is handed only
the variables it needs, so its own environment carries none of those keys; and the files under
`/run/s6/container_environment` are closed to the shell. A deployment that runs each Bot in its own
sandboxed computer, as the documentation asks for, was never exposed to this.

## 0.0.11

### The LlamaIndex Bot answers with the model the setup screen chose

The LlamaIndex Bot built an OpenAI client from `BOT_MODEL` and ignored `BOT_PROVIDER`, so it only
worked with an OpenAI model name sent to OpenAI. Picked with an Anthropic key, every run failed with
`Unknown model 'claude-sonnet-4-5'`; picked with an OpenAI-compatible endpoint, every run failed
with `Unknown model` for that endpoint's model, and an OpenAI model name went to api.openai.com
instead of the address given, because the client read `OPENAI_API_BASE` and not the
`OPENAI_BASE_URL` Compose passes. It now reaches the model through LiteLLM as `provider/model`, the
way the Agno Bot does, so all three choices answer. A model LiteLLM does not know is treated as able
to call tools, which the AG-UI workflow requires, and parameters a model does not accept, such as
the temperature LlamaIndex sends to a reasoning model, are dropped rather than refused.

### The Audit page says "not enforced" only under a dry-run refusal that went ahead

On a deployment in `dry-run`, the Audit page printed "dry-run: recorded, not enforced" under every
allowed action, because an allowed action is always carried out, and under a tool call content
inspection had refused, because that row copied `carriedOut: true` from the policy step before the
call was stopped. The line now appears only on a row the policy refused and dry-run let through,
which is the one case it describes. A tool call refused for carrying credential material is now
recorded with `carriedOut: false` in every mode. Rows already written keep their old value, and the
page reads them correctly either way.

### The Routines page says when nothing is there to run them

A routine needs a second process to fire it, and a deployment that never started one looked exactly
like a deployment that had: the routine was stored, its schedule was computed, and the page showed it
waiting with a next run time, right up until nobody's standup notes arrived. Every sweep now records
that it happened, and the page reads that record. Somebody with standing routines and nothing
sweeping is told so — that no worker has ever checked in, or when the last one did — instead of
being shown a page that looks correct. The window is the fifteen minutes a routine's own schedule
already has as its floor, so a gap longer than that is one no routine could have wanted.

### A long tool result or relayed answer is cut between characters, not through an emoji

A tool result over 20,000 characters, and a Bot's answer over 12,000 relayed back through a handoff,
were cut by UTF-16 code unit. When the cut landed inside an emoji or any other character outside the
Basic Multilingual Plane, the text handed to the model ended on half of it: a lone surrogate that
JSON carries as a bare `\ud83d` and UTF-8 turns into a replacement character. The cut now stops one
unit short in that case, the way an attached text file's already did. Anything that fits is
untouched, and the note saying the result was cut reads as before.

### A boundary rule can ask what started a run, not only whose authority it carries

A routine's turn goes through exactly the path a person's chat turn does, as the routine's owner:
their grants, their connections, their thread. That is the right design, and it is also why
`actor.id` cannot tell a scheduled run at three in the morning from the same person typing. The
trail already drew that distinction — `AuditInitiator` is signed into the run assertion and written
onto the row, so an investigator can see a routine caused something. A rule could not ask the same
question.

The policy context now carries `initiator`, with the kind and id the trail already records, so this
is writable:

```
deny: initiator.kind == "routine" && intent == "run_command"
```

A deployment happy for a Bot to run a shell while somebody watches, and not happy for it to do so
unattended, can now say so. The id is there too, so a single routine can be named rather than
scheduled runs as a class. `handoff` is its own kind, for a Bot that hands work to another Bot.

**Nothing is refused that was not refused before.** The field is neutral — `{kind: "person", id: ""}`
— everywhere a person is driving, which is every path that does not carry an initiator today,
including every action on a Bot's computer: those are driven by the browser, so they really are
somebody's session. It is required rather than optional for the reason #115 exists: cel-js throws on
an unbound identifier and a throw fails closed, so a field that were sometimes absent would turn one
rule about routines into a deployment that refused every ordinary click.

Replaying a rule against history reads the initiator off the row when it is there and treats a row
that predates the field, or carries a shape this version does not recognise, as a person.

### The Python LangGraph Bot tells its model why the deployment refused a tool call

When the deployment would not run a tool call from the Python LangGraph Bot — a token it no longer
accepts, one issued to another Bot, or a malformed call — it answered with the status and a reason
under `error`, and the Bot told its model only "Refused. Tool callback returned HTTP 403." The model
could say a call was refused but not why, and could not correct a call the deployment had named as
malformed. The reason now follows the status, the way the TypeScript LangGraph Bot already passes it
on. A refusal with no readable reason reads exactly as before.

### A tool argument that starts with "Basic" or "Bearer" is no longer refused as a credential

Content inspection read any MCP tool argument whose first word was "basic" or "bearer", in any case,
as an authorization header. A Bot searching Drive for "Basic onboarding checklist", or posting
"Bearer of bad news" to a channel, was refused because its arguments "contain credential material".
Those words are now refused only when what follows them is shaped like a credential: base64 that
decodes to `user:password` after `Basic`, and a token of at least 16 characters with a digit,
punctuation or mixed case after `Bearer`. A shorter bearer token, or a Basic value that does not
decode to `user:password`, is no longer caught by this pattern; the same value under an
`authorization` field is still refused by name.

## 0.0.10

### The LangGraph Bot says a refused tool call was refused, not that it found nothing

When the deployment would not run a tool call from the LangGraph Bot — a token it no longer accepts,
or one issued to another Bot — it answered 401 or 403 with a reason and no result, and the Bot told
its model "The tool returned nothing." The model then told the person nothing was found. The Bot now
tells its model the call was refused, with the status and the deployment's reason, the way the
Python LangGraph Bot already does, and the transcript draws it as a refusal. A tool that answered is
passed on exactly as before.

### Revoking a grant with a blank ref or Bot is refused instead of reported as done

`DELETE /api/plugins/grants` checked its query params with truthiness, and a query param is
always a string: `?ref=%20%20` is truthy, so it skipped the 400, deleted zero rows by exact
match, still wrote a `plugin_revoked` audit row naming whitespace, and answered `ok:true`. The
`POST` twin already required trimmed non-empty strings. `DELETE` requires the same now and acts
on the trimmed values, so a blank ref or Bot is a 400 with the same message, no delete, and no
audit row.

### The Bot in the box and the LangGraph Bot read a message that has a file attached

A message with a file attached reached both Bots as `[object Object],[object Object]`, in place of
what the person typed and the file both: they read a message as a string, and one carrying a file is
a list of parts. Each part now reaches the model as what it is — the words, the text of an attached
file, an attached image — and a part neither can read is named rather than dropped.

### A fractional or out-of-range computer setting takes the fallback instead of breaking the boot

`numberFromEnv` accepted anything `Number` called finite and positive, so `PORT=80.5` bound
nothing usable, `PORT=99999` misbound at boot, a fractional timeout fired before any action could
finish, and `COMPUTER_MAX_BROWSERS=2.5` reached eviction math as a fraction — each reading as a
broken computer rather than a mistaken variable. Every reader is a port, a timeout, or a count,
so only whole numbers on sight are values now and anything else takes the documented fallback;
the port additionally keeps its 1–65535 range, the way the supervisor's own port parser already
does. Zero semantics are unchanged: `COMPUTER_BROWSER_IDLE_MS=0` still keeps browsers resident.

### A malformed page size is refused instead of silently coerced

`GET /channels` and `GET /api/admin/people` read `?limit=` with `Number.parseInt`, which
coerces: `?limit=12abc` arrived as 12, `?limit=3.9` as 3, and each answered 200 with a silently
wrong page. Both now share one strict parser with the audit list's rule: absent or blank leaves
the store default alone, a run of digits is clamped into range against the same ceiling the store
enforces, and anything else is a 400 naming the parameter, before the database is reached.

### A skill written with a non-string slug or summary is refused instead of failing the insert

`POST /api/plugins/skills` checked presence with truthiness and then ran the slug regex, which
coerces: `{"slug":123}` tested the string `"123"` and passed validation, and `{"summary":{}}` had
no check at all. Both reached the store, where the insert threw an uncaught error — a 500 for a
caller error. A slug, a title and instructions must be non-empty strings now, the slug pattern is
tested only after that, and a summary must be absent or a string; anything else is a 400 naming
the field, before any refusal check, store write, or audit row.

### More endpoints refuse a malformed request instead of coercing it or failing open

The same treatment reached the rest of the write and query surface: the agent tool-call endpoint's
name and arguments, the policy dry-run and audit-event list limits, a component's publication flag,
the sandboxed-component fields, and a catalogue entry are each checked and answered with a 400 that
names the bad field before the store is touched. The four hand-driven computer gestures — click,
type, key and scroll — validate their own payloads the same way, so a click with no coordinates or a
key with no key is refused rather than sent to the computer as a no-op.

One of these closed a hole rather than tightening an edge. A component's list of decision functions
was filtered to the strings in it, so `{"functions":[123,null,{}]}` became an empty list, the
permission check ran over nothing, and the answer came back `allowed` for functions the caller had in
fact named. The verdict is about the functions named now, or a 400; an absent list still means none.

### Generated interfaces, tables and forms

Generative UI is enabled by default; set `OPENBOT_GENERATIVE_UI=false` or `0` to disable it.
Bots can render A2UI interfaces, compare records in sortable tables, and collect related answers in
a form that waits for submission. LangGraph receives the component schemas needed to draw these
interfaces correctly.

The playground rejects invalid JSON before saving or publishing, confirms successful saves, and
shows published custom components in the administrator's gallery.

### A Bot's computer is rebuilt when it holds a token the deployment has stopped using

A computer checks every caller against the `COMPUTER_TOKEN` it was created with, and holds that one
for the life of the container. The shell mints the generated secrets once per deployment and does
not rotate them, precisely because a computer outlives a restart, so ordinarily there is nothing
here to go wrong. Setting a machine up again from nothing is the occasion where the token really
does change: the credential store is emptied, a new one is minted, compose rebuilds everything it
owns with it, and the computers, which the supervisor makes rather than compose, survive holding the
old one.

Everything then refuses, and nothing says why. The gateway allows the action and the trail records it
as carried out, the computer answers 401, and the screen says "Not authorised" while naming no token
and no container. Measured on a first run of v0.0.9 against a computer made by the install before it,
five days earlier: every page the Bot tried to open, and the live screen beside it, failed that way.

The supervisor now replaces a computer whose token is not the one it is handing out, the same way it
already replaces one built from an older image, keeping the profile and workspace volumes so the Bot
comes back with its logins and its files. A deployment that sets no token is left alone, because a
computer with no door on it is a choice the environment made rather than a mismatch to act on.

## 0.0.9

### The People screen keeps a person's last sign-in when their sessions go away

`Last signed in` was `max(sessions.created_at)`, so it disappeared whenever the session rows behind
it did: on sign-out, on expiry, and when an administrator removed somebody. Restoring them did not
bring it back, and the person moved to the bottom of the list as somebody who had never signed in.
The moment of each sign-in is now recorded on the person, so the answer survives all three, and a
removed person's row shows when they were last here instead of leaving it out. Existing deployments
are backfilled from whatever sessions they still hold.

### A message can carry files

Pick them, drag them onto the composer or paste them in: up to eight files on one message, images up
to 8 MiB and text files up to 1 MiB, in the four image formats a model reads (PNG, JPEG, GIF, WebP)
and four text ones (plain text, Markdown, CSV and JSON). A file is uploaded as it is staged rather
than when the message is sent, so the send is immediate and a send that fails keeps what was
attached to it, instead of asking somebody to find eight files again. The bytes live in the
deployment's own database and are served back from the app's own origin, which is also why the type
is decided by reading the file rather than by believing what the browser called it: something that
claims to be text and is not UTF-8 is refused rather than stored and served as accepted text on the
client's word.

What reaches the model is bounded separately from what may be uploaded, because the two limits pay
for different things. An image goes whole. A text file is read up to 120,000 characters, roughly
30,000 tokens, which is one attachment's share of a window that also holds the conversation and up
to seven other files, and the part sent says where it was cut so the model is not left answering
about a file it read only part of. A megabyte of text is therefore stored whole and read as its
first eighth or so, and the person who attached it is not yet told that.

### Unsent attachments have to be swept, or somebody who stages 32 can attach nothing again

A file is stored when it is picked, not when it is sent, so every abandoned draft leaves bytes
behind and nothing in the image reclaims them. The Helm chart runs the sweep hourly and deletes
unsent files older than a day. Any other deployment has to run it:
`bun scripts/cull-staged-attachments.ts` from `/app/server`, one pass then exit, with the retention
window as its one optional argument. Unlike the routines sweep beside it, it needs only
`DATABASE_URL`, so an external cron can run it with one variable set.

This is not only about growth. A person may hold 32 unsent files across all their channels, which is
what bounds a client that ignores the eight-per-message cap, and the refusal on the 33rd tells them
anything still unsent is cleared within a day. That sentence is a promise made on the sweep's
behalf: where nothing runs it, the files are never cleared and anybody who reaches 32 can attach
nothing, in any channel, from then on. At 8 MiB a file, 32 staged files per person is the 256 MiB
to size storage against.

### Fresh desktop installs pin the latest published deployment

The desktop app resolves GitHub's latest published release on first setup and downloads that exact
tag's source and image manifest. It records the version after both downloads finish and reuses it
on subsequent starts, so new installs no longer stay tied to the app's old v0.0.8 default.

### The Bot computer refuses a malformed scroll or live input before the browser sees it

A non-finite wheel delta travelled into Playwright and came back as a 502 that read as a broken
computer, and any JSON object on the live-screen socket fell through to `Input.insertText` or
forwarded wrong-typed coordinates to CDP. Scroll deltas must be finite numbers now, and live
input must match its mouse, wheel, key, or text shape; anything else is a 400 naming the field.

### A non-string plugin grant or tool call is refused before it reaches the store

`POST /api/plugins/grants` and `POST /api/plugins/call` checked presence, not shape, so a JSON
number, object, or whitespace string passed and failed inside the store as a 500. Refs and Bot
ids must be non-empty strings now, and anything else is a 400 naming what is required.

### A fractional or infinite snapshot id is refused as malformed, not stale

A `snapshotId` of `1.5` or `Infinity` passed the acting routes and never matched the stored
integer, so the answer was a 409 stale snapshot and the caller retried a request that was
malformed. Non-integer ids are refused with a 400 naming the ref and its snapshot before any
decision or audit row.

### A `DATABASE_URL` with a port of zero is refused at start-up

`postgres://…:0/…` parsed and booted, and every query then failed against a port nothing listens
on. Ports outside 1-65535 are refused with a sentence naming `DATABASE_URL` before a socket is
ever opened.

### Setup installs the container engine, instead of telling somebody to go and get one

Setup ended at "Install Podman Desktop or Docker Desktop first" on any machine that had neither,
which is every machine this app is for: the step existed with nothing behind it, so the whole install
stopped at a download page. It installs one now, and a Compose with it, because Podman ships no
Compose implementation and a machine with a freshly installed Podman still cannot raise the stack.
Both are pinned to the digest of the release they were tested against and refused if it does not
match, because these are files this app then executes. Only what is missing is added: an engine
somebody already has is theirs, and a Compose that already answers is left alone. Windows installs
unattended; macOS and Linux each raise the platform's own authorization prompt, which is not
something to route around. The two plan sign-ins set the engine up as well, since they run in a
container themselves and previously named an obstacle with no way past it. Every engine command names
a resolved path rather than trusting the PATH this process was started with, so an engine installed a
minute ago can be used by the run that installed it.

### Setup ends with a question the Bot has to answer

Every step before the last one proves that something started, which is not the same as proving the
answers work. A refused key, a lapsed plan or a model the account cannot use each give a stack that
comes up clean and a Bot that cannot answer, and handing over at that point means somebody finds out
later, inside the product, with no idea which of their answers caused it. Setup now ends on a
question with one checkable answer and waits for it. A run that produces no text is a failure here
rather than an empty answer, because the framework catches its own 401 and logs it, leaving the whole
of a refusal in the container's log and nowhere else. The sentence on screen is OpenBot's own and
names the choice to change, with the harness's log behind a disclosure for the developer half.

### A subscription picks the Bot that can spend it

A plan is not a key, and only one Bot speaks each vendor's subscription. Signing in to a Claude plan
and keeping the default Bot gave a stack that came up clean and a Bot whose log read "Missing
credentials. Please pass an `api_key`", after two screens the person had answered correctly and with
no way to know which answer to change. A plan now re-points the Bot, and the model screen says which
Bot that will be while there is still a screen to say it on. A signed-in ChatGPT plan gets the Codex
model, because a plan token is a bearer for one address that langchain-openai pins on purpose and
cannot be reached by pointing `OPENAI_BASE_URL` at it. The vendor's own token store is kept beside
the `.env` as an owner-only file and mounted into the harness, so the renewals the provider makes
outlast the container: the access token on its own expires within the hour and nothing can renew it,
which would give a Bot that works in the morning and fails after lunch. The window also has an Edit
menu now, so the shortcut works on the screen whose own instruction is "paste the code it shows you";
macOS routes the clipboard through the menu bar, and a window without one has no Paste.

### Signing in to CopilotKit from the window works

The sign-in that creates a key for somebody had never been run end to end, and it failed four times
in a row, each time silently or with a message that named nothing. The session is called `cliToken`,
not `token`, so the first exchange failed with "error decoding response body" and no way to tell
which field or which endpoint; a failure carries the response now, masked, because the one that
diagnosed this also carried a live session token. Project ids are numbers, and requiring a string
dropped every project, so the screen told somebody with ten of them that the account had none: an
empty list and an unreadable one are told apart now, because one of them is a lie a person cannot
argue with. The keys endpoint declares `project_id` as a number with no coercion, so the string "7"
came back as a validation error on the last step of the flow. And the project tiles drew as blank
white rectangles, because the tile rule overrode the background to white and not the colour, asking
somebody to choose between six empty boxes. The sign-in address is kept on screen the way the plan
sign-ins keep theirs, for the machine whose browser is not the one in front of the person.

### An endpoint that needs no key can be connected

The compatible row names Ollama and vLLM in its own summary and then refused to continue without an
API key. Neither has one, so the two examples the screen offers by name were the two it would not
accept, and the way out was to invent a key and hope the endpoint ignored it. An address and a model
name are what that row needs. Both bundled Bots refused to start without `OPENAI_API_KEY` as well, so
fixing the screen alone would have given two dead containers complaining about a key that person's
server does not have: a base URL is a model and its key belongs to it, so a key is now required only
when nothing else names the endpoint, and plain OpenAI still refuses without one. Because a
deployment pulls the image the release pinned, and an image published before the Bots learned this
still refuses, a placeholder string is sent to an endpoint that reads no key. Ollama, vLLM, LM Studio
and llama.cpp all ignore the value. It is written in plain sight rather than put in the machine's
credential store, because it is not a credential, and a key somebody actually typed is used
unchanged. The model name reaches the bundled Bot too, which reads `AGENT_BOT_MODEL` and had been
left on a pin chosen for OpenAI's own catalogue.

### A model name no longer outlives the answer that chose it

The compatible row is the only one that names a model, and switching away from it kept the name.
Answering with an OpenAI key after trying a local endpoint left `BOT_MODEL=local-model`, so the Bot
asked OpenAI for a model only that person's own server has, and the last screen said "That account
cannot use the model that was chosen" about a model this run never chose. The name is removed rather
than emptied, so the compose default applies, and taken out of the file as well, because the writer
keeps the lines it did not write and that is what let it survive.

### Credentials go to the machine's own credential store, not the `.env`

The `.env` is a settings file, and a settings file is something somebody opens, reads out to support
or pastes into a chat. A model key, a plan token and the tokens these services prove themselves to
each other with are not settings. They go to the login Keychain on macOS, to DPAPI on Windows
encrypted to the signed-in user, and on Linux to an owner-only file, which is said out loud rather
than dressed up: no desktop Linux install can be assumed to be running a Secret Service daemon, and
refusing to save a credential because gnome-keyring is missing would fail more people than it
protects. The value never goes on a command line on any of them, since ps is readable by every
process the person runs. macOS goes through the Keychain itself rather than the `security` command,
whose password prompt truncates at 128 bytes with no error and an exit status of zero: an OpenAI
project key is 164 characters, so every one of them was stored cut short and read back cut short on
the next run, while the run that saved it worked fine. From the store the credentials reach the
containers and the host processes as environment, which compose resolves before it reads the `.env`,
so a secret arrives at exactly the services that declare it and is written down nowhere. What an
earlier version already wrote in plaintext is moved and then purged, or the change would have bought
nothing for anybody who already had OpenBot.

### The credential store is asked once per run, not once per screen

Four Keychain dialogs every time the setup screen mounted, each needing a click before the window
would go on, and four more for navigating between setup and OpenBot. macOS authorizes every
individual read of a stored password unless the application is signed with an identity the item's ACL
already trusts; a development build is re-signed on every compile, so its ACL never matches, and the
wizard reads four secrets to arrive filled in. The store is asked once per name per process now and
the answer is held in memory, absence included, or a machine with nothing stored is asked on every
mount for something that was never there. Writes go through the same memory and forgetting clears it,
so the two cannot disagree. This does not remove the prompts on a first run, and nothing in this
process can: that decision belongs to the operating system and to the signature.

### Stop stops the Bot that was picked, and the next Start no longer refuses because of it

Compose only acts on a profiled service when the profile is named, so Stop left the one container the
person actually chose running on their laptop after they had stopped the app, still holding its port.
The next Start then refused, saying something was already listening on 4206, about a container
OpenBot itself had started, which the person never saw and could not find, and there was no way
forward from that screen. A port this deployment already publishes is not a stranger on the port, so
the check reclaims our own and keeps its teeth for somebody else's.

### Stop stops the host processes on Windows

Measured on Windows Server 2022: Stop took the containers down, reported success, and left the server
answering on 3001, the routines worker up, and both halves of the app answering on 3010. Only the
containers had gone. The handles a window holds cover what that window started and die with it, so a
window stopping a stack an earlier one started held nothing, and the Windows arm returned success
with a comment saying the host processes end with the session. They do not. The pids are written
beside the logs when the processes start and Stop reads them, ending each process together with its
children, since `bun run serve` starts the real server as a grandchild. A sweep of the ports this
deployment publishes stays as a second pass for a stack whose pid file is gone. Separately, a
byte-order mark in front of `package.json`, which `Set-Content -Encoding UTF8` writes freely, made
the manifest unreadable and was reported as "the deployment is older than this version of OpenBot",
sending somebody looking for a newer installer over three bytes.

### The installed app is served without a development server

"Show OpenBot" did nothing on a machine where the stack was up. The window said OpenBot was running,
the button was there, and clicking it had no effect at all. The app host process was dead: it was
started through `vite preview` under `bun --bun`, and Vite's proxy calls `socket.destroySoon()` when
an upstream response ends, which bun's sockets do not implement, so the process died with a TypeError
on the first call the app made. It served its page, exited, and nothing listened on 3010 from then
on, while the shell went on reporting a stack that was up, because the containers were. The app is
served by a small server of its own now: a directory and one forwarded prefix, which is all an
install needs, with no Node and no Vite at runtime. The websocket upgrade the live screen needs is
forwarded rather than answered with HTML, a miss under `/assets` is a 404 rather than the page, and
paths are confined to the directory, since the deployment's `.env` sits two levels above it. The
button also shows what it was told: the call behind it already answered "OpenBot is not answering on
port 3010 yet, so there is nothing to show", and the click handler threw that sentence away, which is
why a dead process looked like a dead button.

### A conversation whose history this deployment cannot reach says so

Clicking a conversation in the rail drew the coworker's name and then nothing at all. The rail comes
from OpenBot's own database, so a channel is listed whatever the history store says, while the
messages live in the Intelligence project: pointing a deployment at a different project leaves the
platform answering `THREAD_NOT_FOUND`. That 404 is deliberately read as "no history" and has to stay
that way, because a thread id is minted before the thread exists, so a brand-new conversation 404s as
its normal opening move, and widening it would tell somebody their conversation was gone and invite
them to start it over. The two are told apart by `lastMessageAt`, which is set only once something
has been said: a conversation with none is genuinely new and silence is correct, while one that has
been spoken in and comes back empty has a history this deployment cannot reach. That one now says so,
in the notice slot beside the existing explanations for a deleted coworker and for turns that could
not be parsed.

### `bun run dev` no longer starts a routines worker that cannot start

`bun run dev` fanned out across every workspace, and one of them is the routines worker. That worker
is handed `DATABASE_URL`, `SERVER_INTERNAL_URL` and `WORKER_SHARED_SECRET` by `scripts/start.sh` and
by nothing else, so the copy this command started read none of them and threw at boot on every run,
printing a stack trace in between the app's output and the server's. It has never started
successfully. The command now starts the app and the server, which is what `README.md` and
`docs/development.md` already say it does. Routines are unaffected: `scripts/start.sh` starts the
worker exactly as before, and on Kubernetes the CronJob does.

### Double-clicking works while a person is driving a Bot's browser

A double click was sent to the Bot's browser as two separate first clicks, because every press said
it was the first one. Chrome fires `dblclick` on the page only when the second press says it is the
second, so the page never saw one at all and `event.detail` was always 1. Opening a row in a table,
expanding a node in a tree and double-clicking a word to select it were all things a person holding
the wheel simply could not do, with nothing on screen to say why — the clicks landed, they just each
counted as the first. The count the person's own browser worked out is now the one that is sent, so a
double click is a double click and a single one is unchanged.

### Pressing Enter works while a person is driving a Bot's browser

Taking the wheel of a Bot's browser is mostly for the sign-in it cannot do itself, and Enter is how a
sign-in ends. Every keystroke reached the page, and Enter reached it as a key press that produces no
character — which Chrome delivers to the page's own listeners and then does nothing further with. So
the form did not submit, a new line in a text box did not start, and a button somebody had tabbed to
was not pressed, while anything on the page listening for the key saw it arrive. There was nothing on
screen to explain it: the keystroke was not refused, it simply had no effect, and the way out was to
click the submit button instead. Enter now carries the carriage return a keyboard sends, which is
what makes Chrome carry out what the key means. Measured against Chromium 151: every other editing
key — Backspace, Delete, Tab, Home, End and the arrows — already did what it meant and is unchanged,
and a single-line field still holds exactly what was typed into it.

### A half-ticked box is no longer described to a Bot as ticked

The snapshot a Bot reads before it acts on a page says whether each box is ticked, and Playwright
writes that as `[checked]` for one that is and `[checked=mixed]` for one that is neither — which is
what the "select all" above a partly-ticked list carries. The parser treated any value other than
the string `false` as ticked, and `mixed` is one, so a half-ticked box was reported as done. A Bot
asked to select everything read it as already selected, clicked nothing, and said the rows were
chosen when most of them were not. `mixed` is now reported as not ticked, which is both the true
half of a yes-or-no answer and the one that gets the right action: clicking a half-ticked box ticks
it. An ordinary tick and an ordinary empty box are unchanged.

### A Bot cannot end its turn by asking a person nothing

`ask_person` is how a Bot stops and puts something to a person instead of guessing, and a call with
no question in it was already meant to come back as a sentence telling it to say what it needs. That
only happened when the field was missing altogether. A question that was present and empty was
carried out: the Bot was told its question had been put to somebody, its turn ended there, and the
trail took an escalation row with nothing in its question — the row an administrator counts these by,
saying a person was asked something that was never said. On a deployment whose escalation route is a
duty desk rather than the person already in the conversation, it is a page to somebody with no
question on it. A blank question is now refused with the sentence that was already written for it,
and a question typed with room around it is recorded as the question rather than as the spacing.

### A routine scheduled for Sunday says Sundays, whichever number it was written with

Crontab has always let Sunday be either 0 or 7, the scheduler here takes both, and a routine written
with 7 is stored and fires on Sunday like any other. Only the 0 spelling was recognised by the
sentence the Routines page draws and the Bot reads back, so a working weekend routine appeared on
that page as `0 9 * * 7` while its neighbour said "Sundays at 09:00" — the same schedule, described
two ways, with the raw one looking like something had gone wrong. Both spellings now read as Sunday,
and a list that names the day under both of its numbers says it once.

### A tenant package's theme may carry a comment

A package's `theme.css` is checked at start-up against what it is allowed to define: the `:root` and
`.dark` blocks, the approved variables, no imports and no URLs. A CSS comment defines none of those
and was being read as though it did. One above the blocks — the line a hand-written stylesheet opens
with, saying whose brand it is and where the colours came from — was left over once the blocks were
set aside and refused as a second selector; one inside a block was split on the semicolons around it
and refused as a variable name, with the comment quoted back as the name it was not. Because the
package is read while the deployment starts, that was not a warning: the deployment did not come up,
over a comment, saying nothing about comments. Comments are now taken out before the file is read as
definitions, which also closes a comment wedged into the middle of `url(` as a way past the rule
above it.

### Test connection stops reading once it has seen the agent answer

The button that checks an agent before it is registered sends it a real run and reads what comes
back, needing only the opening of the stream to tell an AG-UI agent from a web server that happens to
be reachable. It was reading the whole reply first and applying that limit afterwards, so the check
took as long as the agent's run did. An agent that streams for more than fifteen seconds — a Bot
working through a document, a model answering slowly — was given up on mid-answer and reported as
`The agent started answering and the connection broke`, about a connection that had not broken and an
agent that had answered correctly in its first two events. It now reads the opening it needs, closes
the connection, and answers in the time the agent took to start rather than the time it took to
finish.

### A key pasted with a line break in it is now refused, instead of reported as an unreachable agent

The box that holds an agent's key takes whatever is pasted into it, and what comes off a clipboard is
not always what was on the screen: a long key copied out of a wrapped terminal line brings the wrap
with it, and a hyphen copied out of a document has often been turned into an en dash on the way.
Neither can be sent as an HTTP header — the runtime refuses the value outright — and neither was
being looked at. On Test connection that refusal surfaced as "This server could not reach that
address", with a suggestion about tunnels and firewalls, about an agent that was running perfectly
well and had never been dialled. Stored on the Bot it was quieter and worse: the form said saved, and
every turn that Bot took afterwards failed on a value nothing on screen said anything about. Both
places now check the value before accepting it and say which kind of character is in the way. The
character is named; the key never is.

### A deployment directory pasted with a stray space goes where it says

The desktop setup screen asks where OpenBot should live, enables Start once that box is not blank
after trimming, and then sent the untrimmed string — the same trap the API URL, the gateway URL, the
intelligence key and the model key were taken out of, and this is the one of the five that is a
place on disk rather than a credential. A path copied with the space the selection picked up, or
with the newline a copied line carries, was used whole. A trailing space made a second directory
beside the one everything else means: the tray's Stop and the next launch both ask for the default
path, which has no space in it, so a person was left with a deployment nothing on screen could
reach. A leading space was worse, because a path starting with a space does not start with a
separator — it stopped being absolute, and the deployment was laid out relative to wherever the
window happened to be running from. The path is trimmed at both ends now. Spaces inside it are part
of a directory's name and are left alone.

### The desktop app notices a busy port whichever loopback holds it

The shell refuses to start when something already holds port 3001 or 3010, because otherwise the
readiness check that follows is answered by a server it never started: everything reads green and
none of it is yours. That readiness check asks both loopback addresses on purpose, since a process
binds whichever one its runtime resolved `localhost` to — Node picks `::1`, Bun picks `127.0.0.1` —
so an answer at either counts. The refusal in front of it asked only `127.0.0.1`, which meant a port
held on `::1` alone was reported free and the start went ahead into it. Both addresses are asked
now, so the two agree on what "in use" means and the person is told which port is taken and what
OpenBot wanted it for.

### A request for a secret no longer follows a Bot into tomorrow's conversations

An unanswered ask to take the wheel stops being shown after ten minutes, because control belongs to a
Bot's computer rather than to a conversation. The other prompt on that computer, the masked box a Bot
opens when it needs one value it must not be told, was never given the same treatment: it sat there
indefinitely, so every later conversation with that Bot was flagged as needing a person and showed a
request for a password, captioned with a label written for whoever asked half a day earlier. It now
expires on the same ten-minute window, and stops being answerable at the moment it stops being shown,
so a value typed into a box left open in an old tab is refused rather than sent to a page whose run
has ended. A request inside the window is unchanged, and a person actually holding the wheel is still
never timed out.

### `COMPUTER_BROWSER_IDLE_MS=0` now keeps browsers resident, as it says it does

Zero is the documented way to switch off the sweep that closes a Bot's browser after it has sat
untouched, and the sweep itself reads a timeout of zero as being switched off. The value never got
that far. It was read the way the cap on running browsers is, where zero would close every browser
the moment it opened and so has to be refused, and an operator who typed zero got the thirty-minute
default handed back instead. Their browsers went on being closed, which is a Bot signed out of a site
that only issues session cookies and a cold Chromium on its next turn. Zero is now kept for this one
setting. A blank variable, which is what an unset variable declared in a compose file arrives as, is
still not zero: it means "not set" and takes the default, as do a negative and anything that is not a
number.

### A flag or a family emoji in a channel preview is no longer cut in half

The one line a roster draws is cut to a cap, and the cut walked code points -- right for a plain
emoji, wrong for every emoji built out of more than one. A flag is two regional indicators, a family
is three people joined by zero-width joiners, a thumbs-up with a skin tone is the thumb plus a
modifier, and a keycap is a digit plus a variation selector plus an enclosing mark. Landing the cut
inside any of those left a boxed letter, a dangling joiner or a bare digit in the sidebar, in the
generated channel title, and in the excerpt the titler is shown. The cut is now taken between
grapheme clusters, so what a person sees as one character is kept or dropped whole. Plain text is
cut in exactly the same place as before.

### A scroll with an unusable `deltaY` is refused, rather than scrolling some other distance

`POST /computers/:botId/scroll` and `POST /computers/:botId/human/scroll` accepted any JSON number
as `deltaY`, and `1e999` is a JSON number: it parses to `Infinity`, passes the `typeof` check, and is
turned back into `null` by the hop to the Bot's computer, which reads the field as absent and scrolls
its own default distance. The caller was answered 200 for a scroll it had not asked for. A `deltaY`
that is not a finite number now answers 400 and the page is not touched, the way the timeout on
`exec` and the coordinates behind a person's click already did.

### An MCP call carrying `x-api-key` is stopped the same as one carrying `api-key`

The check that keeps credentials out of MCP tool arguments compared each argument name against a
list, and `api-key` was on it while `x-api-key` was not -- so the spelling that is more obviously a
credential header was the one that went out. `x-` is the conventional prefix for a non-standard
header and says nothing about the value, so it is now dropped before the comparison. The same pass
adds the spellings of names already on the list that were missing from it: `passwd` and `pwd` for
`password`, `auth_token` and `bearer_token` and `session_token` for `token`, `api_secret` and
`secret_key` and `signing_key` for `secret`, and `ssh_key` for `private_key`. Nothing new counts as
a credential: an argument named `x_axis`, `token_count`, `max_tokens` or `secretary` is passed as
before.

### One command to stop what `start.sh` started

Stopping the local stack meant four commands read off the end of a successful start, and the one
easiest to miss was the one that mattered: a Bot's computer is made by the supervisor rather than by
compose, so `docker compose down` left a Chromium running per Bot. `bash scripts/stop.sh` stops the
app, the routine worker, the API server, the compose services and every Bot computer, in that order,
and is safe to rerun. It kills a port holder only once that process has identified itself as
OpenBot, so an unrelated process on 3010 is named and left alone rather than killed. Nothing is
deleted: the database, the Bots' files and their browser profiles are volumes. `--keep-computers`
leaves the browsers signed in.

### The trail says when an identity provider was added, not only when one was taken away

Whoever holds an identity provider decides who can sign in at all, and the audit trail recorded only
half of that. Removing one through the administration screen was written down; registering one was
not, because registration is the sign-in library's own endpoint and nothing this deployment owns ran
on the way through. The event type for it had been declared and never written. Removing a provider
through the library's endpoint rather than the screen was unrecorded for the same reason. Both are
now written where the deployment already stands in front of those routes to check that the person
asking is an administrator, so a provider appearing or disappearing names itself and whoever did it.

### Two workers on one machine can no longer fire the same routine twice

Every process that claims work from the shared queue named itself after its hostname, and the queue
tells two claimants apart by that name alone. Two processes on one machine therefore had the same
name, so the lease meant nothing between them: one whose lease had lapsed was still told the item was
its own, and both went on to dispatch it. A routine fired that way opens two runs and sends the same
scheduled message twice. Nothing stops two workers running on one machine — the worker binds no port,
and `scripts/start.sh` looks for a process it does not start the way `bun run dev` does. The name now
always carries a random suffix, so a second process is a different claimant. It also keeps the
hostname, so a stuck claim still traces back to the machine holding it, and a blank `HOSTNAME` is no
longer read as a name — which had made every replica in a deployment share one.

### The desktop app writes its `.env` readable only by its owner

The desktop `.env` holds `KEY_ENCRYPTION_KEY` and every minted token, and those are now long-lived:
the first start writes them and every later start reads them back. It was created at the default
umask (`0644`), so on a shared macOS or Linux machine another local user could read the vault key off
disk. The file is now narrowed to `0600` after it is written. Windows has no equivalent mode and its
single-user desktop profile is already the boundary, so the change is Unix-only.

### The desktop app stops adding a banner to `.env` on every start

`env::write` keeps the lines it did not write, and its own header comment is one of them, so each
start preserved the previous banner and appended another. A deployment started fifty times had fifty
copies of "Written by OpenBot Desktop" and fifty blank lines stacked above its settings. The banner
is now recognised and replaced rather than kept, and comments somebody else put in the file are left
alone exactly as before.

### Starting the desktop app again keeps the secrets the first start generated

The shell generated a fresh set of secrets every time Start was pressed, including the
`KEY_ENCRYPTION_KEY` that encrypts the credential vault. The database survives a stop, so the second
session of an installed OpenBot met a vault it could no longer read: every stored credential failed
to decrypt, with an error that named an operation rather than a cause. It also handed the server a
`COMPUTER_TOKEN` that no computer created before the restart holds. The secrets an existing `.env`
already carries are now kept, and only generated when there is nothing usable to keep — a value
published in this repository does not count, and neither does a `KEY_ENCRYPTION_KEY` the server would
refuse to start on.

### The desktop app refuses a deployment download that writes outside its own directory

The shell fetches the release tarball and lays it out under the directory it manages. The check that
kept an entry inside that directory compared paths lexically -- `root.join(path).starts_with(root)`
-- and `Path::starts_with` matches components without resolving `..`, so `app/../../elsewhere`
started with the root and still landed outside it. An entry has to begin with a directory a
deployment wants, which `app` does, so the file filter did not stop it either. Every component of a
path inside the tree is now required to be an ordinary name, and the traversal is refused by name.

### A credential pasted with a stray space into the desktop setup screen now works

The setup screen enables its button on `value.trim() !== ""` and then sends the untrimmed string, so
a key copied from a provider's dashboard with the space the selection picked up arrived intact. The
model key was trimmed on the way into `.env`; the API URL, the gateway URL and the intelligence key
entered on the same screen were not, so Compose passed the space through, the provider rejected the
credential, and the failure the person saw named neither the space nor the field. All four are now
trimmed the same way.

### Example LangGraph and Mastra Bots no longer bind an ephemeral port on empty `PORT=`

An empty `PORT=` in compose or `.env` used to become `NaN` for those two example processes, so they listened on a random port while docs still named 4300/4400. They now use the same `listenPort` helper as `agent-bot`: empty is the documented default, and a prefix typo refuses to start.

### An empty app port is the default, not a random one

`APP_PORT=` and `SERVER_PORT=` in a compose file or leftover `.env` used to become `NaN` for the Vite
dev and preview servers, so the UI bound an ephemeral port while the proxy target was `http://localhost:`.
Both empty values now mean the documented defaults (3010 and 3001), and a non-numeric value refuses to start.

### The trail says what started a run, not only whose authority it had

A routine runs as the person who set it up, and a Bot handing work to another Bot runs as the person
who began the conversation. Both are correct, that is whose grants and whose connections are being
used, and both meant an action taken while somebody slept was written into the audit trail as though
they had taken it themselves. Telling the two apart meant correlating timestamps against
`routine_runs` by hand, and there was nothing at all to correlate a hop against.

Every audit row now also names what caused it: a person, a routine, another Bot handing work on, or
the deployment itself. It travels inside the signed run assertion, so a tool call, a hop, a Bot
stopping to ask its person and a stalled stream all say it, and a Bot cannot relabel its own run.
The Audit screen has a **Started by** column and a **Nobody watching** view that answers the
question directly. An unattended run is the one nobody is there to notice going
wrong, which is the reason it is worth being able to find.

The fourth of those exists so the column never overclaims. Two rows have no person behind them at
all: the boundary and isolation rows written at start-up, and the refusal written when a caller
cannot be identified at all. Those say the deployment, not a person, and they stay out of
**Nobody watching**, which asks what ran on somebody's authority rather than what the deployment did
by itself.

Nothing about existing rows changes. Every row already written, and every row a person's own click
writes from now on, reads as a person, because that is what it was.

### The live screen and live channel updates work again, and one request can no longer end the app

The app opened its two WebSockets against its own address, so they travelled through Vite's `/api`
proxy. Vite is run through bun, and under bun that proxy does not carry a WebSocket: neither the
Bot's screen nor live channel updates ever connected, and the browser retried in a loop. Worse, an
upgrade the server answered with an ordinary HTTP response — a 503 when a Bot's computer is not
running, which is exactly when somebody opens the screen — crashed the process that served the app,
taking the server and the worker with it in development. Where Vite serves the app — the dev server
and the desktop's `vite preview` — both sockets now address the server directly, so nothing upgrades
through the proxy and the proxy no longer offers to carry one. In production the server serves the
app itself and answers the upgrade on the same origin, so the sockets stay on the browser's own
host, which is what an ingress terminating TLS on 443 requires and a fixed server port would break.

## 0.0.8

### A desktop shell that installs OpenBot and then becomes it

One window, on macOS, Windows and Linux. From a machine with nothing on it, one click fetches the
deployment for this release, pins every image to the digest the release published, generates the
secrets that are OpenBot's to generate, raises the containers, applies the migrations, installs the
dependencies, starts the host processes, waits until both the API and the app answer, and then shows
OpenBot in the same window. It is not a launcher for a browser tab. Stop takes the stack down, closing
the window hides it to the tray, a second launch hands over the window that already exists, and
quitting stops what starting started. Windows is told what it needs before anything else runs: WSL,
its kernel, virtualisation and administrator rights are each named with the command that fixes them,
because none of them is something OpenBot can fix on somebody's behalf.

### A title or name that is only spaces is refused rather than stored

Sandboxed components, skills, custom servers and the component catalogue each accepted a title, slug
or id made entirely of whitespace, and stored it. What came back was a row nobody could identify and,
in the catalogue's case, entries that were empty strings. Each endpoint now refuses those the way it
refuses a missing field, and the catalogue drops empty entries instead of keeping them.

### A malformed socket message no longer takes the screen down

The live screen and the channel socket both assumed every payload they received was an object of the
shape they expected. Anything else threw inside the handler, which in a browser means the surface
stops updating with nothing on screen to say why. Both check the shape first and ignore what does not
match.

### The worker refuses a bad server URL when it starts, not when it first needs it

`SERVER_INTERNAL_URL` was read as a string and used as one. A value that was not an http or https URL
failed later, inside whichever call happened first, with an error about that call rather than about
the setting. The worker validates its environment up front now and normalises the URL, so a typo stops
it immediately and says which variable is wrong.

### A sandbox template that is not valid JSON is reported as a sandbox error

A malformed template surfaced as a raw parse error from whatever tried to read it. It is a
`SandboxError` now, which is what the caller already handles and what the surface already knows how to
show.

### A duration written in capitals is understood

`durationMs` accepted `30s` and refused `30S`. Units are read case-insensitively now.

### The supervisor refuses a `HostPort` that is not a port

The value went through a bare `parseInt`, so `80abc` became 80 and an out-of-range number was used as
given. Digits and range are checked, and anything else refuses to start rather than binding somewhere
nobody asked for.

### The audit endpoint refuses a bad date or limit instead of guessing

An unparseable `from` or `to`, or a `limit` that was not a whole number, was coerced and the query ran
against whatever came out. All three are parsed strictly now and a bad one answers 400.

### Chat content that does not parse is dropped rather than thrown

One malformed entry in a user message threw and took the whole message with it. The malformed part is
dropped and the rest is delivered.

### The example package is read by a path the host accepts

It was addressed by a URL pathname, which is not a path on Windows. It is read by a real path now.

### The app can be served from a built bundle, and listens on both loopbacks

The app's only start script was `dev`, which runs a Vite dev server. That meant `NODE_ENV=development`
on a freshly installed product: the SDK drew its developer inspector over the top, with hot reloading
and source maps behind it. There is a `serve` script now that builds once and serves the build. Both
it and `dev` hand Vite to Bun directly, because `node_modules/.bin/vite` begins `#!/usr/bin/env node`
and a machine with Bun and no Node exits 127 without saying why. Vite is also told to listen on `::`,
since Node resolves `localhost` to `::1` and Bun to `127.0.0.1`, so binding one of them left whoever
asked for the other looking at nothing.

### A person's Stop is recorded as a stop, not as a failed action

Pressing Stop mid-action aborts the request, and the gateway wrote that outcome beside the decision
row as a failure — the same `computer.action_failed` type it writes when a computer is unreachable or
times out. The row's message already said the action was stopped, but anything counting failures by
type, the natural way to watch for outages, read every Stop as one. A stop now writes its own type,
`computer.action_stopped`: the action did not happen and nothing broke. The audit page already groups
it with the other did-not-happen outcomes, and a policy dry-run skips it the way it skips a failure,
since both sit beside a decision row that is already scored.

### A malformed `DATABASE_URL` is refused without printing the password

`DATABASE_URL` is taken apart before it reaches Bun, and the string most likely to fail that parse is
one with a stray character in the password. The refusal for an unparseable value quoted the whole
string back to name the fault, which wrote the database password into the log line that reported it.
It now names the variable and the shape it expects, the way the other refusals beside it already do,
and never echoes the value.

### Wiping a computer is recorded even if clearing its stored state fails

Resetting a computer destroys the profile first and wrote the audit row last, after two Postgres
deletes. A connection reset, a failover or a statement timeout in either delete threw before the row
was written, so the most destructive button in the product could leave a wiped computer -- every
login gone, no undo -- with nothing on the trail to say who wiped it or when. The row is now written
as soon as the profile is gone, which is the point after which nothing can be put back. A failure in
either delete is still reported to the caller.

### Pressing Stop is recorded as a stop, not as a computer that is not running

The computer transport answered a Stop correctly only when it arrived before the request left. The
caller's signal is handed to `fetch` precisely so a Stop can also land mid-action, and a fetch
aborted that way rejects with an `AbortError`, which fell through to the message for a computer that
cannot be reached. The person was told their own click had failed because the assistant's computer
was not running, and the gateway wrote that sentence into the action's audit row as its failure --
so a deliberate stop read back as an outage. A genuinely unreachable computer and a timeout still
say what they said.

### A component the server refused is no longer drawn anyway

A sandboxed component asks the server at call time whether the Bot may still use it, and a refusal
is recorded so the drawing can be replaced with a card saying so. The renderer looked that refusal
up under `props.toolCall.id`, which is the shape a tool HANDLER is given; a renderer's props carry
the id flat, as `toolCallId`. The lookup key was therefore always undefined, the refusal was never
found, and the component rendered as though it had been allowed -- so revoking a component from a
Bot did not take effect on screen until the five-second grant poll caught up, and a failed decision
request showed nothing at all.

### A component whose name has a stray space is the same component

The catalogue announcement asked whether each component's `name`, `title`, `kind` and `description`
were more than whitespace, and then published the untrimmed strings. A `name` is a component's
identity -- it is what `syncCatalogue` compares against what is already published, what `decide` and
`listForAgent` look up, and what a grant names -- so a build shipping `" weatherPanel "` added a
second catalogue row beside `weatherPanel`: published, ungranted by anybody, and impossible to hold
a Bot back from under the name people use. The four fields are now stored as the strings the guard
approved.

### A password with a `%` in it says so, instead of failing as `URI error`

`DATABASE_URL` is taken apart before it reaches Bun, and each part is percent-decoded. A part
holding a `%` that starts no escape -- `postgres://openbot:100%pure@host:5432/openbot`, which a
generated password produces often enough -- is a string `new URL` accepts and `decodeURIComponent`
rejects, so the server stopped with `URIError: URI error` and named neither the variable nor the
part. It now refuses with the same kind of sentence as every other malformed address: which part is
wrong, and that a literal `%` must be written `%25`.

A correctly encoded password is unaffected.

### An empty Bot `PORT` is unset, so NaN never reaches Bun.serve

`PORT=` on `agent-bot` and `agent-langgraph` used to parse as `NaN` (`??` does not treat empty as absent) and `Bun.serve` bound an ephemeral port while compose still published 4200/4201. A prefix typo (`42o0`) started on 42. Empty now means the shipped default; anything that is not a whole port number refuses to start.

### The server connects to Postgres on Windows, and `localhost` is no longer a coin toss

Two separate faults, both of which stop a deployment reaching its own database and neither of which
says so.

The connection address went to Bun as a URL. Bun reads such a URL's path, the database name, as the
path of a unix socket, ignores the host and the port, and fails to open a socket Windows does not
have (oven-sh/bun#27713). The server could not reach Postgres there at all, while `psql` inside the
container and a plain TCP connection from the same machine both worked, which makes it look like a
network fault rather than a parsing one. The address is now passed in parts, and `DATABASE_URL` is
removed from the environment as it is read, because Bun prefers that variable to the parts it was
handed and would otherwise put the address straight back through the same parser. A URL with no host
or no database is now refused by name instead of connecting somewhere nobody chose.

Separately, Compose published its loopback ports on `127.0.0.1` only. `localhost` resolves to `::1`
and `127.0.0.1` in an order the platform decides, and a client handed `::1` first does not fall back
to the other, so the same configuration worked on one machine and failed on the next for a reason
nothing in the error mentions. Every loopback port is now published on both addresses. Both are
loopback, so nothing became reachable from another host.

### A bad `COMPUTER_MEMORY_BYTES` refuses to start the supervisor, instead of capping a computer at 512 bytes

`COMPUTER_MEMORY_BYTES=512m` used to parse as `512` via `parseInt`, which Docker accepts as a memory
cap Chromium cannot live in. Empty `COMPUTER_MEMORY_BYTES=` is still unset (no cap). A value that is
not a whole number of bytes now exits before any computer is created.

### An IPv6 address in `AGENT_ENDPOINT_ALLOWED_HOSTS` now matches however it is written

The endpoint check compares the list against the address as the URL parser spells it, compressed
and lower-case, while the list kept each IPv6 entry as the operator wrote it. `[0:0:0:0:0:0:0:1]:8443`
was therefore a line that silently never matched, the failure the list's other refusals exist to
prevent. Stripping the brackets on both sides also folded two different names into one, so naming
`[fd00::1:8443]`, an address, admitted `[fd00::1]:8443`, another address on a port, and the other way
round. Bracketed entries are now stored in the parser's spelling, with the port kept as written, and
compared with their brackets on; an entry the parser does not read as an address is refused at boot,
naming the entry, as a URL or a wildcard already was. Names and IPv4 entries are unaffected.

### A Bot's own decline is only recorded against a Bot the caller may reach

A Bot reports that it declined a request through the person's session, and the audit row says
`reportedBy: the Bot itself`. The route wrote that row for any agent id in the path, without asking
whether the caller could reach that Bot, so any signed-in person could put a decline, in any words,
against any coworker, one they cannot see included, and an administrator reading the trail would take
it for something the Bot said. The route now asks the store first, as every other route on a Bot
does, and answers not found for a Bot the caller cannot reach, writing nothing.

### The engine socket the supervisor is given can be pointed somewhere else

Compose mounted `/var/run/docker.sock` into the supervisor as a fixed path. That is correct for
Docker, and for Podman on macOS, where `podman machine` symlinks it to the rootless socket inside the
virtual machine. It is wrong for rootless Podman on Linux, where the path is either absent or, with
`podman-docker` installed, a symlink to `/run/podman/podman.sock`, the rootful socket, which is not
the one running. The supervisor held a dead socket and every attempt to give a Bot a computer failed
with a message about not reaching Docker.

The mount source is now `ENGINE_SOCKET`, defaulting to `/var/run/docker.sock`, so nothing changes
unless it is set. On rootless Podman on Linux, set it to `$XDG_RUNTIME_DIR/podman/podman.sock`.

### A Bot's computer is waited for properly on Podman, and the supervisor can reach the engine there

Two things stopped OpenBot running on Podman, which nothing had tried before.

The supervisor could not reach the engine at all: `The supervisor could not reach Docker`. The socket
is there and the mount is right, but Podman's virtual machine runs SELinux and labels the socket in a
way a container is not allowed to read. The supervisor now declares `label=disable`, which is what
that needs and which changes nothing on Docker.

Then every cold start of a computer raced the first request to it. Readiness was read off the image's
`HEALTHCHECK`, and Podman does not report one: its images are OCI-manifest, the OCI image config has
no healthcheck field, and the instruction is dropped both when Podman builds an image and when it
pulls one that has it. With no health to read, the supervisor fell back to accepting a container that
was merely running, and a running container is not a browser that is answering, so the first request
arrived at a port nothing was listening on and came back as a computer that is not running. The
supervisor now states the healthcheck when it creates a computer instead of inheriting it, so
readiness no longer depends on how the image was built. On Docker the behaviour is unchanged.

## 0.0.7

### The published service images are zstd rather than gzip

An image pull was already a compressed transfer, so this is not compression where there was none; it
is a better algorithm for the same job. `agent-computer` goes from 962 MB to 886 MB on the wire, and
zstd inflates several times faster, which on 2 GB of Chromium is worth more than the 8%. The saving
comes from recompressing the layers that arrived from somebody else's registry, where nearly all of
the bytes are, so the images no longer share layers with a gzip pull of the same base.

This applies to the five `ghcr.io/copilotkit/openbot-<service>` images and not to
`ghcr.io/copilotkit/openbot`. Reading a zstd layer needs a client that supports it, which Podman and
current containerd do; the single image is pulled by deployments running whatever they have, so it
stays gzip.

### A release publishes every service's image, not just the one

`ghcr.io/copilotkit/openbot` was the only image a release produced, so anything running the Compose
stack built `agent-computer`, the supervisor, both Bots and the migration image from source on
every machine. That needs a toolchain and it needs several minutes, most of them Chromium, and it
is the difference between a deployment and a laptop being able to start at all.

Each of those is now published beside it, at `ghcr.io/copilotkit/openbot-<service>`, carrying both
`linux/amd64` and `linux/arm64` so one reference works on a server and on an arm64 laptop. Every
image gets its own build provenance attestation, and `container-images.json` on the release pins a
digest for all of them rather than for one.

Nothing changes for a checkout: unset, `COMPUTER_IMAGE`, `SUPERVISOR_IMAGE`, `BOT_IMAGE`,
`LANGGRAPH_IMAGE` and `SERVER_IMAGE` name local tags and Compose builds them as before. Point them
at published digests and set `IMAGE_PULL_POLICY=missing` to pull instead. `docs/releasing.md` shows
reading the references out of `container-images.json`; `docs/configuration.md` lists the settings.

CI now builds those five Dockerfiles too. Nothing did before, because they are built by
`docker compose up --build`, which only the smoke journey runs and which cannot run in CI, so a
broken one surfaced during a release after the first image had already been pushed.

### A skill can be written in the conversation instead of retyped into a form

A skill is four fields and an instruction a Bot follows, and the instruction is the one that decides
whether the skill works. The only place to write it was a textarea on `/skills`, which meant having
the conversation, getting a good draft in the transcript, and then copying it out and retyping it.
Mostly nobody bothered, which is how a deployment runs for months with no skills in it.

The example package now ships a `skill-creator` skill, granted to `general-assistant`. A Bot holding
it is offered four tools for listing, reading and saving skills; every other Bot is offered none of
them. It interviews you about the skill you want, looks at what already exists before naming it,
rehearses it against one realistic request, and then saves it.

The save is a card, not something that happens quietly. It draws the command, the title, the declared
tools and the whole instruction, and writes nothing until a button is pressed. A skill appears in
everybody's `/` menu with somebody's name on it, and saving is also how an edit is spelled, so an
unattended save could replace a skill somebody is already using.

The tools run in the browser as the signed-in person, over the same `POST /api/plugins/skills` a
person uses, so who may take a slug is answered the same way and the `configuration.changed` audit
row is written the same way.

### Resetting a computer clears the activity pane

Resetting a Bot's computer deletes the browser profile it worked on, but the activity pane beside the
chat went on listing the commands and file operations that ran there. They sat alongside anything the
Bot did afterwards with nothing to tell the two apart, and only reloading the page cleared them. The
pane now forgets a Bot's history when that Bot's computer is reset. Stopping a browser is unchanged:
the profile survives a stop and is meant to resume, so what it did is still true of the machine.

### A person can set standing instructions that every coworker follows

Settings now has a box for standing instructions: one piece of text per person, saved once and
spliced into every built-in coworker's prompt, in every channel, on every run, including the runs a
routine starts overnight. It is the place for what is true of every task rather than of any one of
them, such as how somebody wants to be written to or what their company is and is not to be called.
A coworker's role still decides what it does; these decide how it does it, and the prompt says so,
so an instruction cannot quietly redefine what a coworker is for.

Instructions belong to the person who wrote them. Nobody, administrators included, can read or set
somebody else's, and they are deleted with the account. A coworker running at a remote AG-UI
endpoint is not sent them, since this deployment does not compose that prompt. Nothing is added to
any prompt until somebody writes something, so a deployment where nobody uses this behaves exactly
as before.

This adds migration `0026_user_instructions`, which creates one table.

### A coworker can be made in the conversation, and it starts able to reach nothing

A coworker without an endpoint runs on its role description, which becomes the standing instruction
handed to a model on every turn in every channel it is in. It is the hardest thing anybody is asked
to write cold, so people write a sentence, get a coworker that answers vaguely, and never go back to
the field that decided everything.

The example package now ships a `bot-creator` skill, granted to `general-assistant`, with tools for
listing, reading and saving coworkers. It asks the follow-up your last answer calls for, reads the
roster to say when something already does the job, and can be told to make one like an existing
coworker but for a different job, then go and read what that coworker actually runs on.

The card shows the name, the job, the skills and the entire role description, scrolled rather than
clamped, because that text runs on somebody's behalf. What is made is granted nothing: it can reach
no connector, no tool and no browser until somebody grants it, and a conversation with it says so.

Like the skill tools above, these run in the browser as the signed-in person over the endpoints a
person uses, so who may create a coworker is answered the same way and `bot.created` carries the
actor.

### A conversation has a name of its own

A channel's name was only the names of the Bots in it, so asking one Bot about six unrelated things
gave six rows reading the same thing, told apart by a preview of whatever was said last, which is
usually the tail of an answer and says nothing about the question. A conversation is now named from
its opening exchange, and the roster's second line holds that name instead of the preview, falling
back to the preview until a name exists. A row is never blank and never worse off than before.

Two things a deployment should know. The opening exchange, up to 600 code points, is sent to whatever
`tenantPackage.model` names, which is the same provider the Bots already use, so it is not new egress
but it is sent as housekeeping rather than because somebody asked for it. And the second line now
says what the conversation is about instead of what was last said.

It runs on the work queue rather than as a headless turn, so naming a conversation never takes the
Intelligence thread lock and cannot refuse somebody's own next message with a 409. A deployment with
no model key names nothing and carries on.

### The trail says who a coworker was opened to

Making a coworker public admits every signed-in person to it, and being admitted to a coworker is
being allowed to act as it — with the connectors, the tools and the browser it was granted. It is one
click in the coworker dialog. The `bot.created` and `bot.updated` rows recorded the name, the
endpoint and whether a key was set, and said nothing about this, so an edit that opened a coworker to
the whole deployment was byte-identical on the audit page to one that corrected its title. Both rows
now carry the visibility, on every edit rather than only the edit that moved it, so reading the trail
forward says who could reach each coworker at any point.

### Duplicating a Bot in the box keeps its instructions

A coworker that runs on this deployment's own Bot has no endpoint — it has a prompt, which is the
whole of what makes it that coworker. Duplicate rebuilt every copy from the endpoint alone, found
none, and fell back to the managed Bot with the prompt dropped, so the copy carried the name, the
title, the role and the avatar and none of the instructions. Its entire instruction became the one
sentence of role description, which is the shape behind the compliance answer this repository
already has a note about. The two coworkers the default package ships are both of this kind, and one
of them is a careful do-not-fabricate instruction. A copy now keeps the prompt and stays a Bot in the
box, which also means it can still be granted the right to hand work on — written as a hosted
coworker it could never hold that grant, however the original was set up — and copying one no longer
needs a managed Bot to fall back to.

### Hiding a coworker no longer hides the grants pointing at it

Hiding a coworker is a preference about your own roster — one row per person — and the grants saying
which Bots may hand work to it are a deployment-wide fact an administrator set. The Handoff section
joined the two, so hiding a coworker from your roster took every grant aimed at it off the screen:
the switch was gone, no note said why, and the count above the list quietly dropped by one. Those
grants were still in force, because a hop is decided by the grant and not by anybody's roster, so
the coworker went on being asked while the only screen that could stop it had stopped listing it.
A coworker you have hidden now appears in that list when a grant already points at it, marked as
hidden from your roster, so it can be switched off. One you have hidden with nothing granted to it
stays hidden.

### A tool call that failed no longer reads as one that worked

The audit page draws a row it does not recognise as `Allowed`, which is right for the many rows that
are neither a refusal nor a failure. Two rows that are failures were falling through to it: a
connector tool call this deployment permitted and the vendor did not complete, and a component's
data read that was granted and then broke. Both were drawn in the same muted colour as a call that
went through, and neither appeared under `Did not happen`, so the view an administrator opens to ask
what did not work here was short by exactly the rows they came for. A per-person connector fails on
this path every time somebody's token expires, so this was the most common failure the product has
and the one the trail was quietest about. Both now read as `Did not happen`, and both are in that
saved view. Neither is filed as a refusal: nothing was forbidden on either row.

### A blank agentId on a channel activity says which field was wrong

`POST /api/channels/:id/activity` accepted an `agentId` of only spaces, trimmed it to nothing, then
looked that up and answered `404 Agent not found`. The field was malformed rather than the agent
missing, so the answer sent whoever was integrating to look for a coworker that was never named. It
is now a `400` naming the field, which is what the same endpoint already did for malformed text.

### Audit payloads are redacted by the store as well as by its caller

Redaction of secrets out of audit payloads happened in `recordAuditEvent`, and every caller in the
tree goes through it. The store underneath it is exported, though, and its `insert` wrote whatever it
was handed, so a future direct caller would have written secrets to the audit table in cleartext.
`insert` now redacts too. Redaction is idempotent, so nothing about the existing path changes; this
is the floor under it rather than a fix to it.

### A stray space in NODE_ENV no longer lets the public example key through

A deployment that never changed `KEY_ENCRYPTION_KEY` encrypts its credential vault with the key
printed in `.env.example`, so the server refuses to start with it under `NODE_ENV=production`. That
refusal compared the variable exactly as written, while the other production refusal beside it —
private-host browsing — trimmed first. Both read the same env file, and a trailing space there is
invisible: Docker's `env_file` preserves it and so does every hosting dashboard with a text box. So
`NODE_ENV=production ` tripped one refusal, slipped past the other, and started the deployment on the
public key with only a warning at boot. Both gates now ask the same question the same way.

### A tool result from an MCP server with an empty part no longer crashes the turn

Reading a tool result cast every part to an object and asked for its type. A `null` or missing entry,
which a vendor's MCP server is free to send, threw instead, and the turn that had just called the
tool failed. Such a part is now named `[unknown]`, which is the same naming-rather-than-dropping the
surrounding code already does for parts it does not recognise, so the rest of the result still
reaches the Bot.

## 0.0.6

### Setting up needs one Intelligence credential, not two

`COPILOTKIT_LICENSE_TOKEN` is no longer required. Managed Intelligence derives entitlement from the
project key, so the second credential people were sent to fetch had stopped existing, and startup
was still refusing to boot without it. A deployment now needs `INTELLIGENCE_API_URL`,
`INTELLIGENCE_GATEWAY_WS_URL` and `INTELLIGENCE_API_KEY`. A licence token is still read and still
forwarded to the runtime when set, which is what a self-hosted Intelligence with its own licence
needs.

The Helm chart failed harder than the docs did: it *required* `secrets.licenseToken`, so a
managed-Intelligence install was refused at `helm install` rather than merely misdocumented. That
value is now optional.

### Duplicating a coworker keeps the endpoint it was copied from

Duplicate used to point every copy at this deployment's own managed Bot, whatever the coworker being
copied ran on. Duplicating one you host yourself gave back something that looked identical on every
screen, carried the same name, title and role, and answered from a different process. The copy's
connection tab then said it ran here and stopped showing an endpoint at all, so the swap was
invisible in the one place you would have checked. A copy now runs where its original ran, and the
managed Bot is used only when the coworker being copied had no endpoint of its own, which is the
same fallback that applies when you create one without an endpoint. It does not inherit the
original's key: that is a reference into the vault, and two coworkers sharing one credential would
mean rotating either one's key silently changed the other's, so a copy starts without one. On a
deployment with no managed Bot configured, duplicating a coworker that brought its own endpoint now
works instead of being refused with advice to give it an endpoint it already had.

### Connecting an account survives a vendor that is down

Finishing a connection used to end on a blank server error if the vendor could not be reached at the
moment you were sent back, whether that was a refused connection, a name that would not resolve, or
fifteen seconds of silence. It now ends where every other failed connect already ended: back on
Connected accounts with a note, and nothing stored. Pressing Connect for a vendor this deployment
has not introduced itself to yet behaves the same way, answering 502 rather than a server error, and
that message now covers a vendor that could not be reached as well as one that turned the
registration down.

A connection whose grant cannot be written to the vault ends the same way, rather than on the blank
error it used to give somebody who had just finished consenting.

Because the person is told the same thing whatever went wrong, the server log is now where the
difference lives. Three lines to look for: `oauth-token-endpoint-unreachable` and
`oauth-registration-endpoint-unreachable` name the vendor and the cause, and
`oauth-connection-not-recorded` says a consent completed and could not be kept. A fourth,
`oauth-token-endpoint-unusable`, means the fault is this deployment's catalogue rather than the
vendor.

### A custom MCP server token is sent with the scheme it names

Every token stored against a custom MCP server went out as `Bearer`, whatever the vendor asked for.
A server that forwards the header to an API speaking Basic auth still answers the handshake and the
tool listing, so the Plugins page showed the connector connected and its tools offered, and every
real call came back 401. DataForSEO's hosted server behaves exactly this way.

A token that begins with `Basic ` or `Bearer ` is now sent as written, so paste the credential the
vendor gives you, scheme and all. A bare token is still sent as `Bearer`, so nothing already
working needs to change.

### A conversation is no longer stuck after a tool call went unanswered

A tool that runs in the browser can be torn down while its call is still open, most often because
the tab was closed or reloaded mid-run. The call stayed in the thread with no result, every retry
sent it back up, and the model API refused the whole conversation with `Tool result is missing for
tool call ...`. The next three things the person typed failed identically, and the only way out was
to notice that and start another channel.

A chat turn now drops a tool call nothing is going to answer before the conversation reaches the
model, on a built-in Bot and on a remote one alike. Routines already did this for the history they
seed, and now share the one filter, with a stricter rule than theirs was: a result counts as an
answer only if it arrives before the next thing the person said, matching what the model API
enforces, so a handler that resolves after the person has typed again no longer looks like an
answer. A routine's seeded history that held such a late result used to keep both halves and fail
at the model; it now drops both and runs. A result that sits ahead of its own call, or a second
answer to a call already answered, is dropped as well rather than sent where no provider accepts
it. Ids are never rewritten and the stored thread is untouched, so the transcript still shows what
happened and a call waiting on a resume still gets its result. The same filter also covers a Bot
answering a relayed question, whose seeded conversation kept every tool call and no tool result.

### Reopening a channel no longer hides the end of the last conversation

Opening a channel joins the realtime gateway, and the snapshot the join returns can lag the durable
store. When it did, the last exchange of a finished turn was missing from the transcript on every
reload, with no unread marker or anything else to explain the gap, and the stored copy never got a
chance to replace it because history was only restored into an empty channel.

The stored thread now wins whenever it holds more than the channel does and holds everything the
channel already shows. A message typed while history is still loading is not in the store yet, and
a run still streaming has messages the store has not seen, so neither is rolled back.

### The transcript stays with the question when an answer starts arriving

Sending a message carried it up to the top of the view, correctly, and then the Bot's first token
threw the conversation back to its very first message, with the answer being written several
screens below the fold. It happened on every turn, from wherever the reader happened to be
scrolled, so every answer began with a scroll back down to find it. The transcript now holds the
question in place for the whole turn, and the scroll that puts it there is animated rather than a
jump — unless the reader has asked their system for reduced motion.

### A conversation started from the sidebar is recorded like one started from the home screen

The trail had a `channel.routed` row for every conversation begun in the home composer — the
coworker it went to and why, whether inferred or named with `@` — and nothing at all for one begun
from the sidebar's +, a coworker's card or its profile, which read exactly like a row that failed
to write. Picking a coworker in that To: field is now recorded the same way an `@` is.

### A browser clock that runs ahead no longer hides what a routine said

The roster line and unread dot for a channel are moved by the last report that arrived, and only
ever forwards. A browser whose clock was ahead stamped its report into the future, and then every
report from a correct clock — a routine's reply, a relayed handoff answer, another member's browser
— was dropped without a word until the real time caught up: the reply was in the thread, and the
roster never said so. A reported time is now capped at the server's own clock.

### An empty supervisor PORT is unset, not an ephemeral bind

`PORT=` left blank in compose or a `.env` used to reach `Bun.serve` as `NaN`, so the supervisor
bound a random port while the published mapping still pointed at 4300. Empty now means the default
4300; a non-numeric or out-of-range value refuses to start instead of binding port 30 from a typo
like `30o0`.

### Tool arguments and results are redacted in the audit trail whatever their spelling

The sensitive-key list redacted `tool_result` and `tool_arguments` but not `toolResult` and
`toolArguments`, which is the spelling MCP and computer tool calls use. Those payloads were stored
verbatim in `audit_events.payload`, nested ones included, while every other sensitive key already
carried both spellings. New rows are redacted; rows already written are not rewritten, so a
deployment that has been running MCP or computer tools still holds unredacted arguments and results
in its existing trail.

### An IPv6 address listed in `AGENT_ENDPOINT_ALLOWED_HOSTS` is now actually allowed

A bracketed IPv6 host was normalised one way when the list was read and another way when an endpoint
was checked, so the two could never match: `[::1]:8080` became `::1]:8080` on one side and
`::1:8080` on the other. Registering a Bot at a listed IPv6 address was refused as a private
address anyway. IPv4 was unaffected.

### An empty `PORT` no longer starts the server on a port nobody asked for

`PORT` and `SERVER_PORT` name one number, and either is meant to move the server. A `PORT` that was
declared but empty — a compose file passing a variable the host never set, or `PORT=` left in a
`.env` next to a `SERVER_PORT` that was set — was read as "set to nothing": `SERVER_PORT` was
ignored, the number parsed to `NaN`, and the server came up on an ephemeral port while everything
that polls `SERVER_PORT` reported it had never started. An empty value now counts as unset, the way
every other setting already treats it, and a value that is not a whole port number (`30o1` used to
start the server on port 30) refuses to start instead.

### `TRUSTED_ORIGINS` falls back to the port the app is actually served on

Unset, it fell back to `http://localhost:3000`, while the app is served on 3010 everywhere else in
this repository. `appUrl` reads the first trusted origin, so a deployment that left the variable
blank built OAuth redirects against a port nothing was listening on.

### Coworkers are made in a wizard and managed in a dialog

Creating a coworker is now a three-step wizard — who it is, who may see it, then where it runs,
with **Built in** offered only when the deployment actually has a managed Bot to run it on.
Managing one is a dialog opened from wherever the coworker appears, with sections for its profile
(each field edited in place), what it may reach, its connection, handoff grants, routines, and the
hide/duplicate/delete verbs — usable on a phone, where the old side panel hid most of this. The
panel beside a conversation slims down to who-you-are-talking-to plus two buttons: start a new
channel, or open that dialog.

### Routines live on each coworker

The sidebar's global Routines entry is gone; a coworker's routines are a section of its own dialog,
since a routine is something *it* carries out. The `/routines` page still answers direct links.
Each routine row now wears its state as chips — the channel it posts to, how the last run went, and
either the next run, **Paused**, or **Due** when a firing is waiting on the sweep (which used to
render as "Next 5 hours ago").

### A built-in coworker is no longer asked for credentials it will never need

A coworker running on the deployment's own Bot was nagged for a callback token and shown an
endpoint form. Its connection tab now says what is true — it runs here, nothing to connect, nothing
to authenticate. In the same spirit, the handoff panel explains once when a coworker cannot hand
work on (it runs as its own agent, outside this deployment's loop) instead of offering switches the
server can only refuse; its existing grants stay visible so they can still be revoked.

### A conversation is given a name of its own

A channel was labelled with the names of the Bots in it, so every conversation with the same
coworker read the same on the roster, and the only thing telling two of them apart was a preview of
whatever was said last. That preview is usually the tail of an answer, which says nothing about the
question that prompted it. Once a conversation has an opening exchange, the deployment's own model
is asked for a few words naming what it is about, and the roster draws those words in place of the
preview. A deployment with no model key configured names nothing and looks exactly as it did before.

### A channel stops showing a working indicator once its turn has ended

Sending a message and then opening another channel before the reply arrived left the first channel
showing three bouncing dots on the roster, and they stayed there after the answer had landed and
been drawn into its preview, until the roster was refetched for some unrelated reason. A person's
own turn is reported by the browser, because the server is not told when one begins, and that
reporting was keyed on state belonging to the channel screen: opening another channel replaced the
screen, and the replacement reported the channel it had just opened rather than the one still
working. The report now belongs to the turn instead of to the screen, so the channel that was
running is the channel told when it stops. Opening a channel also no longer announces that it is
idle twice before anything has run in it.

### A hop the boundary refused now names the Bot that was refused

The audit page renders its Bot column from `payload.bot` and nothing else. `agent.handoff_offered`
and `agent.handoff_delivered` were given that key; the four rows either side of them — a hop
refused, a hop retried, and a hop that failed for good — were not, so they showed a dash where the
Bot belongs. Those are the rows somebody actually opens the trail for: a hop that happened is visible
in the transcript anyway, and a refused or lost one is visible nowhere else. All four now name the
asking Bot, exactly as the accepted pair and `agent.escalated` already did.

### A failed tool refresh no longer leaves a connector offering nothing

Refreshing a connector's tools replaced the list with a delete and then an insert, as two separate
statements. Whenever the second did not land — a pod killed mid-refresh, a dropped connection, or a
server answering `tools/list` with the same tool name twice, which the table refuses — the delete had
already committed on its own. The table is shared, so every replica lost that connector's tools at
once, every grant an administrator had made was silently un-offered, and the Bot was told it holds
none of that vendor's tools. Nothing brought them back until somebody read the error on the Plugins
page and pressed Refresh. The two statements are now one, so a bad refresh is recorded and the tools
already held are left alone, which is what the code always claimed to do.

### A rule tried in dry-run now says what it would have refused a Bot's tools

`dry-run` exists so a boundary can be measured against live traffic before it starts refusing
anybody. It worked that way for the browser, and not for connectors: a tool call the rule matched was
recorded only as the call that then went out, so `Blocked` on the audit page — and any query behind
it — answered "this rule would have refused none of them" about calls it would have refused. A rule
about `mcp.server`, `mcp.tool` or `mcp.effect` therefore looked inert, and enforcing it started
refusing Bots with nothing in the trail to have warned anybody. A refused tool call is now recorded
whatever the mode does with it, carrying `carriedOut` so a reader can tell a call this deployment
stopped from one dry-run recorded and let past. Enforcing deployments behave exactly as before.

### A policy dry-run no longer counts a failed action twice, or invents a change it did not make

Testing a boundary against recent history replayed three kinds of audit row, and one of them is a
duplicate: a permitted action that fails is recorded both as the decision that allowed it and as a
separate failure row, so every failed action was scanned and scored twice. Worse, a dry-run policy
carries a refused action out, so a refused action can fail too — and its two rows disagree, the
decision row saying "refused" and the failure row reading as "allowed", so a candidate policy that
refused it identically was reported as a new refusal it never introduced. The replay now scores each
action once, from the row that recorded its decision.

### A message no longer routes to a specialist because a longer word contained a connector's name

When the intent router falls back — it is unreachable, or it declines — and exactly one coworker can
reach a system the message names, the message goes to that coworker. The name was matched as a bare
substring, so "how do I deal with a slacker" matched the **slack** connector and "una jirafa" (a
giraffe) matched **jira**: a message naming neither system was pinned, for the life of the thread,
to a specialist that could not answer it. A connector's name now has to appear on a word boundary,
so a system named on its own still routes and one buried inside another word does not.

### The audit page no longer says "Allowed" about six kinds of refusal

A hop one Bot was not allowed to make, an endpoint this deployment would not dial, a rotation the
vault refused and a sign-in it turned away were all drawn as **Allowed**, in the muted colour every
ordinary row uses, and none of them appeared under **Blocked**. The same for a hop that ran out of
attempts and a question that reached nobody, which are "Did not happen" rather than allowed. The
page recognised six refusal types and the six added since were never added to it. Refusals now read
as refusals, the two saved views are built from the same lists the rows are labelled from, and a
refusal added later is added in one place or in none.

### A conversation deleted while a server was reconnecting no longer lingers on the screen

Announcements between servers travel as Postgres notifications, which reach whoever is subscribed at
the moment they are sent and are never replayed. While a server's subscription was down — a database
restart, a failover, a rolling upgrade — every channel deletion, pin and message announced in that
window was lost, and nothing afterwards asked for it again.

The browser could not notice. Its own connection to the server stayed open throughout, so the
refetch it already does when that connection comes back was never triggered, and the roster went on
showing a conversation that had been deleted until the page was reloaded.

A server now tells the browsers it is holding to refetch when its subscription is re-established.
Nothing to configure, and no change for a deployment whose database connection never drops.

### A Bot can answer with a picture instead of describing one

Ask for a chart and a Bot replied in prose, or handed back a fenced block of HTML for somebody to
read instead of look at. Set `OPENBOT_GENERATIVE_UI=true` and it may answer with an interface it
writes itself, drawn in the transcript. Off unless asked for, and deliberately so: it runs code a
model wrote, so a deployment acquires the capability by choosing it rather than by upgrading.

### The sidebar collapses, and the roster is reachable on a phone

The sidebar could always collapse, but nothing in the app ever drew the trigger. The only
affordance was a 16px transparent rail carrying `tabIndex={-1}`, which the eye could not find and
the keyboard could not reach. Below 768px that same sidebar becomes a sheet whose open state starts
false, so with no trigger the roster was unreachable on a phone, and the roster is how you reach a
channel, Skills, Agents and your own account. There is now a toggle in the header each screen
already draws, with Cmd/Ctrl+B on it, and the collapsed choice survives a reload: the state was
written to a cookie that nothing ever read back. Fifteen screens that previously drew no header bar
gain 40px above their heading, because the toggle has to sit at the pane's edge.

### A button drawn as a link answers the keyboard and announces itself

Six controls navigate rather than submit, so they render a router link through the shared button:
New skill, New agent, the sidebar's new-channel control, two empty-state returns, and the back
button that draws on five routes. Base UI was told each was a native `<button>`, so it wrote
`type="button"` onto an anchor, where it means nothing, and skipped the two things a non-button
needs: the `role="button"` that tells a screen reader what the control is, and Space-key
activation, which a `<button>` gets from the browser and an anchor does not.

### A Bot's answer comes back to the conversation that asked

**This reverses what 0.0.5 shipped.** The 0.0.5 notes below say the asking Bot does not relay text
on the addressed Bot's behalf, and the answer lands in that Bot's own conversation. In practice
that meant reading the answer somewhere you never asked anything, so it is now the other way
around: the addressed Bot works in a scratch conversation nobody is shown, and the asking Bot
relays what came back — attributed by name — into the conversation you are watching. What you read
is the asking Bot's account of the answer rather than the answer verbatim; very long answers are
clipped to keep the relay itself from failing.

### Channels say when a Bot is working in them

A channel whose Bot is mid-turn shows a working indicator on its roster avatar — including turns no
browser started, such as a handoff running on the server or a routine. An open conversation also
picks up turns that arrived while nobody here streamed them, so a relayed answer appears without
leaving and coming back.

### First sign-in gets an onboarding wizard

A new person lands in a short welcome wizard before the app; everyone who signed in before this
upgrade is stamped as already onboarded by the migration and sees nothing.

### Shift+N starts a new chat from anywhere

Bound across the signed-in app, shown under **Settings → Keyboard shortcuts**, and inert while you
are typing in a field. Handoff work is also picked up the moment it is queued rather than at the
next poll, so an answer's round trip no longer pays up to two seconds per leg.

### A Bot's shell can no longer reach the embedded database without a password

In the all-in-one image the cluster was `trust`-auth on loopback, and the Bot's shell runs in the
same container: it could `psql -h 127.0.0.1 -U openbot` with no password and read the audit trail,
the policy store, and the credential vault as the instance owner. The cluster now uses
`scram-sha-256` with a password generated on first init and kept beside the data, handed to the API
over the container environment. The shell has no way to learn it, so the connection is refused. An
external `DATABASE_URL` deployment is unaffected.

### A live screen that ends says so, instead of freezing the last frame

When a Bot's live screen ended — the computer stopped, or the socket failed — the message explaining
why was drawn only by a component the take-the-wheel view does not mount, so the screen sat frozen on
its last frame with nothing said. The reason is now shown where the live screen is.

### A Bot's browser drops the automation flags a person needs gone to sign in

The browser announced itself as automated (`navigator.webdriver`, the enable-automation switch),
which sites like Google refuse even when a real person has taken the wheel. Those flags are now off
at the source — the browser flag, not a script that patches `navigator.webdriver` and leaves the
other tells. A headless build still reports `HeadlessChrome` in its user agent, which only running
headed under a virtual display removes; that heavier change is tracked separately.

### An empty model reply, or a run with no question, no longer ends in silence

Two failures on strict OpenAI-compatible providers (z.ai GLM, Anthropic): a follow-up run that
carried only tool deltas and no human turn was refused outright, and a reply with no text and no tool
call ended the run with nothing on screen. A run with no human turn now carries a neutral
continuation, and an empty reply ends on a visible line rather than in silence. OpenAI, which
tolerated both, is unchanged.

### Embedded PostgreSQL initialises on a platform volume, and says so when it cannot

`EMBEDDED_POSTGRES=on` could not create its cluster on a platform whose persistent volume is an ext4
mount — Railway, and by the same mechanism most others — and it failed differently depending on where
the volume was mounted. Neither of the two paths this repo suggested worked, and the two suggestions
disagreed with each other: `docs/deployment.md` said `/var/lib/postgresql/data`, the `Dockerfile`
comment said `/var/lib/postgresql`.

Mounted at the parent, the mount arrives owned by root, `data` is not in it, and the image's
build-time `chown` is hidden underneath — so `initdb`, which has already dropped to the `postgres`
user, cannot create the directory. `postgres-init` now creates and chowns it first, as root, which is
the only step in a position to. This also fixes the plain
`docker run -v openbot-data:/var/lib/postgresql` case, which relied entirely on that hidden chown.

Mounted directly on the data directory, the mount arrives holding a `lost+found`, and `initdb` will
not initialise into a directory with anything in it. **The documented mount is now the parent,
`/var/lib/postgresql`**, which leaves `data` an ordinary subdirectory — what PostgreSQL's own hint
asks for, and what the `Dockerfile` already said. A volume already mounted at
`/var/lib/postgresql/data` and working — a Docker named volume, which arrives empty rather than with a
`lost+found` — keeps working and needs no change.

**The failure said nothing useful.** `api` waits on `postgres` and `migrate`, so neither started, the
container came up anyway, the platform reported the deploy a success, and the public URL served a
persistent 502 with the real reason visible only in the container log. A data directory that holds no
cluster and is not empty is now refused with a sentence naming the mount to use instead.

Reported by [@jerelvelarde](https://github.com/CopilotKit/OpenBot/issues/269) with the container logs
for both mount paths, which is what made the two failure modes separable.

### Turning on network policies no longer leaves the culler pod open

`networkPolicy.enabled` rendered policies selecting the server and the computers. The culler
CronJob's pod carries `component: culler` and was selected by neither, and a pod no policy selects
keeps the cluster default rather than being denied. So the switch fenced the API and the computers
and left open the one pod that wakes every five minutes carrying the API's whole environment,
`KEY_ENCRYPTION_KEY` and `BETTER_AUTH_SECRET` included, with a token allowed to create, patch and
delete Sandboxes. It has a third policy now, narrower than the other two, and
`networkPolicy.cullerExtraEgress` narrows its database egress separately from `extraEgress`. A
render that leaves any pod unfenced is refused by the chart checks.

### A sign-in a site opens in a new window is shown, and can be clicked

A Bot's browser was bound to the page it launched with, and to nothing the site opened afterwards.
Anything arriving in a new window or tab was invisible on the live screen and unreachable by input,
so the popup sign-ins that a person takes the wheel to complete were exactly the ones they could not
complete. Worse than invisible: a click at the place the popup's button was drawn went to the page
underneath it, so a person trying to finish a sign-in could navigate the page the Bot was working on
without seeing either result.

The browser now follows the window the site opens, and returns to the opener when it closes, which is
what a sign-in popup does when it succeeds. A snapshot taken before the change of page is refused
afterwards with the same "take a new snapshot" it already gives after a navigation, so a stale ref
cannot act on the wrong document.

Nothing to configure.

### Stopping a Bot's computer stops it, and the person watching is told

A computer somebody stopped came back up on its own about a second later, and reset did the same. The
live screen kept a loop asking for the Bot's current page once a second, asking for a page is what
starts a browser, and nothing tore that loop down when the browser it was showing went away. The same
loop kept the browser marked recently used, so a Bot with somebody watching was also immune to the
idle timeout and came straight back after being closed to stay under the cap on running browsers.
Those last two never involved a request at all, so nothing on the stop path could have covered them.

Two smaller failures went with it. A person who reconnected, leaving their old window open, could
have that old window's typing land in the page the new one was watching, with nothing said to either.
And a window closed while the browser was still starting left a screencast and its loop behind for a
connection that had already gone.

The screen is now held per connection rather than per Bot, so closing one only ever ends its own, and
teardown hangs off the browser closing rather than off the two requests that ask for it. A viewer
whose screen ends is sent a message saying why, whether the computer stopped, was reset, or the
screen was taken over by another window.

Nothing to configure, and no change for a deployment where nobody watches a Bot work. **The app does
not yet show that message**: it arrives at the browser and is held in state the live screen does not
read, so a person still sees the last frame until they reopen the screen. That half is tracked
separately in #287.

## 0.0.5

### One Bot can hand work to another, and reach a person when no Bot will do

A Bot asked something it is not the right Bot for can now put the question to one that is. The
addressed Bot answers **as itself, in its own conversation**, with its own tools and its own
knowledge. The asking Bot does not relay text on its behalf, so what you read is the answer that
Bot actually gave rather than another Bot's summary of it. *(Reversed since: see Unreleased — the
answer is now relayed back into the conversation that asked.)* The asking conversation records
that the question was put and to whom. A Bot that judges no other Bot will do can instead reach
the person who asked it.

**No Bot may address any other until an administrator says so.** Which Bot may reach which is an
ordinary grant, made per Bot on that Bot's own screen under **Bots it may ask**, and a Bot with no
grant is told it cannot rather than quietly trying. The pair is directional: that list is who this
Bot may ask, not who may ask it, so letting two Bots ask each other is two switches. A Bot addressed
by a name two Bots answer to is refused and both are named, because picking one would be a guess
about which colleague a person meant.

Two ceilings, because a Bot deciding to ask another Bot is a Bot deciding to spend a run:
`BOT_HANDOFF_MAX_DEPTH` is how many Bots deep a chain may go and defaults to `1`, and **`0` switches
the capability off entirely**: the tool is not offered rather than offered and refused.
`BOT_HANDOFF_MAX_PER_RUN` is how many Bots one run may address and defaults to `3`. The Helm chart
takes the same two as `config.handoff.maxDepth` and `config.handoff.maxPerRun`.

A hop that fails is reported back by the Bot that asked, after its attempts are spent, rather than
leaving the person watching a conversation that never finishes. One rough edge to know about: a hop
that is retried leaves one "asked" line per attempt in the addressed Bot's own transcript, so a hop
that took three attempts reads there as having been asked three times.

No new tables: this uses the work queue that already fires the culler.

### A conversation that used a tool no longer stops answering for good

A channel could reach a state where every turn in it failed and the only thing it said was
`Tool result is missing for tool call call_…`. Not the turn: the conversation. Everything sent
afterwards failed the same way, including a question as ordinary as what two plus two is, and there
was nothing a person could do to it from the screen.

A tool result is matched to the call above it, and a thread read back from the platform does not
always carry the two in that order. Where the result was stored ahead of its own call, this
deployment counted the call answered, sent the history on unchanged, and the model provider rejected
the whole conversation while assembling it. Handing work to another Bot, asking a person, and
calling a connector's tool could each leave a thread in that shape.

A result now only answers a call it follows. One that arrives early is moved to sit after its call,
keeping what it actually said, and a result whose call is nowhere in the thread is dropped. Affected
conversations start answering again on their own; there is nothing to run and nothing to reset.

### The framework Bot answers on 5.6-tier models, and can be told how hard to think

Pointing `BOT_MODEL` at a `gpt-5.6-*` model gave a Bot that started, reported healthy, and then said
nothing: every run was a RUN_STARTED and a RUN_FINISHED with no text between them. Those models are
run on the Responses API, which streams content blocks where chat completions streams a string, and
the run read only the string — so every delta was dropped on the floor. Both shapes are read now.
Nothing changes for a deployment on 5.5 or on Anthropic or Google.

`BOT_REASONING_EFFORT` sets how hard a reasoning model thinks: `none`, `minimal`, `low`, `medium`,
`high`, `xhigh` or `max`. Unset, the model keeps its provider's default. A value the API does not
have, or one set where it cannot be sent — a provider that is not OpenAI, or a model not on the
Responses API — stops the Bot at startup with a message naming what to change, rather than starting
with a setting that goes nowhere.

### A Bot can be asked to do something on a schedule

"Every weekday at nine, post the standup notes here" is now something a Bot can be asked rather than
something somebody has to remember. A routine created this way runs under its own creator's grants —
it can do exactly what they could do in chat, and nothing more — and its reply lands in the channel as
an ordinary Bot message: it lights the unread dot the same way any other message does, and it appears
in the transcript rather than anywhere separate. A routine that fails posts one message about its
first failure and, after ten in a row, switches itself off with a final one rather than failing
forever unnoticed.

The deployment gains two tables, via migration `0021`.

**This needs a new process.** A worker fires due routines by calling this deployment's own API server,
and a deployment that never starts one schedules nothing — the routine sits on the Routines page with
a next run time like any other, and nothing on the screen says a worker is missing. `WORKER_SHARED_SECRET`
is the credential the worker presents; a deployment without it configured refuses every handoff rather
than accepting one it cannot attribute. `scripts/start.sh` runs the worker locally; the Helm chart
turns it on with `routines.enabled` and takes the secret as `secrets.workerSharedSecret`. No new port
is opened for any of this — the worker only ever calls out to the server it already trusts.

### Turn screenshots are swept in every deployment, not one

A page a Bot opens is photographed and kept in `computer_page_frame`, so a conversation read back
later shows what it was looking at. The reaper for those rows had one caller: the idle-computer
culler, which refuses to run unless each Bot has its own computer and is scheduled only by the Helm
chart's CronJob, which exists only when `computers.mode` is `sandbox`. On Compose, on the all-in-one
image, and on the chart's own default of `shared`, nothing ever called it. One browsing Bot over
ninety days is several hundred megabytes of rows that nothing was ever going to remove.

The sweep now runs on the server, on the same hourly timer that removes old audit rows, and does not
wait for a retention policy to be configured: a month of screenshots is what the store already meant
to keep. It also removes them in batches, because one statement over that much data held its locks
for seventeen seconds.

Deployments using `computers.mode: sandbox` are unaffected in what they keep. The culler no longer
purges frames, because the server does it there too and one owner is better than two.

**On upgrade, the first sweep removes the backlog.** A deployment that has been keeping every
screenshot since it was installed will lose the ones older than a month, about a minute after the
server starts. That is the window the store has always documented and the one sandbox deployments
have been enforcing, but it has never been applied anywhere else, so it is worth knowing before the
upgrade rather than after. It is drained in batches, forty thousand rows an hour, rather than in one
statement.

### A channel a Bot has spoken in unseen shows a dot

The sidebar marks a channel when a Bot has said something since you last had it open: a dot beside
the preview, the name a touch heavier. Opening the channel clears it, your own messages never set
it, and the channel you are looking at never shows it. The marker is yours alone — per member, on
the membership row like the pin — so one person reading does not clear anybody else's dot.

The deployment gains one nullable column, via migration `0019`.

### The API can reach Intelligence and sign-in when a NetworkPolicy is on

`networkPolicy.enabled` wrote a rule for the API server that named DNS, the database and the Bots'
computers, and nothing on 443. On a cluster that enforces policy the server could therefore reach
neither CopilotKit Intelligence, nor an identity provider, nor a Bot: nobody could sign in and no
conversation ran. Two of the five shipped `ci/` targets turn the policy on, and on GKE enforcement is
the default and cannot be switched off.

Nothing said so. The pod passed every probe and stayed Ready, because `/health` answers from a
literal, so the first evidence was a timeout to a hostname that read as the internet being down.

The API now reaches HTTP and HTTPS everywhere outside the cluster's private ranges, in every
`computers.mode` rather than only `sandbox`, cut by the same exception list the computers' own policy
uses. It still cannot address another pod, a node, or a cloud metadata endpoint.

`mode: sandbox` had been working only because a rule meant for the Kubernetes API server carried no
destination and so permitted everything. That rule now covers the API server alone, and
`networkPolicy.kubernetesApiCidr` narrows it to your cluster's service range; left empty it stays as
it was, because a chart cannot know that range.

### Taking the wheel stops the Bot's shell, not just its clicks

While a person held the wheel the Bot was refused on the page, and not in the shell. `/exec` and a
workspace write went through, so a Bot could keep running commands and rewriting its `/workspace`
underneath somebody who had taken the browser at a login wall. The guard existed and covered
navigation and the four page actions; the shell arrived later and was never wired to it.

Every acting path now asks the same question in one place, so the property the documentation states
is the property the computer has. Reading is deliberately not acting: `/files/read` and
`/files/list` still answer while a person drives, because a Bot that has just been stopped still has
to be able to say what it was doing.

Nothing to configure. A Bot that acts during a takeover gets the refusal it already got for a click,
and the trail records the attempt and the failure the same way.

### A computer that was suspended once suspends again

Scale-to-zero worked once per Bot. A computer suspended, resumed, used and then left alone again was
offered for suspension on every sweep after that and never suspended, and stayed awake until the next
day. Nothing reported it, because a sweep that offers work and suspends nothing looks exactly like a
fleet that is busy.

The queue keys a suspension on the Bot id and keeps the finished row so that a late offer of the same
key collides with it rather than running the work twice. Both are right. What was wrong is that the
finished row was kept for a day, which is the window the other half of the sweep needs: a suspension
that keeps failing is held back that long before anything tries it again. One number could not be
both, so there are now two, and a finished suspension is kept for the idle window instead. That is
the same clock the offer runs on, so a Bot cannot come back round as idle until its row has gone.

Nothing to configure, and the sweep already runs on a schedule. A deployment where each Bot has its
own computer stops paying for browsers that were used once.

### A Bot's egress proxy is reachable on Kubernetes, or the install is refused

The chart named no egress variable anywhere, so a Helm deployment read the per-Bot proxy settings
nowhere and every Bot went out directly. They were always settable through `computers.extraEnv`,
which reaches the computer in both the shared and the sandbox arrangement, but nothing in the chart
or its README said so, and a setting whose whole purpose is to give a security team a per-Bot
address is not one to leave undocumented.

The other half is that setting it was not enough. A computer is allowed 80 and 443 to public
addresses and nothing else, which is almost no proxies: they sit on a private address, or on 3128 or
8080. So a proxy the network policy provably blocks is now refused at `helm install`, naming
`networkPolicy.computerExtraEgress`, rather than found later as a Bot that fails on every page.
Nothing changes for a deployment that sets no proxy, or one that already opened a path to it.

### A finished turn shows the page it opened, not the one open now

Reopening a conversation made every past turn fetch the screen as it is now, so an answer about
Hacker News from an hour ago sat under a picture of whatever the Bot had open since.

A page is now photographed where it is opened. The server takes the frame the moment a navigation
succeeds and keeps it in `computer_page_frame` under the computer and the address, which is the one
moment the screen is certainly showing the page that was asked for. Reopening the conversation shows
that frame rather than the live screen, and a turn with nothing kept names the page instead of
drawing the wrong one.

The surface used to capture it itself once the turn went quiet, and that is a race it cannot win: a
reopened turn and one that has just finished are indistinguishable from inside the component, the
same computer is driven by other conversations in between, and a resumed computer starts blank. It
filed pictures of pages the turn never opened, or none at all. It only reads now.

**Redeploy the computers with the server.** A screenshot only says which page it is of on an
`agent-computer` built after that field was added, and this is what decides whether a frame is kept.
Where each Bot has a computer of its own there is nobody to race with, so an old computer's picture is
accepted and the feature works through a rollout. On ONE SHARED COMPUTER it cannot be: another Bot's
navigation lands between the navigation and the picture, and a frame that cannot be told apart from
theirs is refused. So a shared-computer deployment that updates the server and not the computer keeps
no frames until it does, and says so in the server log each time rather than leaving somebody to
wonder.

Two things followed from making a past turn a record. Its placeholder is decided by the turn being
over rather than by whether a live frame happens to be in hand, because a tile that was live a moment
ago keeps its last screenshot and used to fall through to "Waiting for the assistant's screen…" and
wait there for ever. And opening one full size shows that same kept frame, with no live stream and no
wheel: zooming a past turn used to mount the socket and offer Take control, so the one gesture for
looking closer at what a turn did replaced it with whatever the Bot has open now.

### A conversation keeps the browsing that produced its answers

Every turn in which a Bot used a tool was disappearing from the transcript on reload. The sentence
the Bot wrote stayed; the browsing that produced it did not, the inline screen went with it, and the
footer said some messages could not be read.

The history store writes a tool call as `{id, name, args}`. AG-UI describes
`{id, type: "function", function: {name, arguments}}`. The reader validated against the second,
treated the first as damage from an interrupted run, and dropped it. It is not damage: it is how
every tool call is stored, so what looked like a guard against one bad turn was deleting all of the
real ones. Observed on a live thread where every browsing turn was counted unreadable and every one
of them was well formed in the store's own dialect.

The two spellings are now read as the same thing. The check stays for turns that really are
malformed, and a mixed or unrecognised array is still refused rather than half-translated, because a
reader that rewrites what it does not recognise is worse than one that refuses it.

### Run this on Kubernetes

A Helm chart under `charts/openbot`, Bots and all, and the fixes that installing it for real turned
up. Proven on a real EKS cluster: five workloads, replicas across two nodes, EBS volumes bound, and a
Bot opening a real page from inside AWS with the decision in the audit trail.

One chart, five targets: EKS with a shared browser, EKS with a computer for each Bot, GKE, AKS and
somebody's own cluster, with nothing but values between them. There is no cloud branching in any template. Every place the clouds genuinely differ is a
value whose default is what a plain self-hosted cluster does: the cluster's own default StorageClass,
no RuntimeClass, a plain Kubernetes Secret, an Ingress. Identity is one `serviceAccount.annotations`
map, which is all IRSA, Workload Identity and AKS workload identity are. Secrets are a plain Secret
by default and an ExternalSecret against any backend when asked, so Secrets Manager, Secret Manager
and Key Vault are a values block rather than three code paths. Gateway API is supported beside
Ingress rather than instead of it. `charts/openbot/ci` holds a values file per target.

Two replicas by default, because horizontal is the point and one replica hides every bug that is
not. A bad install is refused at `helm install`, naming the value to change, rather than discovered
in a crash loop: no database or two of them, nobody who could sign in, nobody who would be an
administrator, a key of the wrong shape, both routers enabled, or a browser asked for inside more
than one replica.

**A Bot's computer is not in an API pod.** The image runs one beside the API so that a single
container works on its own, and `EMBEDDED_COMPUTER=off` turns it off. A replica must not carry a
browser: it is a few hundred megabytes holding one Bot's logins, so scaling the API would scale
those with it.

**Migrations no longer need a development tool.** `bun x drizzle-kit migrate` cannot run in the
shipped image at all. The CLI reads a TypeScript config, which needs the esbuild that
`bun install --production` correctly leaves out, so it printed "Reading config file", exited 1 and
said nothing else. `EMBEDDED_POSTGRES=on` was therefore starting a container whose database was
never migrated, and the first symptom was the API reporting that `users` does not exist.
`server/scripts/migrate.ts` uses the migrator inside `drizzle-orm`, which is a runtime dependency
already, and keeps the same journal, so a database migrated by either tool is migrated.

**A computer for each Bot, suspended when idle.** `computers.mode: sandbox` gives every Bot its own
browser as a `Sandbox` from `kubernetes-sigs/agent-sandbox`, which is built for this workload: an
isolated, stateful, singleton pod with a stable identity and persistent storage. Suspending is one
field, and it keeps the volumes, so a computer comes back with its logins rather than signed out of
everything. `shared` stays the default and needs nothing installed in the cluster.

**The NetworkPolicy would have fenced the API off from its own work.** Its egress named DNS and the
bundled database and nothing else, so on a cluster that enforces policy the API could not have
reached a Bot's computer or, with a managed database, the database. Both are allowed now, and turning
the policy on with an external database and no rule for it is refused rather than shipped. Worth
knowing either way: EKS runs its CNI with `--enable-network-policy=false`, so a policy there installs,
looks right, and does nothing at all.

**A cluster with no controller is refused at install.** `computers.mode: sandbox` needs the
agent-sandbox CRD, and without it the install succeeds, every pod is healthy, and the deployment
looks finished until the first Bot asks for a browser. The chart reads the cluster and refuses,
naming the one command that fixes it.

**What decides a computer is idle is the audit trail, not the browser.** Asking the browser would
wake it, so every computer anything asked about would come back up and the bill would never fall.

**Durable work, claimed by whichever replica gets there first.** `work_items` plus
`select ... for update skip locked` and a lease: no coordinator, no leader election, and a replica
added is throughput added. The idle-computer culler is its first user; scheduled routines and
hand-offs between Bots are the other two, which is why it is written once rather than three times
slightly differently. A CronJob runs the sweep, because a timer in the API fires in every replica and
suspending a browser somebody just started using is not something to do five times.

**Which run of a computer this is, across a suspend.** A resumed browser counts snapshot
generations from one again, so a ref the model still holds from before the suspend would match a row
nothing has overwritten and the boundary would decide about an element on a page that no longer
exists. The first answer here used the node and the pod address, and resuming a real computer
disproved it: a suspended sandbox is very often rescheduled onto the same node and handed the same
address back, so both were identical across a suspend and resume and the check would have said "same
run" for the exact case it exists to catch. It reads the `Ready` condition's transition time instead,
which moves every time a computer starts serving again.

**Which run of a computer this is, on more than one replica.** `sessionOf` answered from a map in
the process that started the computer, which is right until there are two: the replica that took a
snapshot is usually not the one handling the click, and the second had nothing to answer with. An
unknown session means "no opinion" and skips the generation check, so on exactly the deployment
shape it was written for, the check that stops a ref from a replaced computer resolving against a
live one was silently absent. It now asks the supervisor when it does not know, by listing rather
than by ensuring, so asking never starts a computer that had stopped.

### A routing trail says why a message was not routed, not only that it was not

Every untagged message writes a `channel.routed` row, and that row carried `fallback: true` for two
completely different situations: the router answering honestly that no specialist was a confident
match, which is the feature working, and the router not answering at all, which is an endpoint that is
down. Both read identically, so a deployment whose router had stopped working looked like one whose
messages were simply hard to route.

That is not hypothetical. The intent router spent an unknown period 404'ing on every deployment that
set `OPENAI_BASE_URL`, because a `/v1` was appended to a URL that already had one. It was fixed in
0.0.3, whose own note says untagged messages "silently stopped being routed and nothing said why".

The row now carries `undecided`, naming the cause: `unreachable`, `unparsed`, `off-roster`,
`unconfident`, or `one-candidate` — and `null` when the router did decide. Named values rather than a
sentence, because the useful question is how often, and a count needs something to group by.

Two smaller corrections came with it. A message routed to the only coworker that can reach the system
it names kept that as its reason and threw the cause away, so a router that had been down for a week
produced rows reading like reach-based routing working as intended; the cause now survives that path.
And an answer containing no JSON at all — a model replying in prose — was recorded as the router
naming a coworker off the roster, which sends whoever reads it to look at their roster rather than at
the model. It is now reported as unparsed, which is what it is.

Nothing changes about where a message goes. Every routing decision is the same decision it was.

### Notion joins the connector catalogue

Notion is now a governed MCP connector, reached through Notion's own hosted server on the
catalogue's default transport, as the person asking — the same grant, policy and audit machinery
Google Drive already runs through. Unlike Drive, it ships both read and write tools from the start;
the writing ones are named in the catalogue, and an advertised tool absent from that list classifies
as a read — so reconciling the write-tool names against what Notion's hosted server actually calls
them, on the first Refresh tools, is required, not cosmetic. A tool the server never advertised at
all still classifies as a write, same as any other connector.

There is no client to register: this deployment introduces itself to Notion on first connect. That
shortens setup but does not finish it — unlike Drive, whose tool list is this codebase's own code,
Notion's tool list is an answer from Notion's hosted server, so a deployment has recorded none of it
until Refresh tools has run at least once; and, like every other connector, a Bot gets nothing until
its tools are granted to it. Setup is enable at `/admin/plugins/notion`, connect an account at
`/settings/connected-accounts`, refresh tools, then grant — a bulk **Grant tools…** dialog on
`/admin/plugins/notion` grants a batch of tools to a batch of Bots in one pass, one grant and one
audit row per Bot per tool. No migration.

### Refresh tokens rotate in place, and replicas take turns spending them

A vendor that rotates refresh tokens invalidates the one it just handed out, so two replicas racing
to use a stale token would have the loser refused, or worse: a rotating vendor's reuse detection can
read that as a stolen token and revoke the whole connection. Every plugin call that mints an access
token now locks the credential's vault row for the length of the exchange, so a second replica waits
rather than races, and the rotated token is written back in the same transaction that held the lock.
Nothing to configure; a connection just stops going stale under concurrent traffic.

### An MCP token is spent only by its own server, and only at the address it was given

Pointing a server at a credential is the one place this deployment takes a reference to a stored
secret rather than the secret itself. Everywhere else, the value was typed into the same request that
stores it: a Bot's key is minted from what an administrator pasted and the id it gets is nobody's to
choose. So this is the one field where which secret and which address could be made to disagree, and
the add settles the disagreement by spending the credential: the tool refresh runs before the call
returns and sends what it decrypts to the URL from that same request.

Two ways they could disagree, and both are now refused. A server could be pointed at any `mcp`
credential in the vault, including one minted for a different vendor, so a token given to one server
was deliverable to another. And re-adding a server with a different URL rewrote the address while
keeping the credential, so the same token could be sent somewhere else entirely with no
cross-server trick at all: the token really did belong to that server, and only the address moved.

The second is why the first was not enough on its own. A credential now has to belong to the server
it is attached to, and a server that already holds one cannot be re-added at a different address.
Correcting a title or retrying an interrupted add sends the same URL and is unaffected. A server
holding no credential can still be re-addressed, because there is nothing to misdirect. Moving a
server that does hold one means removing it and adding it again with the token the new address is
meant to have, which is the honest description of what has happened anyway.

This matters more than "an administrator could misconfigure something". A stored credential cannot
be read back by anybody, by design: the credentials screen answers that a credential exists and
never what it is. These two shapes were the way around that, so a deployment where somebody has
used them should treat the credentials involved as disclosed and rotate them.

A token also stops outliving the server it was minted for. Re-adding a server without naming a
credential used to clear the pointer while leaving the credential live, and removing a server retires
its token by reading it off that pointer, so a cleared one meant the token survived its server and
could be attached to a freshly created one at any address, where there was no longer a stored address
to compare against. Three ordinary acts in a row and the binding above stopped meaning anything. The
pointer now survives a re-add that names none, removal therefore finds and retires it, and a retired
credential is refused rather than quietly attached to fail on its next call.

Curated servers keep working as they did. Their URL comes from the catalogue rather than the
request, and a per-instance hostname is matched against the vendor's own anchored pattern before
anything is stored, so re-adding one cannot point it at an address of the caller's choosing.

### A configured egress proxy reaches the browser that uses it

`EGRESS_PROXY_DEFAULT` and `EGRESS_PROXY_<BOT>` were documented as the way to give a Bot a stable
outbound address, and Compose passed neither to anything. `docker-compose.yml` named no egress
variable and had no `env_file`, so the shared computer resolved every Bot to no proxy and went out
directly, and under the supervisor the same emptiness meant there was nothing to forward into the
computers it creates.

The failure was silent, which for a setting whose purpose is to give a security team a per-Bot
address for network rules is the worst of the available failures. The stack started, the browser
left by the host, and the Computers screen reported "Leaves directly" because it was reading the
same empty environment.

They now live in `egress.env`, which both the computer and the supervisor are given. A file rather
than more `environment:` entries because `EGRESS_PROXY_<BOT>` is derived from a Bot's id and there
is no fixed set of names to list; a file of its own rather than `.env` because that one holds the
deployment's secrets and the container running a browser and a Bot's shell is deliberately not
given them. It is optional, so a deployment with no proxy is unchanged, and gitignored, because a
proxy URL can carry a password.

**Move these two out of `.env` and into `egress.env`.** In `.env` they reach no process.

### Screens without a conversation stop polling for a Bot that does not exist

Every surface asks which components its Bot holds, and asks again every few seconds so a revoked
grant leaves an open conversation quickly. The Bot it asked about was whichever one the surface
declared — and on a screen with no conversation at all, that was the placeholder id the routing
holder falls back to, which no package registers and the server answers 404 for. An admin page left
open polled a guaranteed miss every five seconds, indefinitely.

Nothing looked wrong. The screen rendered, because an absent grant list and an empty one draw the
same. The cost was the noise: a request log where the same 404 repeats forever is one where the 404
that matters is invisible.

The grant queries now wait for a surface to declare a real Bot, and simply do not run while the
placeholder holds. Conversation surfaces — the Bot page, channels — declare one and are unchanged.

### A rule can be tested against history before it is saved

A boundary was written blind: an administrator typed a CEL rule, saved it, and learned what it
actually matches from the refusals it produced in production. The trail already records every judged
computer action with the same facts the gateway judged it on, so the question "what would this rule
have done" had an answer nobody could ask.

The Boundaries page now has **Test first** beside **Add rule**. The candidate — the current policy
plus the drafted rule — is replayed over recent recorded actions, and the reply names each one it
would have decided differently and the rule that would have decided it. Nothing is saved and nothing
is decided; no audit row is written, because no action was permitted or refused.

Replay, not simulation: the context is rebuilt from the audit row exactly as the gateway built it at
decision time, through the same helpers, so a rule behaves here as it will behave live. The scan is
bounded and biased to recency, and the reply says how many rows it covered.

### A browser refusal names the element again

Every browser context carries a neutral all-empty `mcp` object, so a rule naming `mcp.effect`
evaluates to false instead of throwing. The refusal copy keyed on that object being present rather
than on its contents, so every live browser refusal took the tool-call branch and read
":  on  is blocked" — two empty strings where the element and the page belonged. The tests passed,
because their contexts omitted the field the gateway always attaches.

The branch now keys on the server and tool being named, which a real tool call always has. A refused
click reads "“Submit order” on shop.example is blocked by the rule ..." again, which is what the Bot
relays to the person asking.

### Knowledge searches instead of guessing

A package can say which of its skills each coworker gets, and the fintech example gives Knowledge the
four document skills it ships.

Knowledge is one of three coworkers in the box, described as answering company questions and citing
sources. The skills that would let it do that were seeded attached to nobody, so every clone started
with them paired to no Bot: the per-run narrowing that skills exist for was switched off until
somebody opened the Skills page and made the pairing by hand, in each deployment, again after each
new connector. The pairing belongs with the package, which wrote both files and knows which coworker
it meant them for.

THIS GRANTS NOTHING, which is what makes it safe to seed. A skill is an instruction; what a Bot may
call is its grants, and the offer each run is the intersection of the two. A skill naming a tool its
Bot does not hold loads nothing. Seeding an MCP grant would be the opposite, because those reach a
person's own account, so those stay an administrator's decision and are untouched here.

A redeploy takes back only what the package gave. Grants it made carry `tenant-package`, and a grant
an administrator made through the Skills page keeps their name and survives, because a deploy quietly
undoing a deliberate decision is the kind of change nobody traces back to the deploy that caused it.
A coworker naming a skill its package does not ship is refused at load rather than dropped, the same
as a channel naming an agent that is not there: a typo that silently attaches nothing looks exactly
like working.

### A Bot's computer is no longer on the same network as the database

Compose declared no networks, so every service shared one and reached the others by service name.
One of those services is the container a Bot's shell runs in, and another is PostgreSQL, whose
username and password are in the same file. A shell reaches whatever its container reaches, so a Bot
could open `postgres:5432` and authenticate: the audit trail, the policy store and the agent tables,
from the one container whose job is to run what a Bot asks for. The role Compose creates is the
instance owner, so the trail's append-only trigger was no defence either, being something its owner
can drop.

PostgreSQL and `migrate`, the only service that reaches it by name, are now on a `data` network of
their own. Everything else stays where it was. Nothing changes for a deployment that runs the API
server on the host, which reaches the database through the published port and never used the shared
network for it. **A deployment that runs the server inside Compose has to join that service to both
networks**, which is the one place the two are meant to meet.

The published port is now on loopback, as every other port in that file already was. Taking the
database off the Bots' network removes the name, not the address: a container's default gateway is
the host, and a port published on every interface answers there. From inside the computer container,
the gateway on `5432` accepted a connection and began authenticating as `openbot` on `openbot`, with
the password in the same file. **A deployment that reached the database from another machine over
this port has to reach it another way**, which is what publishing it on every interface was doing.

This does not reach back in time. A deployment that has been running with the two on one network
should assume a Bot could have read or written the database, and look at the trail with that in
mind.

### A credential in an MCP server address is refused in the query and the fragment too

Refusing `https://user:token@vendor.example/mcp` closed the userinfo spelling of a credential in the
address and left the two obvious ones open. `?token=`, `?api_key=` and their neighbours were still
accepted, and the address is stored and named in the trail exactly as given: audit redaction keys on
the field name, `url` is not a sensitive one, so the secret was written to `mcp_servers` and to an
append-only audit row in clear text. That is the same disclosure the userinfo rule exists to prevent,
one character away.

A parameter whose name reads as a credential is now refused, in the query string and in the fragment,
and the refusal points at the token field without repeating what was typed. The name is read rather
than matched against a list, so `?auth_token=`, `?x-api-key=` and `?X-Amz-Signature=` are refused
alongside `?token=`: a rule that only catches the spellings somebody thought of reads as a guard
while behaving like a gap. The test is on the parameter name rather than on the presence of a query,
because vendors route and version with parameters and a floor that refused every one of them would
be one an operator works around instead of with. `https://mcp.example.com/mcp?workspace=acme&version=2`
is unaffected, and so is an ordinary fragment. A credential written into the *path* is still
accepted: it is indistinguishable from a route, and at least one hosted provider addresses servers
that way. **A deployment where somebody has put a credential in an address should treat it as
disclosed and rotate it**, for the same reason as before: the audit row cannot be deleted.

`metadata.goog` is refused too. It is Google's own short name for the metadata server, published
beside `metadata.google.internal`, and it carries a dot and none of the suffixes this check lists, so
it read as an ordinary vendor name. The long spelling was only ever refused incidentally, by the
`.internal` rule. Both are now named, so the address this check was written for is refused on purpose
rather than by luck.

### A curated MCP server is pointed at its own kind of credential too

Adding a server by URL was made to check which credential it is being pointed at. Adding one from the
catalogue, the other half of the same screen, took the same field from the same request and stored it
unread, so a credential of any kind could be attached to a curated server and spent by the refresh
that runs before the add returns.

Worth being plain about the reach, because it is narrower than the path beside it. The column is a
foreign key, so an id naming nothing was already refused by the database, and the one entry in the
catalogue is reached with each person's own Google account, whose OAuth client is registered through
its own call and sent to an address pinned in code. Nothing could be delivered to an address a caller
chose. What was reachable was a credential of the wrong kind being accepted and spent on behalf of
somebody who never agreed to it, and a malformed id arriving as a database error rather than as a
refusal.

The rule now comes from the entry: a server the deployment holds one token for takes that token, and
a server answered as the person asking takes no credential when it is added, because its client
arrives through the call that mints it. Both add paths ask the same question in the same words, so a
credential that does not exist and one of the wrong kind are still refused identically and the
endpoint cannot be used to ask which ids are real. Adding a curated server the way the admin screen
does is unchanged.

Adding a curated server that is already there no longer clears the credential it points at. The
column holds the OAuth client that registering one put there, and re-adding the server to change an
instance host said nothing about that client, but cleared it anyway: the credential row was left
behind with nothing pointing at it and nothing to revoke it, and everybody who had connected their
account was told the deployment has no client registered. A re-add that names no credential now
leaves the one that is there alone.

### Name the private addresses an agent may live at

Refusing `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS` in production closed a hole and took something with
it: bring your own agent is a headline capability, a company's own agent legitimately lives at an
internal address, and the only way to reach one was to lift the floor for everything. Telling people
to set that flag is exactly the advice that made it dangerous.

`AGENT_ENDPOINT_ALLOWED_HOSTS` names addresses instead. A comma-separated list of hosts, each
optionally with a port: `agents.internal` covers any port on that host, `10.0.0.42:9000` pins that
one. A deployment sets this and leaves the floor where it is.

It is narrow on purpose:

- **Agent endpoints only.** Browsing is not widened. A page can steer a Bot somewhere; an operator
  naming an address they run is a different act from a Bot following a link to it.
- **Exact matching.** No wildcards and no suffixes. A list written with a `*`, or written as URLs, is
  refused at startup with the entry named, rather than quietly never matching.
- **The never-allowed addresses stay never-allowed.** Cloud metadata is refused before the private
  rule is reached, so naming it changes nothing.
- **Every hop, not just the first.** A named address is reachable wherever it appears and an unnamed
  one is refused wherever it appears, so a redirect is not a way around registration.

Unset means none, which is what every deployment has today.

### A custom MCP server can only be pointed at its own token

Adding an MCP server by URL takes a credential id alongside the address, and the add is what spends
it: the tool refresh that runs before the call returns decrypts whatever that id names and sends it
to the address in the same request. Nothing checked which credential it was, so an administrator
could name any row in the vault, including one person's connector token, and have that person's
token delivered in clear text to an address of the administrator's choosing, before any Bot or grant
was involved. The credentials screen lists every row's id and, for a connector token, the person it
belongs to, so choosing one was a single read.

A custom server now has to be pointed at a credential of its own kind, the deployment's token for
that server. A person's connector token and the deployment's OAuth client are both refused, for the
same reason `POST /api/admin/credentials` already refuses to create either by hand: spending one
here uses a credential on behalf of somebody who never agreed to it. A credential that does not
exist is refused in the same words as one of the wrong kind, so the endpoint cannot be used to ask
which ids are real.

The field is unchanged for the case it exists for, and nothing changes for a server added through
the admin screen, which mints a token and points at the one it just made. If a deployment has a
custom server pointing at a credential of another kind, adding it again will now be refused, and the
answer is to give the server its own token.

### A failed action is recorded the same way it was decided

An action the policy allowed and the computer then failed is recorded twice, once for the decision
and once for the outcome, so the trail can tell an action that happened from one that was permitted
and did not. The second row was leaving out the command and the key that the first one carried.

A shell command that failed part-way therefore said a Bot had run something without saying what, in
the row somebody reading an incident reaches for first. The same omission picked the wrong element
branch, so that row also claimed the command had been looked for in the page snapshot and not found
— a page element a shell call never had. A failed file write kept its path throughout and is
unchanged.

Both rows now carry the same subject. Nothing about the boundary moves: the policy decided on a
complete context before and after, and no action is permitted that was not permitted before.

### Upgrading

**A deployment that sets `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=true` with `NODE_ENV=production` no
longer starts.** Remove the line and it starts again. Nothing else needs changing, and a deployment
that never set it is unaffected.

The switch lets a Bot reach addresses inside the deployment's own network — `10.0.0.5`,
`192.168.1.1`, `127.0.0.1:5432`, a link-local address — and it does that in two places, not one:
browsing, and the endpoint a Bot may be registered against. It exists for a laptop, where the
services a Bot is asked to look at are the ones running beside it.

The reason this is a refusal rather than a warning is how a deployment came to have it. `.env.example`
shipped the line on, and copying that file is the ordinary way an environment gets filled in, so the
path to a hosted deployment reaching its own network was not forgetting to set something, it was
inheriting something. It now ships commented out, which means a laptop that wants the old behaviour
uncomments it and everything else arrives without it. Under any other `NODE_ENV` the switch works
exactly as before, with a warning at boot saying it does not travel.

**The one-container image shipped with the switch on, and no longer does.** It set both
`AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=true` and `NODE_ENV=production`, so the image really did run
with private-host browsing enabled. Two things that worked there stop: a Bot browsing a private
address such as an intranet page, and registering a coworker at a private endpoint like
`http://10.0.0.20:8000/ag-ui`. Because the image bakes in `NODE_ENV=production`, there is no
override — a deployment that needs either of those wants the compose setup or its own image rather
than the all-in-one. The image continues to start, and everything else in it is unchanged.

The cloud metadata addresses — `169.254.169.254`, `metadata.google.internal`, and the IPv6 and
NAT64 spellings of them — were refused whatever this switch said, before and after. That floor has
not moved. What changed is that it is no longer the only thing left standing in a production
deployment that copied the example.

### The supervisor answers on loopback, not on every address the host has

The supervisor's port was published without an interface in front of it, so it bound every address
the machine had and answered anything that could route to it. This is the service that holds the
Docker socket, so reaching it is root on the host by way of four verbs, and `SUPERVISOR_TOKEN` is a
shared secret rather than a network boundary. The documentation already said not to expose it
outside the deployment network; the compose file did.

It is now published on `127.0.0.1`, like the computer's own port and the two Bots'. If you reach the
supervisor from another machine, that stops working and it was the thing worth stopping: put the
caller on the host, or run the server inside the compose network, where it reaches the supervisor as
`supervisor:4300` and never uses the published mapping at all. `SUPERVISOR_PORT` still chooses the
host port.

Nothing changes for a default deployment. `scripts/start.sh` already reached it on `localhost`.

### An agent's address is checked where it ends up, not only where it starts

`checkAgentEndpoint` decides whether this deployment will dial an address, and the request was then
handed to a fetch that followed redirects. The checked address and the dialled address were the same
address only while nobody redirected. An agent answering `307 Location: http://169.254.169.254/` put
the server on its own cloud metadata endpoint, on every run rather than once.

Every hop is now checked before it is followed, capped at three. Redirects are still followed,
because a deployment that puts its agent behind one has done nothing wrong, and each destination has
to be somewhere registering it directly would have been allowed to reach. The stored address is
checked before it is dialled too, which is the one address a check reading only `Location` headers
never looked at.

A hop that leaves the host the request was authorised for arrives with nothing that proves who we
are. The customer's key was given to us for their host, and this deployment's signed run assertion
names the Bot and the person and can spend their grants, so both stop at that boundary and do not
come back if the chain returns. A scheme upgrade to the same host and port keeps them.

Refusals are now on the audit trail as `agent.dial_refused`, with the address and the reason. A
refused run already told the person what happened; nothing told the deployment, and an agent that
has quietly started redirecting somewhere it should not is worth being able to count.

### A connector says which of its granted tools it no longer offers

A grant names `serverId/toolName`, and a Bot is told about a tool only when the grant and the vendor's
current tool list agree — so a grant on a tool the vendor has stopped listing reaches no model. That
is a property of what the vendor advertises today rather than of the grant, and nothing said it was
happening: the plugins page built its grant list from the advertised tools, so such a grant appeared
nowhere at all. The one screen an administrator reads to answer "what may this Bot do" was quietly
leaving some of the answer out.

A connector's page now has a "Held but not offered" section listing them, with how many Bots hold
each, and a refresh that leaves any behind writes an audit row naming the refs and the Bots. The
grants themselves are untouched: a tool the vendor starts listing again is offered again, and revoking
stays a decision somebody makes rather than a side effect of a vendor's bad afternoon.

Nothing changes for a connector whose grants all match its tool list, which is the normal case — the
section is not drawn and no row is written.

### Opening a new chat no longer logs a server error

A thread id is minted before the thread exists — the platform creates it on the first run — so reading
history on a brand-new conversation asks about a thread nothing has heard of yet. The platform answered
404, the runtime reported that as `500 Failed to fetch thread messages`, and every new chat left one in
the log with a stack trace behind it. Nothing was visibly broken, because the browser only reads a
history it got a 200 for; what was missing was any way to tell a thread that does not exist yet from a
history store that is down.

A thread the platform does not have now reads as having no messages. A 404 and only a 404: a 500 stays
a 500, because an outage answered with an empty history would tell the browser the conversation is gone
and invite somebody to start it over.

### Reconnecting a live screen no longer stops the screen you just reconnected

A Bot's screen allows one viewer, and opening a second `/stream` replaces the first. The replaced
socket is left open, because it belongs to a client that may still be using it, so on an ordinary
reconnect, where the browser opens the new connection before dropping the old one, the old socket
closed after the new one was already casting. Closing it stopped the session's viewer without asking
whether the closing socket was the one casting, so it stopped the replacement.

Both halves were silent. The screen stopped updating, and anything typed afterwards was dropped
without a word, because the input path looks for a viewer before it looks for anything it can report.

A close now stops casting only when the socket closing is the one that was casting.

### A sidebar channel row can be pinned or deleted

Right-click on a channel in the sidebar and a menu opens with two entries: Pin channel and Delete
channel.

Pin is held per member rather than per channel, so pinning one holds it at the top of your own
roster — newest first among pinned channels — and leaves every other member's roster unaffected.

Delete is confirmed in a dialog first, and it is soft. The channel disappears from every member's
roster and from a direct fetch of it, while the row, its transcript, and its Intelligence thread all
survive. That disappearance is live, not just on next load: every member's open tabs drop the row as
the delete lands, and a tab parked on the channel itself is sent home. The deletion is audited as its
own `channel.deleted` row. A channel the deployment package defines is refused, with the reason
named. Recovery today is clearing `channels.deleted_at` in the database directly; there is no restore
control in the product.

The deployment gains two nullable columns, via migration `0016`.

### An MCP server address that points inside the deployment is refused in three more spellings

Adding an MCP server by URL is checked before the address is stored, because that form is otherwise a
way to point the deployment at its own network. The check compared the literal hostname, and three
spellings of an address it means to refuse were getting through.

A trailing dot is the root-anchored form of the same name and reaches the same place, but it changed
the string enough that every rule missed it, so `https://localhost./`, `https://printer.local./` and
`https://metadata.google.internal./` were all accepted. `kubernetes.default.svc`, which is how a
service is addressed from inside a cluster, carries dots and none of the listed suffixes, so it read
as an ordinary vendor name.

The third is worth acting on rather than just noting. A credential typed into the address itself,
`https://user:token@vendor.example/mcp`, was accepted, and the address is stored and named in the
trail as given. Audit redaction works on field names and `url` is not one of the sensitive ones, so
the token was written to `mcp_servers` and to an audit row in clear text. The trail is append-only by
design, so that row cannot be deleted afterwards: **a deployment where somebody has done this should
treat that credential as disclosed and rotate it.** The address field now refuses a credential and
points at the token field instead.

A deployment that reaches its MCP servers by ordinary vendor hostnames sees no difference.

### One unreadable turn no longer takes a whole conversation down

Restoring a thread cast whatever the history store held straight to messages and handed it to the
transcript. A turn stored in a different shape — a tool call written `{id, name, args}` rather than
AG-UI's `{id, type: "function", function: …}`, which interrupted runs have produced — reached a
renderer that read `toolCall.function.arguments` and threw, so a single bad turn made the whole
conversation unopenable rather than that one message unreadable.

Each stored turn is now parsed against the schema AG-UI ships, and one that does not parse is left
out instead of being drawn. Checked where history enters the app rather than in one renderer, so
every surface that reads a transcript is covered by the same check.

**A turn that is left out is said out loud.** The conversation shows a line above it naming how many
earlier messages could not be read, because a record people read back must not have a hole in it that
nothing accounts for — a turn that silently disappears reads as one that was never sent. Multimodal
content and every well-formed tool call are unaffected, and a history that cannot be read at all
still opens the composer rather than blocking it.

### Refreshing no longer flashes white before the theme arrives

A person with the dark theme selected saw a white frame on every reload. The stored preference was
read early enough, but it was applied one paint too late: the browser had already drawn a frame
against the light palette by the time the app got to it. The document now decides its theme before
anything is drawn.

The browser was also drawing its own surfaces — scrollbars, form controls, the overscroll area —
light under a dark app, for the whole session rather than for a frame. Both themes now declare which
one they are, so those match too.

No configuration changes and nothing is stored differently; a deployment that was already on the
light theme sees no difference at all.

### `start.sh` refuses a port that answers but is not OpenBot

The startup checks asked whether a port answered, and treated that as proof the port belonged to this
stack. Those are not the same claim. Any single-page app serves its index.html for every path it does
not recognise, so an unrelated dashboard on a default port answers `200` to `/api/capabilities` as
readily as this server does.

The cost was not a wrong answer, it was a wrong answer three stages later. `require_free_or_ours`
reported "already up", so the server was never started; `wait_for` then printed a green
"server ready"; and the run failed at stage 3 inside `json.loads`, parsing that stranger's HTML. The
error names `char 0`, which reads like an empty response rather than a `<`, so the visible symptom
pointed nowhere near the port.

Each surface is now asked for something only it can produce: a `licenseStatus` field for the server,
its own `<title>` for the app, `/health` for the compose services. When a check gives up it says
whether the process failed to start or the port belongs to something else.

The root cause was in `.env.example`, and is fixed there too. The server reads `PORT`, this script
reads `SERVER_PORT`, `docs/configuration.md` documents `SERVER_PORT` as the setting, and only `PORT`
shipped. Moving the server by editing that one line left the script still looking at 3001. Both names
are now present, next to each other, saying they have to agree.

**A run may now stop where it used to continue.** That is the point: it stops at the port that is
wrong, naming it, rather than several steps later on a parse error.

### `docker compose up -d` configures the same stack `scripts/start.sh` does

`SUPERVISOR_TOKEN` and `COMPUTER_TOKEN` defaulted to the empty string in `docker-compose.yml`, so
which stack you got depended on how you brought it up. `scripts/start.sh` resolves both to their
`openbot-dev-*` defaults and exports them before calling compose. A plain `docker compose up -d` —
which this project's own shutdown notes tell you to use — passed an empty string instead.

`agent-computer` refuses to start without one, so that half failed loudly. The supervisor half was
the quiet one: the server kept the token it started with while the supervisor held an empty string,
and every call between them was refused at the door.

Both now carry the same defaults `start.sh` applies, as `COMPUTER_IMAGE` already did two lines down.
A value set in `.env` still wins, and a deployment should set one.

## 0.0.4

### A click citing a ref this deployment cannot resolve is refused

A Bot acts on a page by citing a ref from a snapshot, and the server turns that ref back into the
element before the boundary judges it. When the lookup failed, the action went ahead anyway with the
element half of the decision left empty — so a rule like "never click anything named submit" was not
declining to match, it was never shown the element, the shipped default permitted, and the click
landed on whatever that ref points at now.

The computer's own staleness check does not cover this. It compares a citation against its own
counter, so it catches the cases where the two disagree; the case that bites is the one where the
computer is content and only this deployment is out of step, which is what restarting a computer
under a stored snapshot leaves behind. The same click on the same button under the same policy was
refused before a redeploy and carried out after it.

A citation this server holds a snapshot for and cannot resolve is now refused, and the person is told
to take a fresh snapshot. Actions that name no element — scrolling, a page-level keypress, a shell
call, a file read — are untouched, and a computer this deployment holds no snapshot for still has its
citation forwarded, because there it is the only party that can answer. The refusal is raised after
the decision row is written, so an action somebody tried to take still appears on the trail.

**A deployment may see refusals it did not see before.** That is the point: those are the actions that
were being carried out without the boundary seeing what they touched. A Bot that meets one takes a
fresh snapshot and continues.

### A package ships its skills, so tool selection works on a clone

Tool selection narrows a Bot's tools to the ones its matching skills declare, and a deployment starts
with no skills at all. There was no `skills.yaml`, nothing seeded any, and nothing ever created one
— so on every fresh clone there was nothing to match against and the narrowing never switched on.
Left to a screen it would have stayed that way until somebody sat down and mapped tools to skills by
hand, in each deployment, again after each new connector.

A tenant package may now carry `skills.yaml`. Each skill has a slug, a title, a summary, its
instructions, and the `serverId/toolName` refs it needs. They are seeded on boot as deployment
skills, everybody sees them in the `/` menu, and connecting a connector is the only step left.

`skills.yaml` is optional, so every existing package loads unchanged and ships no skills. A package
may declare tools for a connector nobody has added: an unknown ref sits inert, because the offer is
still intersected with the Bot's grants. Naming a tool in a package grants nothing, exactly as
before.

A skill somebody wrote in the deployment keeps its name. If a package ships a slug a person already
took, theirs stands, the package loses that one, and the deployment starts — a name is not worth
refusing to boot over.

The example package ships four: `/find-a-document`, `/whats-changed`, `/who-owns-this` and
`/check-a-claim`.

### The tools a skill needs can be picked where the skill is written

A package's skills arrive with their tools declared. A skill somebody writes here could not: the
`tools` field existed on the save endpoint and on no screen, so a skill written in the product declared
nothing, and the only way to change that was to call the API by hand. Writing or editing a skill now
lists the tools of every connected server, grouped by server, with the ones that change something
marked.

Picking a tool here is not granting it. The offer is still intersected with what the Bot was granted,
so a skill naming a tool its Bot does not hold selects the skill and loads nothing — which is why
anybody may write a skill while connecting a server stays an administrator's decision. The screen says
so, next to the choice.

A tool the skill names that no connected server offers is shown too, under its own heading, rather
than left out. A package ships skills declaring tools for connectors nobody has added yet, and a
skill outlives the server it was written against, so a screen that drew only what matched was
stating part of the declaration as though it were all of it.

## 0.0.3

### A Bot is offered the tools its message needs, not every tool it holds

A model chooses the right tool reliably out of about ten and unreliably out of thirty, and it fails
quietly: it calls a plausible neighbour, or calls nothing and answers from what it already knew. Two
connectors is enough to cross that line, so a Bot holding more than twelve tools is now offered, for
each run, the tools of the skills that match the message.

Skills already declare the tools they need. That declaration is now what the offer is built from:
the deployment asks its own model which skills a message needs, and the Bot gets those skills' tools
plus every granted tool no skill has claimed. Nothing here can widen a Bot: the offer is intersected
with the grants, so naming a tool in a skill still grants nobody anything.

Nothing changes for a deployment that has not declared tools on any skill, or whose Bots hold twelve
tools or fewer. Those Bots are built exactly as before, with no extra model call.

There is a new audit event, `mcp.tools_discovered`, written before the run. It says how many tools
were offered out of how many granted, and why: the skills chosen, or that nothing was declared, or
that the choice could not be made. It answers "why did it call that", and the harder question, "why
did it not call anything at all" — which until now left no trace.

### The intent router works again behind a gateway

`OPENAI_BASE_URL` is documented ending in `/v1`, and the router appended `/v1/chat/completions` to
it, so every call went to `/v1/v1/chat/completions` and 404'd. The router reads a failure as "not
sure" and falls back to the default coworker, so on any deployment that set the variable — a
gateway, a proxy, a self-hosted model, which is the only reason to set it — untagged messages
silently stopped being routed and nothing said why. The version segment is now added only when the
configured URL does not already carry one.

## 0.0.2

### Upgrading

`AGENT_TOOL_TOKEN` is generated for you on a laptop. `scripts/start.sh` mints one and writes it to
`.env`, the way it already did for `MANAGED_AGENT_TOKEN`. Without it no Bot could call a tool back
through the deployment, which is the correct default for a deployment and made every MCP tool dead
on arrival on a fresh clone. A value already set is kept, and `.env.example` still ships it empty,
so a deployment not using `start.sh` is unchanged and still fails closed.

`start.sh` also stops skipping work for services that are already answering. A Bot container is now
handed to `docker compose` on every run and the server is restarted when this run minted a secret,
because answering says a process is alive and not that it still agrees with the deployment. The cost
is that a run which rebuilds an image recreates the Bot containers, about five seconds; `supervisor`
already behaved this way.

Two configurations now refuse to start:

- A provider configured with no `INITIAL_ADMIN_EMAILS`. Set it to at least one address.
- No provider at all and no `OPENBOT_SINGLE_USER=true`. Configure a provider, or set that to say you
  meant a deployment where every visitor is one administrator. This no longer depends on `NODE_ENV`,
  which is unset by default and so let exactly the dangerous case through. A deployment already
  running open needs the line added before it will start again.

Registering an OpenID Connect provider needs every host in its discovery document in
`TRUSTED_ORIGINS`, not only the issuer. Better Auth 1.7 checks each endpoint it finds, so a Google
issuer also needs `oauth2.googleapis.com` and `openidconnect.googleapis.com`. Registration is
refused with the untrusted host named.

A Bot id may now contain only letters, digits, hyphen and underscore, and must start with a letter or
digit. The same rule container and volume names have always followed. A deployment whose
`COMPUTER_BOT_ID` breaks it refuses to start and says so, rather than answering 400 to everything.

`AUDIT_RETENTION_DAYS` is new and unset, which keeps the audit trail forever, as before. Set it to a
whole number of days to have old rows removed.

The local document index and the old connector tables are dropped by migration. `documents`,
`chunks`, `document_acls` and the four connector-bookkeeping tables are removed and their rows go
with them; this cannot be rolled back. A deployment that had been syncing into the local index loses
that copy, which is the point: answering now goes through a live system's own search.

**An MCP server pointed at a credential that no longer exists loses the pointer.** `mcp_servers`
now names its credential with a real foreign key, where the column was `text` against a `uuid`
primary key with nothing checking it — so a deployment is allowed to be holding a pointer to a vault
row that was deleted underneath it, and the screens read as though the server were still configured.
The migration clears those before adding the key, because it cannot add it otherwise. If this
happens, that connector correctly reports having no credential and an administrator registers it
again; nothing else is affected, and a deployment with no such pointer sees nothing.

**The old Google Drive connector is gone, and it is not the new one renamed.** It configured a
service account with domain impersonation and had the worker sync documents into a local pgvector
index guarded by our own ACL rows, so every person got the same answer computed from what one
credential could see, and revoking somebody's access left a cached copy of their documents behind.
`/admin/connectors` and its two screens, the connector catalogue and admin service, the sync
persistence and the worker's connector runner have all been removed. A deployment that was syncing
this way stops syncing and should enable the new connector at `/admin/plugins/google-drive`, where
each person connects their own account.

`knowledge.yaml` is still parsed and still refused when malformed, because it is part of the
deployment-package contract. Its `sources:` are now read by nothing.
`MANAGED_AGENT_AG_UI_URL` is no longer required to start. The one-container image does not carry a
Bot, so requiring it registered the shipped Risk Analyst against a host that was not there and every
conversation with it failed. Leave it unset for that image. A laptop `scripts/start.sh` still points
it at `agent-langgraph`. A URL with no `MANAGED_AGENT_TOKEN` still refuses to start; a leftover
token with no URL is ignored.

A `.env` copied from an older `.env.example` still has `MANAGED_AGENT_AG_UI_URL=http://localhost:4201/ag-ui`.
Unset it before `docker run --env-file .env`, or the coworker comes back.
The built-in Bot refuses to start without `OPENAI_API_KEY`. It used to start, report healthy, and
then fail every conversation, so a missing key looked like a working deployment. The LangGraph Bot
already refused the same way.

Sessions survive and nobody signs in again.

### Changed

- **This deployment does not search documents itself.** A Bot answers from a live system by calling
  that system's own search as the person asking, so the vendor decides what they may see and there is
  no second copy of anybody's documents here to keep in step, to secure, or to leave behind when
  somebody is removed. The local index that was being filled — `documents`, `chunks` and
  `document_acls` — and the connector that filled it have both been dropped. Retrieval over
  a copy of a customer's corpus is not a thing OpenBot does.

### Added
- **A skill can say which tools it needs.** `POST /api/plugins/skills` takes a `tools` list of
  `serverId/toolName` references, stored against the skill and returned with it. This is the unit
  tool retrieval will select over: a model picks a skill from its summary, and the skill says
  what to load. **It grants nothing.** A skill naming a tool a Bot was never granted still cannot
  call it, which is what keeps writing a skill open to anybody rather than to administrators
  only. A reference naming no tool this deployment has seen is refused when the skill is saved,
  so a typo is an error where it was written. Leaving the field out of a save leaves whatever was
  declared before, so nothing that predates it clears a declaration; sending an empty list is how
  a skill stops asking. Nothing consumes these yet — selection is the next piece, and until it
  lands a deployment behaves exactly as before.
- **A message with no `@` goes to the coworker it is for.** Typing without naming anyone used to
  reach the default coworker; to get a specialist you had to `@` them. Now an untagged message is
  routed to the coworker whose purpose matches it, chosen against each coworker's own description by
  the deployment's own model, before the channel is pinned. It is named, not silent: the channel
  header is the coworker it went to, and a `channel.routed` row records the choice, the reason, and
  the candidates it chose between (never the message itself). `@` still wins as an explicit override
  and skips routing entirely. If the router is uncertain or unreachable, it falls back to the same
  default the composer always used, and says so, rather than misroute or drop.

- **A Bot can answer from Google Drive, as the person asking.** Ask a Bot a question whose answer is
  in a document and it answers from the live file rather than from an index, citing a link that opens
  it. A Bot granted these tools reads Drive on the asker's own grant, so two people asking the same
  question get the answers their own accounts can see, and neither sees the other's documents.
  Read-only: the scope requested is `drive.readonly`, so a write is refused by Google before this
  deployment has to. Nothing is cached — the refresh token is stored and an access token is minted
  per call, so revoking access at Google takes effect on the next one rather than when a cache
  expires.

  Setting it up takes two people and neither can do the other's half. An administrator registers a
  Google Cloud OAuth client and enables the connector at `/admin/plugins/google-drive`; each person
  then connects their own account, and there is deliberately no endpoint for an administrator to
  connect one on somebody's behalf. The redirect URI has to match what is registered character for
  character, and the connector page states the exact string to paste, because a mismatch fails at
  Google with a message that never mentions OpenBot. See
  [docs/plugins/google-drive.md](docs/plugins/google-drive.md) for the whole setup and for what each
  failure means.

  **Disconnecting is not built yet.** The account page says so and points at Google's own third-party
  access settings, which is what withdraws it today.
- **Each tool a connector offers has its own screen**, at `/admin/plugins/<connector>/tools/<tool>`,
  with a switch per Bot. The connector page previously drew a button per Bot inside every tool row,
  which is a control per Bot per tool stacked in one list, and grew without bound as Bots were added.
- **Connected accounts**, at `/settings/connected-accounts`. What a Bot may read as you, and the
  scope the vendor actually granted rather than the one that was asked for.
- **A tool result that found nothing says so.** An empty result used to reach the model as an empty
  string, which reads as "the tool had nothing to say" rather than "there is nothing there" — and a
  model closes that gap from memory, which for a knowledge connector is the failure worth preventing.
- **The shipped Knowledge Bot answers from the tools it has.** Its instructions in
  `examples/fintech` told it to say no source was connected, which was honest when none could be:
  the connector this replaces had been removed and nothing had taken its place. With a connector
  granted it became the opposite of honest — the Bot called a tool, was handed a file listing, and
  said it had no access anyway. It now reports what its tools return, says so plainly when it has no
  tool or a tool reports a problem, and does neither of the two things worth forbidding: answering
  from its own memory as though it came from a source, or claiming to lack access to something a tool
  has just returned. A deployment with its own tenant package is unaffected.
- **`mcp.call_failed`.** A call this deployment permitted and the vendor did not complete now leaves
  a row of its own, carrying the vendor's own sentence. `mcp.call_succeeded` was written before the
  network call rather than after, so a call that died at the vendor recorded success and the Admin
  page agreed with it.
- **Releases are cut by a workflow, not by hand.** `Create release PR` bumps the version and promotes
  `## Unreleased` to a numbered section; merging the pull request it opens is what publishes. Merging
  builds and pushes one image to `ghcr.io/copilotkit/openbot`, signs a build provenance attestation
  for its digest, tags the commit and creates the GitHub Release with `container-images.json` so a
  deployment can name an exact digest rather than a tag somebody could move. See
  [docs/releasing.md](docs/releasing.md).
- **CI now runs the thing it ships.** Two checks were added. `migrations` refuses a schema change
  with no migration written for it, and a snapshot that has drifted from the schema. `image` builds
  the container, boots it with embedded PostgreSQL, and fails if it does not answer or if a
  supervised service is respawning. A single `verify` check covers every job, so branch protection
  needs one entry. The same checks run again against the release commit when a release is published,
  so they gate the release rather than the proposal for one.
- **Sign in with Google, Microsoft or Okta.** Any one of them turns sign-in on; configure several
  and the sign-in screen offers each, on matching buttons carrying each provider's own mark.
  `INITIAL_ADMIN_EMAILS` says who is an administrator. It is required whenever a provider is
  configured, because nothing else grants the role, and it is now a floor rather than a one-off:
  an address it names is made an administrator at every sign-in, so adding somebody to the list
  works even after they have already signed in.
- **SAML and OpenID Connect, registered while running.** `/admin/identity-providers` takes the
  metadata a company's identity team supplies and registers their own IdP. Somebody then types their
  email address on the sign-in screen and the domain decides which provider they are sent to, so a
  company mid-merger can run two. Registering, changing or removing one is administrator-only, which
  the upstream plugin does not require: it guards those routes with a session, and anybody who could
  reach them could register a provider for a domain and mint themselves colleagues.
- **A People screen.** `/admin/people` lists everybody who has signed in, with the provider they came
  through and when they were last here, and lets an administrator promote, demote, or remove
  somebody. Removing ends the session they are using and stops the next sign-in, keyed on the
  address so signing in again through the provider does not quietly create a new account. Every
  change is on the audit trail. Somebody named in `INITIAL_ADMIN_EMAILS` cannot be demoted or
  removed here, and nobody can do either to themselves.
- **One container that runs the whole thing.** The root `Dockerfile` builds an image carrying the
  app, the API, a Bot computer, and optionally PostgreSQL, supervised together. Point `DATABASE_URL`
  at a database you already run and the built-in one never starts; leave it unset and the container
  is self-contained. See [docs/deployment.md](docs/deployment.md) for the measured minimum sizes and
  the platforms it has been run on.
- **Bots can run commands.** `computer_run_command` runs a command in the Bot's `/workspace`, so a
  Bot can install a tool, unpack what it downloaded, or run what it was asked to run instead of only
  driving a browser. Governed like every other action: the policy decides, the audit row is written
  first, and a rule can refuse a shell outright with `intent == "run_command"` or refuse particular
  commands. The command is recorded; its output is not.
- **The audit trail shows the command.** A command row names what ran, the way a file row names the
  path, rather than reporting an element it was never about.
- **`COMPUTER_SANDBOX=on`** turns on Chromium's own sandbox where the host permits user namespaces.
  Which way it went is printed at start-up either way.
- **New chat.** The direct Bot chat has a button that starts a fresh conversation, which it had no way
  to do before: the thread was minted once and remembered for that Bot forever, so the only way out
  of a conversation was to clear the browser's storage by hand.
- **You can watch what a Bot is doing, not only what it is looking at.** The screen answered half the
  question: a Bot spending two minutes in a terminal showed a blank browser and one grey line per
  command, with the output nowhere. A command line in the transcript now opens to show what it
  printed, its exit code, and whether it was cut short or stopped. Beside the screen there is an
  Activity tab carrying every command, file read, file write and listing as they happen, newest
  first, with a count on the tab so a Bot working away from the browser is visible without switching
  to it. A saved file shows its path and size, never its contents. This is a live view of the open
  conversation; the record is still the audit trail.
- **Sign-in is on the audit trail.** Rows for signing in, for being refused, and for the configured
  administrator list granting somebody the role. Two questions had no answer before: who granted
  themselves administrator by editing `INITIAL_ADMIN_EMAILS`, and whether somebody just removed had
  ever been here, since removing them deletes the sessions that were the only evidence. A trail that
  is unavailable never blocks a sign-in.

### Fixed
- **A ref could resolve against a page from a computer that no longer existed.** The generation a
  computer stamps on a snapshot is unique only within one run of it, so a replaced container counts
  from one again and a ref the model is still holding matches a row nothing has overwritten. The
  policy then decides on an element from a dead page, and the audit row names it. Wiping a computer
  cleared the row for that reason and was the only thing that did; replacing one whose image changed
  did not, and the server was never told. A snapshot now carries which run of the computer took it,
  refs from an earlier run resolve to nothing, and the first snapshot of a new run replaces the old
  row however low its generation.
- **A migration stamped in the future silently swallowed the next one.** Drizzle runs a migration only
  when its journal timestamp is later than the newest one the database has recorded, so a migration
  stamped ahead of real time raises that ceiling and every migration written after it is skipped
  until the clock catches up. `drizzle-kit migrate` reports success the whole time. One migration was
  hand-written a day into the future and did exactly that to the next one to arrive: the table was
  never created, and the only sign was an integration test failing on a relation that did not exist.
  The timestamps are corrected, an older inversion between two earlier migrations is corrected with
  them, and the journal is now checked by a test, because nothing else in the build would notice.
  **If you ran a build between these, your database has the wrong ceiling recorded and will skip the
  next migration.** Repair it with
  `update drizzle.__drizzle_migrations set created_at = 1787359000000 where created_at = 1787444747113;`
  or start from a fresh database, where migrations all run in one pass and ordering cannot bite.
- **Every Bot ran a model two generations old, and it was costing tool calls.** The example package
  shipped `gpt-4.1` as the default for every built-in Bot. Asked to open a page behind a sign-in,
  those Bots answered "would you like me to prompt you to sign in?" and called nothing, three times
  out of three, while the prompt forbids that sentence in as many words. On `gpt-5.6-terra` the same
  question produces the tool call first try, so the package now runs `gpt-5.6-terra`. It is a
  default, not a commitment: `model.yaml` still decides.

  The Bots that answer over AG-UI stay on `gpt-5.5`, each for its own measured reason. The framework
  Bot answers nothing at all on `gpt-5.6-*` through the Responses API — `RUN_STARTED`, then
  `RUN_FINISHED`, no text — and the hand-written one cannot use function tools on
  `/v1/chat/completions` with a 5.6 model unless reasoning is turned off, which is the wrong trade
  for a Bot whose job includes deciding when to ask a person for help. It refuses to start on such a
  model now rather than failing one silent tool call at a time. Where a 5.6 model is set deliberately,
  the Responses API is switched on for it automatically, because a deployment that set the model and
  did not know about that switch got a Bot which started, looked healthy, and failed on its first
  tool call.
- **A Bot browsed to a vendor this deployment already connects to.** A Bot holding no grants was told
  nothing about connectors at all, so it treated a connected vendor as an ordinary website: asked
  about Google Drive it opened `drive.google.com`, met a sign-in page, and asked the person to sign
  in to an account the deployment had already connected. Every Bot is now told which vendors exist
  here, held or not, and says plainly which one it has not been granted rather than reaching for the
  browser.
- **A conversation was destroyed by a declined take-the-wheel.** A Bot that asks for help with a
  sign-in and never gets it left a tool call nothing ever answered, and every later turn in that
  thread failed at the provider. This was fixed once for the framework Bot and not for the Bot in the
  box, which is the one behind the Browser Bot, so it went on happening where most people would meet
  it. Both now answer their own unanswered calls with the truth rather than a fake success.
- **A Bot refused because a person had the wheel was told its refs were stale.** The computer flags a
  takeover, the surface branches on that flag, and the flag did not survive the server, so a Bot was
  sent back round the same action against the person who had just taken the browser. Reported and
  fixed by @beardthelion.
- **A person could not take the wheel unless the Bot offered it.** The button appeared only after a
  Bot called for help, so the control a person needs depended on the Bot getting one instruction
  right, and when it did not there was nothing to press. It is there whenever the Bot is driving now.
  The Bot asking for help is still its own row, with its reason.
- **The first message of a new channel could be lost.** A new channel's thread does not exist until
  its first run, so the join that restores history had nothing to settle against; the message was sent
  anyway after a deadline, while that join was still in flight, and the join finishing replaced it
  with the thread's messages, which were none. The deadline now ends the join and waits for it, so
  nothing is left in flight to overwrite anything. The transcript also says it is loading rather than
  showing an empty conversation, and the thinking line is visible for the first time: a CSS rule
  blanked the colour a gradient was built from, so the glyphs were painted with nothing. Reported and
  fixed by @zopeVaibhav.
- **The in-memory snapshot store disagreed with the table.** The database only ever moves a snapshot
  forward; the in-memory one, which is what a test reaches for when it has no database, took whatever
  arrived last. A test could therefore prove a boundary property that is false in a deployment.
  Reported by @beardthelion, fixed by @NathanTarbert.
- **A computer that had opened nothing still reserved a browser-sized frame.** That put a placeholder
  the height of a browser window into the middle of a conversation, above an answer that never
  involved the browser.
- **A Bot named after a deployment route was served without its guard.** The computer router steps
  aside for `/policy` and `/fleet`, which are its own paths and not about a Bot, because Hono matches
  `/*` against zero segments and a single-segment path arrives as a Bot id. It stepped aside on the
  name alone, so it covered everything under those names too: `/policy/status` is `/:botId/status`
  with a Bot called `policy`, and for that whole subtree the access check was never called at all.
  The guard now steps aside only for the deployment path itself, and a Bot may no longer be named
  after one: a package declaring it is refused, and a deployment that already holds such a Bot
  refuses to start and names it rather than serving it. Reported and fixed by @beardthelion.
- **Upgrading never reached a Bot's computer.** A computer is a container the supervisor makes, and it
  was reused by name whatever image it was built from, so once a Bot had one, rebuilding the image
  moved the tag and the container went on running the old one indefinitely with nothing to say so.
  `docker compose down` does not touch these either, because compose did not make them, so even a
  full teardown left them behind. That is worse than stale code: the computer is the browser, the
  workspace and the confinement around both, so a fix to any of them silently did not apply. A
  computer built from a different image is now replaced on next use. Its profile and its workspace
  are volumes and are kept, so a Bot comes back on the new image still signed in to what it was
  signed in to, with its files where it left them.
- **The audit trail could be erased with one statement.** It is append-only because a database
  trigger refuses updates and deletes, and that trigger is row-level, so `TRUNCATE` never reached it:
  anything holding `DATABASE_URL` could empty the table and nothing raised. That is the case the
  guarantee exists for, since it is enforced in the database precisely because the application is not
  the only thing that reaches the table. A statement-level trigger now refuses a truncate, and it
  answers before the retention setting is read, so declaring a retention window no longer permits one
  either. Retention itself is unchanged: rows older than the window are still removed, and recent
  ones are still refused. The connection the application uses is the database owner in the shipped
  compose file, and an owner can still disable or drop a trigger; closing that needs a role with
  `INSERT` and `SELECT` only, which is a separate change. Reported by @beardthelion, who also named
  the failure mode of the obvious fix and saved it from shipping as one.
- **A declined take-the-wheel destroyed the conversation.** A Bot that asks for help with a sign-in
  and never gets it left an assistant message holding a tool call that nothing ever answered, and
  every later turn in that thread failed at the provider. Declining once meant nothing you typed
  afterwards got an answer, with no way back but a new chat. Unanswered calls are now answered when
  the history is rebuilt, with the truth rather than a fake success: no result came, the run has
  ended, carry on without it and say what could not be done.
- **The audit trail could not say why a conversation went where it did.** It recorded the router's
  choice and recorded nothing at all when a person named a coworker with `@`, which is
  indistinguishable from a row that failed to write. A mention is now recorded too, as the person's
  own choice, without asking the model a question they had already answered. The audit page names the
  coworker and separates the three cases: chosen by the person, matched by the router, or the default
  because nothing matched.
- **A Bot with half a connector sent people to a sign-in box.** Granted a vendor's search but not its
  read, it found the document, could not read it, and opened the vendor's website to try, where it
  met a sign-in wall and asked the person to take the wheel. They already had access; the missing
  thing was the Bot's grant, and nothing said so. A gap in what a Bot holds is now reported as a gap:
  it names the capability it would need and says an administrator can grant it on that connector.
- **Answers arrived with no sign of where they came from.** Asked a compliance question, a Bot
  replied with a filing obligation, a dollar threshold, a deadline and a retention period, and the
  audit trail for that turn held one row: the routing decision. A confident unsourced answer is
  indistinguishable from a confident wrong one. Every Bot is now told to cite what it read and to say
  plainly when an answer is from its own knowledge instead. It is told this by the deployment rather
  than per agent, so it cannot be missing from the next Bot somebody adds, and it is explicitly not
  an instruction to go hunting for a source.
- **A Bot browsed to a vendor it already had tools for.** Granted Google Drive, asked what was in a
  document, it opened `drive.google.com` in its own browser, met a sign-in page that browser can
  never satisfy, and asked the person to sign in to an account they had already connected. A tool
  array says a tool exists; it does not say the tool is the way to reach that system, and it was
  competing with a page of prose about the browser that mentions connectors nowhere. A Bot is now
  told which systems it holds tools for, generated from its grants and placed before that prose, so
  enabling a connector changes what the Bot is told on its next run.
- **A question went to a coworker that had no way to answer it.** Routing read the sentence somebody
  wrote about what a coworker is for, which is not the same as what it can reach, so a question about
  a Drive document went to the one whose description says "company knowledge" and which held no Drive
  grants. Candidates now carry the systems they hold tools for. Purpose still decides first: a
  specialist with no connectors is still right for a question about its specialism.
- **A deny rule about submitting a form was walked around by typing.** `computer_type` takes a
  `submit` flag that presses Enter once the text is in, and the policy never saw a key, so a rule
  refused at the button and at the keypress let the third route through. Both shipped copies of that
  rule name both tools now, the key reaches the policy, and the audit row carries it — without it a
  row said a field was filled in rather than that a form was sent.
- **A Bot refused at the door left no trace.** A callback that could not prove which Bot it was
  returned 401 and wrote nothing, so a Bot holding a token the deployment no longer accepted had
  every call refused, returned nothing to its own model, and the model told the person there were no
  results. A false negative delivered as an answer, with the audit trail agreeing nothing had
  happened. Recorded now as `mcp.callback_refused`, naming the tool and the reason but no Bot or
  actor, since both arrive in the credential that just failed to verify.
- **An unanswered request for the wheel followed a Bot around.** Control belongs to a Bot's computer
  rather than to a conversation, so a request nobody took sat there indefinitely and every later
  conversation with that Bot showed a live prompt for work it was not doing, captioned with a reason
  written for somebody else. An unanswered ask now stops being shown after ten minutes and its reason
  goes with it. A person actually holding the wheel is never timed out.
- **`/admin/computers` listed nothing, ever.** Admin addressed the fleet through a per-Bot route with
  a placeholder id, which stopped working when that route began checking whether the caller may act
  as the Bot in the path. The screen renders nothing while the list is null, so a deployment with two
  running computers looked like one with none. The fleet has a route of its own, still
  administrator-only.
- **Every shipped component was recorded twice on a first start.** Two browsers announcing at once is
  ordinary and the insert was already safe for it; the answer was not, so the loser of that race
  named every component anyway and the caller wrote an audit row per name.
- **A Bot could reach the deployment's own network by writing the address a different way.** The
  guard refused `169.254.169.254` and the private ranges as usually written, but not the same
  addresses spelled as an IPv6-mapped or NAT64 form, an integer, or with a trailing dot, so a Bot
  talked into fetching one still reached cloud metadata or an internal host. The address is
  canonicalised before it is checked now, the mapped form of `0.0.0.0` (which reaches every local
  port) is refused, and the container credential endpoints a hosted deployment must never expose —
  ECS and Fargate's `169.254.170.2`, Alibaba's `100.100.100.200` — are refused even when the
  private-host opt-in is on. The same guard backs agent registration, so it is closed there too.
- **The supervisor could adopt a container it did not create.** When starting a Bot's computer hit a
  name already taken, it started whatever held the name and handed it the deployment's computer
  token, so on a Docker host shared with anything else it could drive a stranger's container as a
  Bot's. It now refuses a container that does not carry its own namespace label, read from the
  container rather than inferred, so a second deployment on the same host is never adopted.
- **Removing somebody left the credentials they had granted this deployment sitting in the vault.**
  Removing them from the People screen ended their sessions and stopped the next sign-in, and left the
  refresh token behind, unrevoked. They could not use it — the account comes from a session they no
  longer get — but "we removed their access" was not true of the token, which for a connector read as
  the person asking is the part that matters. Removing somebody now retires it, and each retirement is
  on the audit trail as `mcp.account_disconnected`. Deleting a person's row used to be worse, because
  it took the connection record with it and left the credential reachable by nothing at all; those are
  found and retired too. This stops the deployment holding a usable secret. It does **not** withdraw
  the grant at the vendor, which needs revoking there until disconnect ships, and the audit row says
  which of the two happened rather than implying both.
- **The one-container image registered a coworker it could not run.** `MANAGED_AGENT_AG_UI_URL`
  defaulted to `localhost:4201` and was required, so Risk Analyst appeared on the roster and every
  conversation with it failed. The URL is optional; the package omits that coworker when it is
  unset. `scripts/start.sh` still points it at `agent-langgraph` on a laptop.
- **A boundary rule applied on one server out of N.** The policy is read from memory on every action,
  which is right, but memory was only ever filled at boot. An administrator's new deny rule was
  enforced by whichever process served the request and roughly one action in N went through it, while
  the admin screen reported success because the row really was saved and the audit trail agreed
  because it records the boundary each process started with. Both honest, and both describing
  something other than what the fleet was enforcing. A write now announces on Postgres in the same
  transaction and every server re-reads, including on reconnect, so a server that was down when the
  rule changed catches up rather than waiting for a restart. Reset travels the same way.
- **A ref resolved on one replica and nowhere else.** The gateway turns the opaque ref in a click into
  the element it points at, and that mapping lived in a `Map` in the process that took the snapshot.
  On any other replica the ref resolved to nothing, so a deny rule written about the element did not
  match and the click went through, recorded as allowed with no rule. It is in Postgres now, keyed on
  the generation the computer stamped, so a ref from a superseded page still resolves to nothing.
- **Anybody signed in could act as anybody's Bot.** The Bot id travels in the path and the acting
  routes checked only that somebody was signed in, so a signed-in person could drive another person's
  private Bot, reset its browser, read its screen and fire its granted tools. Every route under a Bot
  id now asks the store the same question the roster already asks, and a Bot that does not exist and
  one belonging to somebody else answer identically.
- **The computer fleet listing was open to any signed-in person.** It ignores its `:botId` and returns
  every Bot's machine, so it told anybody who could reach it every Bot id in the deployment and
  whether each was running, private coworkers included. Administrator-only now.
- **A Bot id could name a directory outside the profiles volume.** The id arrives as a URL segment or
  a header, was joined onto a filesystem path, and `reset` deletes that path recursively as root, so
  `../../tmp/something` deleted it. Refused at the request boundary and again where the path is built.
- **A mistyped deny rule permitted instead of refusing.** A rule that parsed and evaluated but
  answered with something other than true or false was neither a match nor an error, so
  `deny: ["Submit order"]` — what somebody writes who reads the list as labels — let the action
  through with nothing logged, while the rule sat on the Boundaries page looking as though it were in
  force. Any non-boolean answer is now a broken rule and takes the existing fail-closed path.
- **Rotating a Bot's key left the old one live.** Editing a key wrote a new vault row and repointed
  the Bot at it, leaving the previous credential decryptable and still valid with nothing listing it,
  so rotation did not do the one thing rotation is for. Deleting a Bot left its key live too. Both
  revoke now.
- **Nothing recorded what changed about a Bot.** Ten mutating routes wrote one audit row between them
  and there was no event type for any of the other nine. A Bot's endpoint is where conversation
  content is sent, so "who pointed this Bot at that host, and when" is the first question in an
  incident and could not be answered. Eight event types and eight rows now, recording what changed and
  never a value.
- **The people list and the channel list grew without bound.** Both were read in full on every render,
  and reading one person ran the whole people aggregate over the deployment twice per role change.
  Both are paged now, and the people screen searches on the server so somebody can be found without
  walking pages.
- **A computer accumulated one browser per Bot, forever.** `COMPUTER_MAX_BROWSERS` and
  `COMPUTER_BROWSER_IDLE_MS` set the two limits. Nothing closed an idle one, so a deployment
  where every employee has a Bot trends toward a resident Chromium per employee in one container until
  it is killed for memory. There is a cap and an idle timeout, and closing one costs only a relaunch
  because the profile is on disk.
- **The audit screen's filters were sequential scans.** It filters by event type, by who did it and by
  what it was done to, and the only index was on the timestamp, over what becomes the largest table in
  the deployment. Each filter leads its own index now.
- **A deployment with no identity provider came up open by default.** Covered under Changed above,
  and listed here too because it is the one on this list that was reachable from the internet.
- **Registering a company's identity provider was owned by whoever registered it.** Better Auth
  answers its own listing route with only the providers the person asking registered, and refuses a
  removal from anybody else, so a second administrator opened the Identity providers screen, found
  it empty, and registered one that already existed. Worse, the row cascaded from that person's user
  row: deleting the administrator who set sign-in up deleted the company's sign-in with them. What is
  registered is a fact about the deployment, so reads and removals go through OpenBot's own
  administrator-only routes against the whole table, and a provider outlives the person who added it.
- **A customer's client secret was in the clear.** The SSO plugin writes `oidc_config` and
  `saml_config` as plaintext JSON, with the OAuth client secret for that company's directory inside
  them: the one secret here not going through `KEY_ENCRYPTION_KEY`. Both are now encrypted at rest.
  Rows written before this still read, and are re-encrypted the next time they are written. OAuth
  access and refresh tokens use Better Auth's own encryption, keyed on `BETTER_AUTH_SECRET`.
- **A failed provider registration looked like a button that did not work.** The error was rendered
  on the page behind the dialog, which was covering it.
- **Deleting a component in the playground could release one the build ships.** `DELETE
  /api/sandboxed/:name` deleted from the shared components table by name, without checking
  which kind of component the name belonged to. Naming a compiled component removed its
  governance row, and the foreign keys took that component's per-Bot withholdings and its
  function grants with it. Withholding is the half that fails open: a published component is
  available to every Bot unless a row says otherwise, so the next catalogue announcement brought
  the component back published, and available to a Bot it had deliberately been kept from. The
  audit row called it `kind: "sandboxed"`. The endpoint now refuses a name this surface does not
  own and answers 404, the way publishing already did. A governance row whose source is already
  gone is still this surface's to clear.
- **A write could follow a symlink out of the Bot's workspace.** The confinement resolved the
  directory a write would land in but not the name it would land on, so a link left at `notes.txt`
  pointing outside was followed by the write; a read through the identical link was already refused.
  The gateway had already decided and written the audit row against the path as it was asked for, so a
  rule written for `credentials/` never saw the file that was written and the trail named a file
  nothing had touched. A dangling link escaped the same way, because resolving the path throws where
  the write would still land. Links pointing back inside the workspace continue to work.
- **A Bot could become root inside its container.** `sudo` was granted as `NOPASSWD: ALL`, and the
  comment above it named the two conditions that made that acceptable: the container being one Bot's
  alone, and not holding a database. The image meets neither, because the supervisor is deliberately
  not in it and `EMBEDDED_POSTGRES=on` is a documented way to run it. So root read another Bot's
  workspace, the API's environment, and the audit database recording what it did. The grant now names
  the package managers, so `apt-get install` still works and `sudo cat /proc/1/environ` does not. It
  is a floor rather than a boundary: code a model wrote needs a computer per Bot with
  `COMPUTER_SUPERVISOR_URL` and a sandbox under it with `COMPUTER_RUNTIME=runsc`, both of which this
  already supports and neither of which the single-container image can reach.
- **A command could take the computer down, or outlive being stopped.** Output was accumulated in
  full and only trimmed at the end, so `cat` of a large file allocated until the process that owns
  the browser died; it is now bounded as it arrives, and still reports that it was truncated rather
  than quietly ending. A stop signalled bash alone, so `sleep 30 | cat` left its children holding the
  pipes and the call never returned; the whole process group is signalled now. A `timeoutMs` of zero
  or less killed the command before it started and called it a timeout; it has a floor as well as a
  ceiling.
- **Stop did not reach a running command.** The `/exec` route never took the person's abort, so the
  plumbing for it was dead code and a stopped run left the command finishing inside the container.
- **The live-screen socket did not check the address it was given.** Every acting path resolved
  through the gateway, which refuses a foreign or cloud-metadata address; this one asked the provider
  directly and then put `COMPUTER_TOKEN` in the query string of whatever it was told.
- **`COMPUTER_SHELL_ENV` refuses the names that run before a command.** Naming `GITHUB_TOKEN` is an
  operator deciding a Bot may use a token. Naming `BASH_ENV`, `ENV`, `LD_PRELOAD` or the shell option
  variables is handing a Bot a hook into every later command, which is unlikely to be what was meant,
  so those are refused and said out loud rather than passed. A name that is not a variable name is
  now reported too, instead of quietly disappearing.
- **A deny rule naming one field refused every action that did not have it.** `deny:
  contains(command, "rm -rf")`, the example the documentation gives, refused every click, keypress,
  navigation and file read in the deployment. Two correct behaviours combined into a wrong one: the
  policy context left out fields an action did not have, cel-js treats a missing field as an unknown
  identifier and throws, and a thrown deny counts as a match so that a mistyped deny refuses rather
  than quietly permitting. Every field is now bound, with a neutral value where the action has
  nothing to put there, so a rule about a shell answers honestly about a click instead of refusing
  it. Rules about the action they are for are unchanged. The audit row still omits what did not
  happen.
- **A command longer than 45 seconds reported failure while it carried on running.** The transport
  gave every call the same deadline, which was shorter than the shell's own 120 second default and
  600 second maximum, so `apt-get install` told the person the computer had not responded and then
  finished installing inside the container. A command now gets a deadline that outlasts the shell,
  which reports a timeout itself and says so.

- **A Bot's shell no longer inherits the deployment's environment.** Commands ran with the computer
  process's own environment, so `env` in the one-container image printed `KEY_ENCRYPTION_KEY` and
  the rest of `.env`. The shell now receives PATH, locale and terminal names, and the proxy
  variables. Userinfo is stripped from a proxy URL, so a password in `HTTP_PROXY` is not in `env`.
  Anything else is named in `COMPUTER_SHELL_ENV`.
- **A deployment served over plain HTTP could not start a conversation.** The chat surface minted
  identifiers with `crypto.randomUUID`, which browsers withhold outside a secure context. On a
  laptop `http://localhost` counts as one, so this never showed up in development; on a real
  address it does not, and the surface did nothing at all when you pressed send. No message, no
  error. Ids now come from an API with no such restriction.
- **A Bot asked to be signed in, in words, and nothing happened.** Handing over the browser is a tool
  call, and a sentence in the transcript is not one: "please sign in and let me know" leaves the
  person with no wheel to take and the page where it was. Bots wrote that sentence anyway, and one
  went further and asked for a username and password to be typed into a sign-in page nobody could
  reach. The guidance now says that calling `computer_request_help` is what asking means, names the
  sentences that are not it, and says the person cannot see the page at all until control is handed
  over. Asked to file an issue on a site it was not signed in to, a Bot now offers the wheel on the
  first attempt instead of the third.
- **A package Bot did not know it had a computer.** The instructions that make the computer usable —
  snapshot before acting, and ask a person to take the wheel at a sign-in rather than reporting the
  task as impossible — were imported by the two shipped Bots and by nothing else, so a built-in agent
  knew only the role its package gave it. The tools were on offer to it the whole time. Asked to file
  an issue on a site it was not signed in to, it browsed to the page, said it could not, and never
  called `computer_request_help`, so nobody was ever offered the wheel. Built-in agents are now told
  the same thing the shipped Bots are told, wherever a computer is configured.
- **A chat could quietly forget everything and carry on.** The browser remembers a thread id for each
  Bot, and nothing ever asked whether Intelligence still had that thread. Where it did not, the
  transcript loaded empty, every later message silently recreated an empty thread under the same id,
  and the Bot answered as though the conversation were new — with the reason nowhere but the server
  log, as a 404 flattened into a 500 by the time it reached the browser. A remembered thread is now
  checked before it is used: one the platform provably does not have is replaced, because there is no
  conversation left to lose, and a check that fails for any other reason keeps the thread and says on
  screen that earlier messages could not be loaded. A person reading a confident answer can now tell
  whether the Bot has read what came before it.
- **The first browser action a Bot was ever asked for failed.** Creating a computer and starting it
  are two calls to Docker, and a name the daemon has not published yet answers the second with a 404.
  The supervisor treats that as a lost race and rebuilds, which is right, but it went straight back
  round: the retry landed a millisecond later, saw the same unpublished name, and spent the only
  other attempt on it. The whole request then failed as Docker being unreachable, the person was told
  the computer could not be started, and the next message worked. It waits one poll interval before
  rebuilding now, which is what the health wait already uses for the same question.
- **A framework Bot asked for a browser action and nothing happened.** `agent-langgraph` ends a run
  when the model calls a tool the surface owns, which is how a tool that lives in the browser is
  supposed to work: the run finishes, the surface acts, and the next run carries the result. But the
  call was only reported to the surface from the node that executes this deployment's own tools, and
  that node is exactly what an ending run skips. The person saw their own message, no answer under
  it, and no explanation, because a run that finishes carrying nothing is not an error. Every Bot
  action in the browser was affected: opening a page, filling a form, asking for help at a sign-in.

### Changed

- **A retention policy for the audit trail.** `AUDIT_RETENTION_DAYS` removes rows older than the
  window it names, swept hourly by whichever server holds an advisory lock. Unset by default, because
  deleting somebody's audit trail because a default said so is the worse of the two failures. The
  trail stays append-only: the database permits a delete only when the transaction declares a
  retention window and only for rows already outside it, so removing recent rows is still impossible
  and an `UPDATE` still is under every condition.
- **`allowed_groups` is documented as a declaration, not a control.** The tenant package writes it and
  nothing reads it on any access path, and `users.groups` is written by nothing either, so both halves
  of the rule are waiting on group membership arriving from the identity provider. Channel access is
  membership alone. The columns stay, because they are the right shape for the rule they are named
  for. Thanks to [@NathanTarbert](https://github.com/CopilotKit/OpenBot/pull/92) and
  [@andreolf](https://github.com/CopilotKit/OpenBot/issues/82).
- **Running with no sign-in takes a flag and nothing else.** It used to be locked with
  `NODE_ENV=production`, which is exactly backwards: `NODE_ENV` is unset unless somebody sets it, so
  a container on a VM with a hand-written env file and no identity provider served every visitor on
  the internet as an administrator, silently, because nothing looked wrong from the outside. A
  deployment with no provider now refuses to start unless `OPENBOT_SINGLE_USER=true` says it was
  meant. `.env.example` ships that line switched on, so a clone still runs with no configuration at
  all, and the line is greppable in a way a default never was. `OPENBOT_DEV_NO_AUTH` is still
  honoured.
- **Requires Better Auth 1.7**, which adds an `issuer` to every account. Migrations `0002` and `0003`
  add the column and backfill existing rows with their provider's real issuer, so nobody is asked to
  sign in again. The column stays nullable on purpose: a rolling deploy runs migrations and then
  serves from old and new replicas at once, and an old replica writes an account without it, so
  making it required in the same release would break the first sign-in of everybody who landed on a
  replica that had not been replaced yet. The constraint belongs to a later release.
- **Where a Bot's computer runs is now a plug.** One `ComputerProvider` interface sits under the
  gateway, with the Docker supervisor as one implementation and a shared computer as another. A
  computer somewhere else is an adapter rather than a change to the governed path. Thanks to
  [@mu-hashmi](https://github.com/CopilotKit/OpenBot/pull/57) for the refactor.
- The address a provider hands back is checked before anything is sent to it, and the cloud metadata
  addresses are refused whatever a provider says.
- The container image runs as an unprivileged user rather than root.

## 0.0.1

First tag.
