# Connect your agent's framework

A Bot you connect from your own AG-UI agent gets two instructions from OpenBot: its role, and the
guidance on the apps and tools it may use. Some frameworks' AG-UI adapters drop the role before it
reaches the model. The Bot still connects, answers and calls tools, but it doesn't follow its role.
This page gives, for each of those frameworks, the few lines you add to your own agent so its model
is told the role, once, on every run. The tool guidance comes on the person's message, which every
adapter keeps ([What your agent is sent](#what-your-agent-is-sent)).

Each snippet below was tested end to end against OpenBot, on the framework's official AG-UI example
with the snippet added and nothing else: the model was told the role and the tool guidance exactly
once, as instructions, on a new conversation, on every run that carried a turn on after a tool,
a question to the person or an approval, and after the role was changed. The LangGraph, Mastra and
Claude Agent SDK setups for `ag-ui-langgraph` 0.1.0, `@ag-ui/mastra` 2.1.0 and `ag-ui-claude-sdk`
0.3.0, the first releases that take run guidance, follow those receivers' own guides and changelogs,
linked from each.

## Connect your agent as a Bot

Any agent that speaks AG-UI connects as a Bot in three steps:

1. Open **Bots** in the sidebar, press **New Bot** and type the Bot's **Name**.
2. Press **Bring your own agent** and choose the framework your agent is built with. If it isn't
   listed, choose "An agent you already run".
3. Type the **Agent address** and press **Create Bot**. OpenBot checks that the agent answers before
   it makes the Bot.

The **Key** is optional. Leave it empty for an agent that answers without one, such as a public
endpoint. Fill it in only when your agent checks a token, and OpenBot then sends it as the
`Authorization` header on every request.

You connect the agent yourself, and a Bot won't do it for you. Every conversation with the Bot goes
to the address you give, so only you decide which address that is. Claude and ChatGPT work the same
way: you add a custom connector yourself in Settings, never from a chat
([Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp),
[ChatGPT](https://help.openai.com/en/articles/12584461-developer-mode-and-mcp-connectors)).

Ask your Bot how to connect your agent and give it the address. Its answer links to New Bot with
the address filled in: `/bots?agentAddress=<the address>`. The link fills the address in and does
nothing else. You still name the Bot, choose the framework and press **Create Bot**. A link with an
address that isn't `http://` or `https://`, or with a name and password in it, opens Bots with
nothing filled in.

## What your agent is sent

Every run starts `messages` with a system message with the id `standing-role:<bot id>`: who the
Bot is, the same in every conversation.

The conversation's instructions come at the front of the person's first message, between
`<conversation_instructions>` and `</conversation_instructions>`: your organization's instructions
for every Bot, the Bot's role, and the person's own, each only when there are some. They are said
again only on a message where they changed, with a line saying they replace the earlier ones. Every
adapter hands the person's message to its model, so a Bot whose adapter drops system messages still
gets its role and instructions. The organization's and the person's instructions also still come as
the AG-UI context entries `OpenBot organization instructions` and `OpenBot person instructions`.

OpenBot's working rules come in a user message of their own just before the person's first message,
between `<openbot_working_rules>` and `</openbot_working_rules>`, and again only before a message
where they changed. Claude Code sends its CLAUDE.md files the same way, as a block of their own in the
first user message rather than in the system prompt. Your framework owns your agent's system prompt,
and OpenBot's rules play the part of a CLAUDE.md file. They are kept apart from the person's message
so it stays short: some adapters fail on a long first message. An adapter that hands its model only
the newest message never passes them on, so hand your model the whole conversation if you can.

The guidance on the apps and tools the Bot may use, when it has any, comes on the person's message,
after their words, between `<your_tools>` and `</your_tools>`. It is said on the first message of
a conversation and again only when what the Bot may use changes, with a line saying the new list
replaces the earlier one. Claude Code tells its model about its tools the same way, in the
conversation rather than in the system prompt. Every adapter hands the person's message to its
model, so a Bot whose adapter drops system messages still learns which tools it holds. A run that
has no message from the person to carry it, such as one carried on in the middle of a turn after
the Bot's tools changed, sends the guidance as a system message after the role instead, id
`granted-tools:<bot id>`.

Every skill the Bot can use is listed, by name and description, in the description of one tool in
`tools`, `openbot_load_skill`, which your agent calls with a skill's name to read its instructions.
That includes the Skills [Automatic Learning](automatic-learning.md) has for the Bot. When it has
some, the run also carries `copilotkit_load_skill` and `copilotkit_read_skill_file`, which OpenBot
answers itself; the second reads a learned Skill's supporting files. Only when
`openbot_load_skill`'s list doesn't name every learned Skill does a third system message follow, id
`openbot:learned-skills`, with their catalog, also sent as the context entry
`OpenBot learned skills`.

The conversation follows. OpenBot's tools arrive in `tools`. When your agent calls one, it ends its
run with the call unanswered, OpenBot runs it, and the next run carries the result. Editing the role
changes what the next run sends.

When a run nobody is watching ends in words alone (a routine, a task, a subagent, or a person's turn
they stopped following), OpenBot checks whether the work is done, the way a Claude Code Stop hook
can. If the reply hands a step back to the person that your agent could take with its own tools,
says it will take a step and makes no call to take it, or asks the person something it could
settle itself, OpenBot sends one more run in the same turn with a user message that says what is
left. On a routine, a task or a subagent, a part of the job left undone with nothing named as
blocking it is sent back too. A turn a person is watching
ends at its answer: the person reading it says what is missing. A question only the person can
answer, a refusal, or a blocker your agent names ends the turn as it is. OpenBot sends a turn back
at most twice in all, whatever your agent does between them. The message is for your agent only: it
is not stored in the conversation, so the next turn doesn't carry it. Your agent needs nothing to
take it.

That message is one of several user messages OpenBot adds that the person didn't write: a reminder
to say a line on how a long job is going, a nudge to carry on, a note that earlier steps were left
out to make room. Each one carries `metadata["openbot.appNote"]`, `{ "version": 1, "kind": ... }`,
and its text is wrapped in `<system-reminder>` and `</system-reminder>` tags, the way Claude Code
marks the notes it adds. Treat it as OpenBot's, not the person's: it doesn't start a new turn, so
code that looks for the person's latest message should skip it, and it isn't stored in the
conversation.

An endpoint can instead declare that it takes both as AG-UI context, with
`custom["openbot.runGuidance"] = { "version": 1 }` in the AG-UI capabilities it serves at
`GET <endpoint>/capabilities`. OpenBot reads that declaration with the Bot's key, if it has one, and
then sends the endpoint the two as context entries, `OpenBot standing role` and
`OpenBot granted tools guidance`, on every request, and no system message for either. An endpoint
that declares nothing gets the system messages above, as it always has. A Mastra server connected
as **Mastra** serves its declaration at `GET <address>/<agent id>/capabilities`, which OpenBot reads
through `@ag-ui/mastra` with the Bot's key.

On a long job, OpenBot keeps what it sends your endpoint inside the model's context window by
clearing old tool results to a short note your model can read back with `recall_earlier_results`.
It doesn't know which model your endpoint runs, so it starts clearing at 100,000 input tokens. To
have it clear at the same point as for its own Bots, declare your model's window in the same
capabilities, in tokens: `custom["openbot.contextWindow"] = { "tokens": 1000000 }`. OpenBot then
clears at 150,000 input tokens on any window of 183,000 tokens or more, and earlier on a smaller
one: at about 95,000 on a 128,000-token window, and never past half of a small one. Every step of a
long job sends the whole conversation, so this also bounds what each step costs.

Where what your endpoint is sent with every request (its instructions, its tools, or one result)
leaves no room for the conversation, making room can't help: OpenBot makes room three requests in a
row and each is still too big, or the model gateway compacts a conversation that fills up again
within three requests, three times in a row. OpenBot then stops the run instead of sending the next
request, as Claude Code stops auto-compacting when it thrashes, and tells the person what is too big
and what to do: ask for smaller pieces, turn off apps the Bot doesn't need, or choose a model with
more room. No retry follows it.

If your endpoint calls its model through OpenBot's model gateway (the address and token in
`forwardedProps.openbotModelRoute`), the gateway compacts a long conversation near the model's
window, on Chat Completions as on Anthropic's Messages API (and OpenAI's models on the Responses
API, the way Codex does). On Chat Completions and the Messages API it asks the same model for a
summary on the request itself, the way Claude Code does, then sends the summary and the newest
messages word for word, and every later request only adds to that. Your endpoint keeps sending its whole
history; nothing about it changes. Where the provider refuses a request as too long, the gateway
compacts and sends it again once. If that compaction fails, the call ends with an error that starts
`Prompt is too long · automatic compaction failed:` and names the cause, as Claude Code ends a turn;
nothing is cut out of the conversation instead.

### Tools that load by name

OpenBot sends your endpoint a small set of its own tools on every request: `search_tools`,
`call_found_tool`, reading back results, the plan, subagents, the guides, the clock, reading a web
page by its address (`openbot_web_fetch`), loading a skill (`openbot_load_skill`), asking the
person, making and editing an artifact, the computer's shell and files, the browser's actions, and
the cards and forms a Bot draws. It holds the rest of its own for your agent too (the other artifact
tools, images, memory, messaging and follow-ups, the browser's log, a research app's search and
fetch), and sends their names in the message about what your agent holds. When your Bot holds many
app tools, those wait too, found with `search_tools` in a few words of what the agent needs. Your
agent loads one or more by name with `search_tools` and the query `select:NAME` (several at once:
`select:A,B`). The answer gives each definition, and your agent calls the tool with
`call_found_tool`, `{"name": "<tool>", "arguments": {...}}`, in the same reply or a later one. Pass
the name exactly as the message about what your agent holds gives it: an app's tool by its full
name, `<app>__<action>` (such as `fernhill-orders__look_up_order`), and OpenBot's own by its bare
name (such as `manage_bot`). The list of tools your endpoint is sent stays the same on every step,
so your model's provider keeps reading the start of each request from its cache. A call made from a
tool's name alone, with arguments that don't fit, is answered with what is wrong and how to load
the tool. Your agent needs nothing to take any of this.

An agent that runs its own tool loop can instead call OpenBot's tools back over HTTP, without ending
its run: `POST /api/agent-tools/call` with `{"name", "args", "run"}`, where `run` is the run's
`openbotRun` (below), and the Bot's callback token in the `x-openbot-agent-token` header. That way
answers every tool a built-in Bot holds in the same conversation, OpenBot's own (the page read and
skills included) and the apps', except `search_tools` and `call_found_tool`, which hold what one run
found and are answered only when your agent ends its run on the call. A call that needs the
person's approval is refused there, saying so: end your run on that call instead, and OpenBot asks
them.

A run's `openbotRun` works only while its run is going, or for 2 minutes after the run ends, and
only while the person the run is for is still a member of the organization, not suspended or
removed. Within that it lasts at most 12 hours unless the deployment sets
`AGENT_RUN_ASSERTION_SECONDS`, so a run that waits on a long job can still call back when the job
ends; take it from the request you are answering. While it waits, your agent has to keep sending on
its stream: OpenBot ends a request whose stream sends nothing for five and a half minutes, by
default ([If your Bot goes quiet](#if-your-bot-goes-quiet)). That holds beside the Bot's own
callback token, or the token of an agent on the organization's list that the Bot runs on. Beside the
deployment-wide `AGENT_TOOL_TOKEN`, which is good for every Bot, a run's `openbotRun` lasts at most
10 minutes from when it was sent, or less if `AGENT_RUN_ASSERTION_SECONDS` is shorter.

An endpoint that can load a tool its provider's own way (OpenAI's tool search, Anthropic's
`defer_loading` and `tool_reference`) can declare it in the same capabilities:
`custom["openbot.deferredTools"] = { "version": 1 }`. OpenBot then also sends every tool that waits,
whole, on every step and in the same order, and names them in one `context` entry,
`OpenBot deferred tools`, whose value is `{"version":1,"tools":["<name>", ...]}`. Your endpoint
keeps a tool named there out of its model's context until a search names it. OpenBot's LangGraph
engine declares it.

When a turn has to end (the person chose **Stop here**, or OpenBot stopped a run that went too long
or round in circles), OpenBot sends your endpoint one last request for your agent's final answer.
AG-UI has no way to say "answer, but call no tool", so that request carries no tools, and your agent
can only answer. That changes the start of the prompt, so your model's provider reads nothing from
its cache on that one step. To keep the cache, declare in the same capabilities that your endpoint
turns its own tools off: `custom["openbot.toolsOff"] = { "version": 1 }`. OpenBot then sends that
last request with the tools the step before had and `forwardedProps.openbotToolsOff` set to `true`.
Your endpoint must then send its model those tools with no way to call one: `tool_choice: "none"`
on OpenAI, Anthropic and Gemini. OpenBot refuses any call made on that step anyway. OpenBot's own
engines declare it.

When your agent retries a model call that didn't get through (a rate limit, an overloaded provider,
a dropped connection), it can tell the person, as OpenBot's own engines do. Before each wait, send
the AG-UI event `CUSTOM` named `openbot.reconnecting` with the value
`{ "attempt": 2, "attempts": 10, "retryInMs": 4000 }`, and `CUSTOM` named `openbot.reconnected`
with `{}` once the call answers. The app shows "Retrying in 4s · attempt 2/10" on the turn, counting
down, the line Claude Code shows while it retries. If your agent moves the rest of a turn to another
model because its own was at capacity, send `CUSTOM` named `openbot.model-fallback` with
`{ "from": "<model>", "to": "<model>", "category": "overloaded" }` before the answer, and the app
draws a note above it. Both show wherever the run is shown: in a conversation, and on the Bot's
own page. The events are described in `api/asyncapi.yaml` (`AgUiEvent`).

When a run ends because your model's answer reached its output limit, OpenBot carries the turn on,
as it does for its own Bots and as Claude Code does. It sends one more run in the same turn with
everything your agent wrote and a user message telling it to carry on from where it stopped, with no
apology or recap, in smaller pieces. Its words join the same message on the person's screen.
OpenBot does this at most three times in a row and counts again after any tool call. If the answer
still reaches the limit, the person is told so, with the words so far still on screen. Like the
send-back above, the message isn't stored in the conversation. OpenBot knows a run stopped at the
limit in either of two ways:

- your agent says so, in the `metadata` of its `RUN_FINISHED` or of its last `TEXT_MESSAGE_END`:
  `finishReason` (as CopilotKit's runtime sends it), `stopReason`, or `tanstack.finishReason` (as
  TanStack AI sends it), set to the stop your provider gave: `length`, `max_tokens`,
  `max_output_tokens`, `model_context_window_exceeded` or `MAX_TOKENS`;
- or your agent calls its model through OpenBot's model connection, which reads the provider's stop
  itself, so your agent needs to say nothing.

A tool call the limit cut off is never run. When it was a call to one of OpenBot's tools, OpenBot
answers it with an error saying its input wasn't whole, and that your agent should call it again,
in smaller calls if the input was long.

### Send and read files of any size

Every Bot holds `send_file`, which puts a file in the conversation as a card with its own Download
button. Writing a file's contents into its `content` works for a short text file, but whatever your
agent writes into a tool call stays in the run's history, which OpenBot sends your endpoint on every
run, and a run over the size limit is refused. So a file your agent made on its own machine goes
over HTTP once, and only its id goes through the model.

These calls are your harness's, not your model's. They prove which Bot and run they are for with
the same two credentials as `POST /api/agent-tools/call`: the Bot's callback token in
`x-openbot-agent-token`, and the run's `openbotRun` (from `forwardedProps`), which `/call` takes in
its JSON body and these calls, whose body is the file, take in the `x-openbot-run` header. Your
model never holds either, and OpenBot never asks it to: `send_file` tells it only that a file your
harness uploaded goes by its `fileId`. Your harness offers the model its own way to name a file (a
`path` argument, say), uploads the file, and sends `send_file` the `fileId`.

A run's `openbotRun` lasts at most 12 hours unless the deployment sets
`AGENT_RUN_ASSERTION_SECONDS` ([configuration](configuration.md)), long enough for a run that waits
an hour or more on a job of its own and then calls a tool back or sends what the job made. The run
lasts only while your agent's stream stays open and keeps sending: an event, or a heartbeat (an SSE
comment line, `: ping`, every 15 seconds or so). A stream with nothing on it for
`AGENT_STALL_TIMEOUT_MS` (330000 milliseconds, five and a half minutes, by default) is ended
([If your Bot goes quiet](#if-your-bot-goes-quiet)), and the job's result has nowhere to go. It is
meant for that one run: take it from the request you are answering, never from an earlier one, and
throw it away when the run ends. A call made with it after that may be refused. A call with an
expired one is refused `401`, and so is a call made more than 2 minutes after its run ended, or for a
person who is no longer a member of the organization or is suspended in it, however long the
`openbotRun` was minted for. While the OpenBot server running the run has missed its heartbeats, a
call answers `503` with `Retry-After` instead: try again. Beside the deployment-wide `AGENT_TOOL_TOKEN` it lasts at
most 10 minutes, as above. OpenBot keeps it under 8 KiB, so it always fits in a header: where the
cards the person's app declares (`openbotCards`) would make it larger, their names are left out of
it, and a tool your agent calls back answers as it does for an app that draws no card for it. If the
run's own ids are too long to fit even then (a `runId` or `threadId` of several kilobytes), the run
fails as it starts rather than being sent an `openbotRun` no header can carry.

**Which Bots are offered `fileId`.** Only a Bot that holds a callback token of its own (the one
shown when it was connected, or one issued since). Such a Bot's `send_file` has `fileId` beside
`name`, `content` and `encoding`, and it is in `tools` on every request, whatever your endpoint
declares: your harness reads `fileId` from it there. Any other Bot's `send_file` has no `fileId`,
and, like OpenBot's other tools, reaches an endpoint that declares neither
`openbot.searchesOwnTools` nor `openbot.deferredTools` only through `search_tools` and
`call_found_tool`. The upload address still answers a listed agent's token or `AGENT_TOOL_TOKEN`,
but a Bot with no callback token of its own is not told of `fileId`, even if its harness reaches the
address with one of those, so its harness should send the contents. If OpenBot can't tell within a
few seconds whether the Bot holds a token of its own, that turn's `send_file` offers only `content`,
and `fileId` is offered again on the next turn.

**Upload a file.** `POST /api/agent-tools/files`, with the file's bytes as the body and its name,
URL-encoded, in `x-openbot-file-name`. Send the body with a `content-length`: an upload without
one (chunked) that is refused for anything but its size is answered with the rest of its body unread
and its connection closed, so a harness still writing may lose the answer. A `content-type` is
optional. OpenBot reads what the file is from its bytes and its name, and holds it to the same rules
and size limits as a file a person attaches. The `content-type` counts only when the name's
extension names no picture, text type or document OpenBot knows (no extension, or one such as
`.zip`, `.bin` or `.mp4`), and only when it names such a type itself: `data.bin` sent as
`application/pdf` must be a PDF. Any file is taken but those below; one OpenBot doesn't read
reaches the person as a download. The answer is `201` with the file's `fileId`, `name`, `mimeType`
and `sizeBytes`.

```sh
curl -sS -X POST "$OPENBOT_URL/api/agent-tools/files" \
  -H "x-openbot-agent-token: $OPENBOT_AGENT_TOKEN" \
  -H "x-openbot-run: $OPENBOT_RUN" \
  -H "x-openbot-file-name: site%20plan.pdf" \
  -H "content-type: application/pdf" \
  --data-binary @site-plan.pdf
# {"fileId":"0f9a6c1e-4b8d-4e2a-9c3f-7d1b2e5a8c40","name":"site plan.pdf","mimeType":"application/pdf","sizeBytes":482113}
```

**Send it.** Call `send_file` with `{"fileId": "<fileId>"}` in place of `name` and `content`: give
one of `content` and `fileId`, never both. A `fileId` finds only this Bot's own unsent upload for
the run's person, in the run's conversation, while they are still in it. The person gets the same
card as for any file a Bot sends. A file uploaded as text is held to the rule `send_file` keeps for
contents written as text: text uploaded under the name of a file that is never text (a `.mp4` or a
`.zip`, say), or the base64 of a file uploaded as text under a name of no type OpenBot reads, is
taken by the upload and refused when it is sent, so upload the file's own bytes. An uploaded file
waits in the run's conversation, on no message, until `send_file` sends it, and is
deleted if it isn't sent within the deployment's staged-file window (`STAGED_ATTACHMENT_HOURS`, a
day unless it is set). A Bot holds at most 32 unsent uploads for one person. An upload takes no
`Idempotency-Key`, so one sent twice is two files: don't resend an upload that was answered, since
the copy never sent counts toward the 32 until it is deleted.

A `fileId` sent already is answered with its card while that card is still on a message of the
conversation the run's person is in, in another run or through another OpenBot server too, and
nothing new is stored. An upload of the same file as one already sent in the run is answered with
that file's card and let go, and its id names no upload outside that run. The file keeps the name it was uploaded under: a `name`
given beside `fileId` isn't used, and the answer's `note` says the name it was sent under. Beside
`fileId`, an argument `send_file` doesn't take is refused by its name (one sent as `null` counts as
left out); beside `content`, such an argument is dropped and the file sent, as it always was. An
upload of text whose stored contents are gone is refused when it is sent: have it uploaded again.

**Read a file in the conversation.** When a message carries files, OpenBot tells your agent each
one's `attachment_id`. `GET /api/agent-tools/files/<attachment_id>`, with the same two headers,
answers the file's bytes, with its type and `content-disposition: attachment`. A file of up to 8 MB
comes with its length; a larger one may come chunked without it, so read it to its end. Only a file
on a message of the run's own conversation is found, while the run's person is still in it; any
other id, a malformed one included, answers `404`. A file whose stored copy is damaged (not the size
OpenBot recorded) answers `404` whatever its size, before any of it is sent. A larger file that
streams can still be cut off if storage fails partway: treat a download that ends early, resets, or
stops arriving as failed. Only `GET` reads a file: `HEAD` answers `405`.

```sh
curl -sS "$OPENBOT_URL/api/agent-tools/files/$ATTACHMENT_ID" \
  -H "x-openbot-agent-token: $OPENBOT_AGENT_TOKEN" \
  -H "x-openbot-run: $OPENBOT_RUN" \
  -o report.xlsx
```

A refusal is a problem (`application/problem+json`) whose `detail` says why, written for the
person:

- `400`: the upload has no name in `x-openbot-file-name`, the name isn't valid URL-encoding (a bare
  `%` is the usual cause: encode it as `%25`) or isn't UTF-8, or the file is empty; or the upload
  broke off before the end of the file while the connection stayed open (chunked framing that
  doesn't parse), including while the rest of an oversized upload is read for its `413`, so send
  the whole file again. Nothing was stored.
- `401` (`AGENT_NOT_PROVED`): a token or a run that can't be proved, a run that ended more than 2
  minutes ago, or a run for a person who is no longer a member or is suspended. The answer doesn't
  say which:
  check the token, and take `openbotRun` from the request you are answering. Whoever runs the
  deployment can see which check refused it: the refusal's row on OpenBot's trail
  (`mcp.callback_refused`) records it in its `cause`.
- `403`: the token is not the run's Bot's; or the run is a check-in, which can only read what the
  person connected, so it may neither upload nor read a file; or, on upload, the Bot isn't one
  OpenBot keeps (one deleted meanwhile, say), so it could never send the file.
- `404`: the run is in no conversation, at either address, each in its own words; on upload, the
  run's person has left the conversation; on download, no file on a message of the run's
  conversation has that id, or the run's person has left it, both said as `No such file in this
  conversation.`, or the file's stored copy is gone or damaged (ask the person to attach it again;
  retrying won't bring it back).
- `409`: the Bot already holds 32 unsent uploads for this person; or the run has uploaded 100
  files, sent or not; or 500 files have been uploaded for this person in the last 24 hours, across
  their runs and Bots. Files sent with `send_file` by their contents count toward the 100 and the
  500 too. Each `detail` says which.
- `413`: the file is larger than the largest file OpenBot takes, over the limit for its kind, too
  large once an Office file is unpacked, or more than what is left of what may be uploaded: 2 GB in
  one run, and 10 GB for one person in the last 24 hours, sent files and files sent with `send_file`
  by their contents counted too. Each is a problem
  whose `detail` says which. A harness that
  proved its run has the rest of its upload read and thrown away before the `413` goes out, so a
  client that writes its whole body before it reads the answer still gets the `detail`. Past 128 MB
  that stops: an upload declared larger than 128 MB is answered without being read, and so is a
  declared `Content-Length` larger than any file from a caller that hasn't proved its run (its
  `413` in place of the `401` or `403`). A client still writing then may see the connection drop
  instead of the answer: treat a connection dropped mid-upload of a file that large as over
  OpenBot's limit. A body with no declared length is held to the limit for its kind as it arrives,
  after your credentials are checked. A `413` closes the connection when the upload was not read:
  one declared larger than 128 MB, or one declared larger than any file from a caller that has not
  proved its run. A proved caller's `413` within 128 MB arrives after its body was read, and keeps
  the connection. A check-in is refused `403`, and an upload with no name or an undecodable one
  `400`, before its size is looked at: a harness that proved its run gets that reason whatever the
  file's size. If the upload breaks while its rest is being read for a `413`, the answer is the
  break and not the `413`: the `400` above when the connection stayed open; a harness that hung up
  gets nothing it can read. A body declared larger than 1 GB never reaches OpenBot: it gets a bare
  `413` with no `detail`, which means the same.
- `415`: a picture OpenBot can't show (AVIF, BMP, HEIC, HEIF, ICO, JPEG 2000, SVG or TIFF); a file
  named as a picture OpenBot shows (PNG, JPEG, GIF or WebP) or as a PDF that isn't one; or a file
  named `.docx`, `.xlsx` or `.pptx`, or with no extension or one such as `.bin` and sent with that
  Office type as its `content-type`, that isn't that Office file, or that OpenBot can't open (one
  saved with a password or with macros, a template or a slide show). Any other file is taken, any
  other image format (a Photoshop file, a JPEG XL picture) included.
- `503`: where files are kept, OpenBot's database, or the check of your token didn't answer, or
  the OpenBot server running your run has missed its heartbeats, so whether the run is still going
  can't be told just now (that one comes with `Retry-After`). Try again.

The full answers are in the API description (`api/openapi/agents.yaml`, `uploadAgentFile` and
`downloadAgentFile`).

### Run on this OpenBot's models

Your agent can run on the models OpenBot's own Bots use, paid by the organization, with no model
key of its own. Two things must both hold:

1. Your endpoint declares it in the same capabilities: `custom["openbot.modelGateway"] =
   { "version": 1 }`. Any other version counts as not declared. A declaration authorizes nothing by
   itself.
2. An admin turned on **Use this OpenBot's models** for the Bot, on its **Setup**. It is off for
   every connected Bot until an admin does, and changing the Bot's address turns it off again
   ([how an admin turns it on](coworkers.md#let-a-connected-bot-use-this-openbots-models)).

While both hold, each run's `forwardedProps` carry the two an engine OpenBot runs itself is sent:

- `openbotModel`: the run's model, `{ "model": "<id>", "reasoningEffort"?, "label"?,
  "contextWindow"? }`, chosen as for any Bot (the person's pick, or the organization's default).
- `openbotModelRoute`: `{ "via", "token", "refresh"?, "policy", "url" }`. `url` is the absolute
  address of OpenBot's model gateway, for example `https://openbot.example.com/api/model-provider`,
  and is sent only to a connected Bot. Call `<url>/anthropic/v1/messages` (Anthropic's Messages
  API) or `<url>/v1/chat/completions` and `<url>/v1/responses` (OpenAI's), with `token` as the API
  key. `policy` names the provider behind the gateway (a row of `shared/model-call-policy.json`),
  which says which of the two to call.

`token` is good for about ten minutes. When a call answers 401 with the header
`x-openbot-pass: expired`, send `POST <url>/pass` with `refresh` as the bearer for a fresh one, and
send the call again once with it. Renewals work only while the run is going, and never past two
hours. Any other 401 is the provider's own and is not renewed.

When an admin turns the switch off, deletes the Bot or changes its address, every call on a token
your agent still holds is refused at once with 403 (`openbot_connected_bot_off`), and so is a
renewal. Turned off, or never declared, the run carries neither prop, as before: bring your own
model then. An engine OpenBot runs itself ignores `url`.

Every snippet below hands your model the system messages its caller sends, as instructions. To keep
your endpoint for OpenBot alone, set an authorization header on the Bot's **Setup** and have your
server check it.

Names in the snippets that come from each framework's example (`agentic_chat`, `AgenticChatFlow`,
`INSTRUCTIONS`, the model) are yours to replace with your own.

## Errors and retries

When a run of your agent fails for a reason that passes, OpenBot runs it again by itself, from where
it was, before the person is ever asked to press **Carry on**. Nothing your agent finished is run
again: every call that has its result is in the messages the next run is sent, and a call cut off
before its result is left out, with a note telling your agent to check it before doing it again.
While OpenBot waits, the person sees "Retrying in Ns".

OpenBot reads only your agent's `RUN_ERROR`. AG-UI gives every event an optional `metadata`, and your
agent may put these fields in it, named after the HTTP headers model providers and their SDKs use.
Every field is optional, and an agent that sends none is handled as below:

| Field | Header it mirrors | What OpenBot does with it |
| --- | --- | --- |
| `retryAfterMs` (number) or `retryAfter` (seconds) | `retry-after-ms`, `retry-after` | Waits that long before it runs your agent again. A wait over a minute while somebody watches, or over five minutes on a routine or a task, is shown to the person instead of waited out. |
| `shouldRetry` (boolean) | `x-should-retry` | `false`: never runs your agent again for this failure; the person sees it. `true`: a failure OpenBot can't read from your words is treated as one that passes. It never makes a bad key, a spend limit or a refused request pass. |
| `retryCount` (whole number) | `X-Stainless-Retry-Count` | How many times your agent already retried this failure. More than none: while somebody watches, OpenBot doesn't retry a rate limit, an outage, a silent model or an unknown failure on top, and the person sees it at once. `0`: your agent sent once, so OpenBot owns the retries. |
| `refusalKind` (one of the kinds below) or `errorCategory` | | What failed. Without either, OpenBot reads it from your agent's words. |

What OpenBot does by kind of failure:

- **A dropped connection (`connection_dropped`), no answer from the model (`no_response`), or an
  expired pass to OpenBot's model (`run_pass_expired`)**: runs your agent again once, even when it
  already retried, since a fresh run is what helps here.
- **A rate limit (`rate_limit`), the provider down (`provider_down`) or an unknown failure
  (`unknown`)**: runs your agent again up to twice, unless it said it already retried. On a routine,
  a task or anything else nobody watches, a rate limit or an outage is waited out up to twice even
  then, as Claude Code keeps an unattended session retrying.
- **A model that went silent (`model_silent`)**: once, unless your agent already retried and somebody
  is watching.
- **The model declined (`declined`)**: once, with the declined partial answer left out.
- **Your endpoint stopped answering part way (`bot_unreachable`)**, after OpenBot dialled it again for
  about half a minute: once while somebody watches, twice where nobody does, so a restart under a run
  never ends it.
- **A bad key (`key`), credit or spend limits (`billing`, `usage_credits`, `usage_limit`), or a request
  the provider refused (`other`, `malformed_request`, `too_long` and the rest)**: never; the person
  sees what to do.

At most three runs in a row are retried, of any kind, and the count starts again once a call
completes. The waits back off from 2 seconds to 32, at random within each step.

If your agent's own model client retries (the Anthropic and OpenAI SDKs, LangChain, Claude Code), send
`retryCount` when it gives up, and the provider's wait as `retryAfterMs` where it gave one. OpenBot's
own engines do. The SDKs retry only until a reply starts streaming. If your agent hands on a failure
it didn't retry, such as a server error part way through a reply, send `retryCount: 0`: OpenBot then
runs your agent again even while somebody watches, rather than leaving the retry to your agent.

## If your Bot fails

When your agent ends a run with a `RUN_ERROR` that has no `code`, the person reads one plain
sentence naming your Bot: "Research ran into a problem on its side and couldn't finish. Send your
message again to try again." Your `message` is kept beneath it, collapsed under **Details**, so
write it for a person. A `RUN_ERROR` with a `code` is shown as your agent sent it.

A tool call the failed run made that has no result yet is answered "Not run" and is never run, so
no call is left open. The conversation's next run reaches your agent under a new `threadId`, so
anything your agent keeps by thread id (a held batch of calls, a session) starts fresh. OpenBot
still sends the whole conversation in `messages`.

If your agent fails before sending anything, in a conversation it has already answered in, OpenBot
sends that run once more under a new `threadId`. It keeps the new id for the conversation only if
your agent answers there. A first run, or a failure that happens the same way again, is said once.

## If your Bot goes quiet

OpenBot watches your endpoint's stream. When nothing at all arrives on it for five and a half minutes (the
model's allowed silence and thirty seconds more), OpenBot ends that request and carries the turn on
by itself once, as Claude Code does with a model stream that stops arriving. The new run carries everything the turn did so far. If your agent was cut off
part way through a reply, it also carries a user message asking it to continue from where it
stopped. Nothing your agent finished is run again. A tool call that never got its result is left
out, and the message names it so your agent checks before calling it again. If the new run goes
quiet too, the turn ends, and the person reads that your Bot stopped responding, with **Carry on**.

Only silence counts, never how long a run takes. An agent that keeps streaming text, tool calls,
reasoning or activity can run as long as it needs. When your agent waits on something slow with
nothing to say, such as a model that thinks before it answers, send a heartbeat: an SSE comment
line (`: ping`) every 15 seconds or so, as the
[SSE standard suggests](https://html.spec.whatwg.org/multipage/server-sent-events.html#authoring-notes).
It keeps the stream alive, and OpenBot's AG-UI client skips it. Waits that are OpenBot's own (a tool
OpenBot runs, an approval, a question to the person) happen between your agent's runs, with no
stream open, so they never count.

An admin sets the limit with `AGENT_STALL_TIMEOUT_MS`; `0` turns the watch off (see
[Configuration](configuration.md)). OpenBot's own engines are watched only past their model's own
silence limit (`BOT_MODEL_SILENCE_SECONDS`), twice over and a minute more, so a model that goes quiet,
or never begins its reply, is reported as the model's.

## Everything OpenBot sends and reads

A stock AG-UI agent needs none of this: it ignores what it doesn't know, and gets every OpenBot
feature over plain AG-UI. These are the extensions an endpoint can use to do more, and the only
ones. OpenBot's own engines use the same ones, and declare them the same way.

### Capabilities your endpoint can declare

OpenBot reads them from `custom` in the AG-UI capabilities your endpoint serves at
`GET <endpoint>/capabilities`, with the Bot's key if it has one. It keeps an answer for five minutes,
and an endpoint that doesn't answer is taken as declaring nothing. A version OpenBot doesn't know is
taken as not declared.

| Capability | Value | What OpenBot does |
| --- | --- | --- |
| `openbot.runGuidance` | `{"version": 1}` | Sends the Bot's role and tool guidance as the context entries `OpenBot standing role` and `OpenBot granted tools guidance`, and no system message for either. |
| `openbot.contextWindow` | `{"tokens": 1000000}` | Keeps what it sends inside that window, and sends it back as `openbotContextWindow`. |
| `openbot.contextRoom` | `{"native": true}` | On a provider that clears old tool results itself, leaves them for your endpoint to clear that way, and sends `openbotContextRoom: {"native": "clearing"}`. |
| `openbot.contextRoom` | `{"self": true}` | For an endpoint that compacts its own history, as Claude Code does: sends the conversation untouched, makes room only after the provider refuses a request as too long, and sends `openbotContextRoom: {"self": true}`. |
| `openbot.deferredTools` | `{"version": 1}` | Sends every tool that waits behind `search_tools` whole, on every step, and names them in the context entry `OpenBot deferred tools`, for your endpoint to load the provider's own way. |
| `openbot.toolsOff` | `{"version": 1}` | Sends the last request of a turn that has to end with the step's tools and `openbotToolsOff: true`, in place of no tools. |
| `openbot.modelGateway` | `{"version": 1}` | Once an admin also turned on **Use this OpenBot's models** for the Bot, sends each run `openbotModel` and `openbotModelRoute`, with the gateway's address as `url`, so your endpoint runs on this OpenBot's models. See [Run on this OpenBot's models](#run-on-this-openbots-models). |
| `openbot.searchesOwnTools` | `{"version": 1}` | For an endpoint that defers every tool it is sent and finds them with a search of its own, as Claude Code's `ToolSearch` does: sends every tool the Bot holds, under their OpenBot names, with no `search_tools` or `call_found_tool` of its own, and cuts none to a count. Your endpoint keeps them out of its model's context until its search finds them. |
| `openbot.clientExecutedTools` | `{"version": 1}` | For an endpoint that hands back every call to OpenBot's tools and never answers one itself (no run through OpenBot's callback, no `TOOL_CALL_RESULT` of its own for them), as AG-UI 1.1's draft asks of every agent: starts each call as soon as its `TOOL_CALL_END` arrives, while your model writes the rest of the step, as OpenBot's own engine's calls start. Approvals, questions to the person and the order of the step's calls work as before, and results come back in the order the calls were made. A call your agent makes back through OpenBot's tool callback on such a run is refused, and nothing runs there. Undeclared, each call starts once the step has ended. |

OpenBot's own engine declares `openbot.toolsOff` and `openbot.clientExecutedTools` at its own
`GET /capabilities`, and gets nothing from them that your endpoint wouldn't. Its calls start as they
are written only because it declares `openbot.clientExecutedTools`: it never runs a tool itself, and
ends each call with `TOOL_CALL_END` the moment its arguments are whole. Declare the same, and keep to
the same, and your Bot's calls start the same way.

### What OpenBot puts in `forwardedProps`

| Key | Sent | What it holds |
| --- | --- | --- |
| `openbotBotId` | To every connected Bot | The Bot's id. |
| `openbotDeploymentTools` | To every connected Bot | The names in `tools` that OpenBot runs when your agent calls them back, as opposed to the ones the person's screen draws. |
| `openbotRun` | To every connected Bot that holds tools | A signed statement of the run, good only while the run is going (or for 2 minutes after it ends) and its person is still a member, and then for at most 12 hours beside the Bot's own callback token or a listed agent's token unless the deployment sets `AGENT_RUN_ASSERTION_SECONDS`, and at most 10 minutes beside `AGENT_TOOL_TOKEN`. Hand it back, from the request you are answering, when your agent calls a tool back, or uploads or reads a file. |
| `openbotThreadId` | To every Bot but one connected as **Mastra**, when OpenBot finds the conversation | The conversation the run belongs to, the same on every run of it unless the conversation is moved to another Bot. See [Conversation and person ids](#conversation-and-person-ids). |
| `openbotPerson` | To every Bot but one connected as **Mastra** | The person the run is for: `{"id": "...", "email": "...", "name": "..."}`. `id` is their OpenBot user id; `email` and `name` are left out when OpenBot doesn't know them. See [Conversation and person ids](#conversation-and-person-ids). |
| `openbotReplyTo` | When the person writes in a particular job's reply box | `{ taskId }` identifies that job for the server. If the request would affect a different job, OpenBot asks which job the person meant. |
| `openbotInterruptVersions` | When the app answers an interrupt a Bot raised | A map from each interrupt id answered to the version of the question the person saw. OpenBot uses it to reject an answer if the question has changed. The Bot does not need to read it. |
| `openbotAskedRun` | On every run somebody asked for | `true`. A run OpenBot starts for itself, such as naming a conversation, holds no tools and doesn't carry it. |
| `openbotTimeZone` | When the person's app says it | The person's time zone, such as `Europe/London`. |
| `openbotSkill` | When the person picked a Skill for the turn | The Skill they picked. |
| `openbotCards` | When the person's app draws cards | Which tools' results the app draws as cards (`tools`), and whether it draws an app's access card (`appAccess`). |
| `openbotContextWindow` | When the window is known | The window of the model the run is on, in tokens. |
| `openbotContextRoom` | When your endpoint declared `openbot.contextRoom` | See the capability above. |
| `openbotToolsOff` | When your endpoint declared `openbot.toolsOff` | `true` on the last request of a turn that has to end. |
| `openbotModel` | To an engine this deployment runs, and to a connected Bot that declared `openbot.modelGateway` and an admin let use OpenBot's models | The model OpenBot chose for the run. |
| `openbotModelRoute` | The same | How the run reaches that model: `via`, `token`, `refresh`, `policy`, and for a connected Bot `url`, the gateway's address. |
| `openbotOrganization` | Only to an engine this deployment runs | The organization the run is in. |
| `openbotHarnessProfile` | Only to OpenBot's own engine, for a built-in Bot | Which of the engine's per-model setups the run uses: `claude`, `gpt` or `default`. A connected Bot runs its own harness and is never sent it. |
| `openbotUnattended` | Only to an engine this deployment runs | `true` when nobody watches the run, such as a routine or a task. |

OpenBot sets each of these itself. A value a request carries under any of these names is replaced or
taken off before it reaches your endpoint. A `forwardedProps` a request carries that isn't an object,
such as an array or a string, isn't passed on: your endpoint is sent an object in its place.

### Conversation and person ids

AG-UI's `threadId` is the thread OpenBot sends your agent, and it isn't always the conversation:

- After your agent fails on its own side before saying anything, in a conversation it has already
  answered in, OpenBot sends the run again once, under a new `threadId`, so whatever your agent kept
  under the old one can't block the conversation.
- After a run ends in a `RUN_ERROR` with no `code` while tool calls it made had no result, the
  conversation's next run reaches your agent under a new `threadId` ([If your Bot
  fails](#if-your-bot-fails)). A `RUN_ERROR` with a `code`, or one after which no call is left
  without a result, keeps the `threadId`.
- In a group conversation, each Bot has a `threadId` of its own for each member.
- In a shared conversation, each Bot has a `threadId` of its own, and a member's private session
  with a Bot there has another.

`openbotThreadId` stays the same for every run of a conversation, through all of these:

- In a one-to-one conversation, it's the `threadId` the conversation's Bot was first sent, which a
  fresh start doesn't change. Moving the conversation to another Bot starts a new
  `openbotThreadId`: treat the conversation as new from then on.
- In a group conversation, it's the group conversation's id. Every Bot in the group, running for
  any member, gets the same `openbotThreadId`. Someone who has left the group and runs a Bot in
  their old thread there gets that thread's own id, not the group's.
- In a shared conversation, it's the shared conversation's id. Every Bot in it, running for any
  member, gets the same `openbotThreadId`.
- A member's private session with a Bot in a shared conversation has an `openbotThreadId` of its
  own. It differs from the shared conversation's and stays the same on every run of that session.
  What a member asks in private never shares an id with what everyone in the conversation sees.
- For a subagent or a Bot another Bot handed work to, while the run is going, it's the conversation
  that asked for the work. Past five hand-offs, or where another person made one of them, it's made
  from the run's own `threadId` instead.
- In any organization but the server's default one, it's an id made from the organization and the
  conversation id, the same way OpenBot makes `threadId` there. OpenBot Desktop has only the default
  organization. Two organizations never get the same `openbotThreadId`, so you don't need to add the
  organization to it yourself. In the default organization it's usually the conversation id itself,
  but not always (an id an engine could mistake for one of its own is made again), so don't compare
  it with a conversation id you got elsewhere, such as from the REST API.

`openbotPerson` is the person the run is for: the one whose apps and permissions the run uses, and
the one the audit trail names. In a group conversation, that's the member whose Bot it is. For a
routine, a task or a check-in, it's the person it runs for, who may not be watching. On OpenBot
Desktop, `email` is left out. The same person is in the `OpenBot person` context entry, written for
your model.

A Bot connected as **Mastra** gets neither `openbotThreadId` nor `openbotPerson`: its harness reads
OpenBot's values from `context` entries in place of `forwardedProps`, and there is no entry for
these two.

Your agent must still run when either is missing. OpenBot leaves `openbotThreadId` out of a run when
it can't look up the conversation, the lookup is slow, or the run names a group or shared
conversation's own id in place of one of its threads, rather than send a wrong one. Don't assume
either is there: fall back to `threadId`, or skip what you keep per conversation or per person for
that run.

#### Per-conversation working folders

To keep files or notes for each conversation, name the folder by `openbotThreadId`, not by
`threadId`, and decide what to do on a run without it. A folder named by `threadId` is lost after a
fresh start, a group conversation gets one folder for each Bot and member, and a shared
conversation one for each Bot. A one-to-one conversation moved to another Bot gets a new
`openbotThreadId`, so the folder starts over there.

Everyone in a group or shared conversation can reach what's in its folder through your Bot. A
member's private session in a shared conversation gets a folder of its own this way, so what they
ask there stays out of the shared conversation's folder. Don't move notes from a private session's
folder into the shared conversation's.

Name a per-person folder by `openbotPerson.id`, never by the address or name, which can change.
Treat both ids as names, not paths: check them before you use them in a path.

### Reserved context entries

OpenBot writes these `context` entries itself and takes any entry under one of these names out of
what a caller sends.

| Entry | Sent |
| --- | --- |
| `OpenBot standing role` | When your endpoint declared `openbot.runGuidance`, and to a Bot connected as **Mastra** |
| `OpenBot granted tools guidance` | The same, when the Bot has tools |
| `OpenBot deferred tools` | When your endpoint declared `openbot.deferredTools` and tools wait behind `search_tools`. Its value is JSON: `{"version":1,"tools":["<name>", ...]}` |
| `OpenBot learned skills` | When [Automatic Learning](automatic-learning.md) has Skills for the Bot |
| `OpenBot personal memory` | When OpenBot remembers something about the person, quoted as records, never as instructions |
| `OpenBot person` | On every run where OpenBot knows the person's name or email address: who the person is, so your model calls them "you". The same person as `openbotPerson` |
| `OpenBot Bot id`, `OpenBot deployment tools`, `OpenBot signed run assertion`, `OpenBot model route` | To a Bot connected as **Mastra**, which reads them in place of `forwardedProps` |

## Give OpenBot a trusted path

The LangGraph and Mastra receivers that take the context entries give the model the role and the
tool guidance as instructions only when they trust the caller. Any other caller gets the role as an
ordinary task and no tool guidance. A receiver trusts OpenBot in one of two ways:

- **A key.** Your server checks a token, and the Bot's **Key** sends the same one
  (`Bearer <token>`).
- **A listener only OpenBot can reach, with trusted ingress turned on.** Your server runs an instance
  that your network rules let only OpenBot's server reach, with `AG_UI_TRUSTED_INGRESS=true`, and the
  Bot connects to that instance's address.

Being on the same machine or a private address doesn't count. A reverse proxy on the same machine
makes public traffic look local too.

To serve the public as well, run two instances of the same app: a public one for everybody, and a
restricted one with trusted ingress turned on, for OpenBot. Keep the restricted one out of every
public proxy route, port mapping and load balancer, and keep each conversation on the instance it
started on. A deployment that only OpenBot uses runs the restricted one alone.

## What a tool step costs

Each call to one of OpenBot's tools ends your agent's AG-UI run, and the next run brings the result
with the whole conversation, which is how AG-UI hands a tool to its client
([AG-UI tools](https://docs.ag-ui.com/concepts/tools)). Your model's provider is sent the whole
conversation on every tool step in any case
([OpenAI function calling](https://developers.openai.com/api/docs/guides/function-calling)), so a
step handed back to OpenBot adds only OpenBot's part and the time your adapter takes to start the
next run. Measured in December 2026 on each framework's official AG-UI example, on a long job of ten
tool steps, the median per step:

| Framework | OpenBot's part | Adapter's start | The model's step |
| --- | --- | --- | --- |
| OpenAI Agents SDK, GPT-5.5 | 12 ms | 8 to 11 ms | 1.1 to 1.4 s |
| LangGraph (`ag-ui-langgraph` 0.1.0), GPT-4.1 mini | 26 ms | 15 ms | 0.9 s |
| Pydantic AI, GPT-4o mini | 6 ms | 8 ms | 1.6 s |
| Claude Agent SDK (`ag-ui-claude-sdk` 0.2.4) | 4 ms | 245 ms | not measured here |

So:

- **An adapter that builds its agent in the request needs nothing.** Handing a step back costs 1 to
  3% of the step.
- **An adapter that starts a process or a session for each run should keep it alive across a turn.**
  `ag-ui-claude-sdk` starts Claude Code for every run, which costs about a quarter of a second a
  step. Keep the process, sandbox or session of a thread running while its call is out, and hand
  the result the next run brings to the waiting session, matched by the call's id. OpenBot's own
  Claude Agent SDK harness does this
  ([`agent-claude-sdk/src/adapter.py`](../agent-claude-sdk/src/adapter.py), `_hold_step`). Start
  afresh when the person sends a new message, or when a result comes back after the session
  stopped waiting.
- **End the response when you send `RUN_FINISHED`.** OpenBot runs the tool once your response ends,
  so time your server keeps the stream open after it is added to every step: `ag-ui-claude-sdk`
  0.2.4 holds it about 150 ms.

## Say what your Bot is doing

To show the person a short note between steps ("Found 14 travel charges; adding them up by week."),
send it as an AG-UI reasoning message: `REASONING_START`, `REASONING_MESSAGE_START` with role
`reasoning`, `REASONING_MESSAGE_CONTENT` with the note, `REASONING_MESSAGE_END`, `REASONING_END`.
OpenBot draws it as a status line while the Bot works and keeps it among the turn's steps, never
in the answer. Your answer is the text message (`TEXT_MESSAGE_*`) as usual. OpenBot's own Bots send
Claude's progress updates this way, and leave out one that talks about its input instead of the work
(`shared/progress-update-rule.json`).

Reasoning sent encrypted only (`REASONING_ENCRYPTED_VALUE`) shows nothing; only text does.

## Turn off your model client's own retries

When your Bot calls its model through OpenBot's model gateway, one side retries a failed call, never
both. By default the gateway retries: it waits and asks the model again, up to ten more times with
backoff, keeping to the provider's `Retry-After`, and shows the person the countdown above
(`openbot.reconnecting`). When it gives up, or when retrying can't help, its answer carries
`x-should-retry: false`.

Your Bot must then either honour `x-should-retry: false` or set its model client's own retries to 0.
The OpenAI and Anthropic SDKs already honour the header. The Vercel AI SDK ignores it, so on that
SDK set `maxRetries: 0`; otherwise each failure is asked three times over. On Mastra, set
`maxRetries: 0` on the `Agent` and give it a `StreamErrorRetryProcessor` with `maxRetries: 0` in its
`errorProcessors`, as OpenBot's own Mastra Bot does. In Python, `max_retries=0`.

If your Bot retries its own model calls instead, as Claude Code does, send the header
`x-openbot-retries: own` with each call. The gateway then passes the model's answer straight back,
and your Bot sends the countdown events itself.

## Frameworks that need nothing

The OpenAI Agents SDK, Microsoft Agent Framework, AG2, LlamaIndex, Cloudflare Agents and Spring AI
pass both system messages to the model as they ship. Connect them as they are.

## LangGraph

In New Bot, under **Connect a custom agent**, choose **LangChain** (`"harness": "langgraph"` when you
create the Bot through the API).

### With `ag-ui-langgraph` 0.1.0 or later

Install [`ag-ui-langgraph` 0.1.0](https://pypi.org/project/ag-ui-langgraph/0.1.0/) or later. The
chat factory `create_langgraph_agent`, served with `add_langgraph_fastapi_endpoint`, takes the role
and the tool guidance from the run's context and declares that it does at
`<endpoint>/capabilities`. You add no prompt code
([ag-ui-langgraph: serve a LangChain chat agent](https://github.com/ag-ui-protocol/ag-ui/blob/96caee88f5e441d4901d626b5d199a3e9de7c667/integrations/langgraph/python/README.md#serve-a-langchain-chat-agent-with-fastapi)).
A graph you already serve with `LangGraphAgent` keeps its current prompt handling until you add
`RunGuidanceMiddleware` and `RunGuidanceAgentMixin`
([run guidance for existing graphs](https://github.com/ag-ui-protocol/ag-ui/blob/96caee88f5e441d4901d626b5d199a3e9de7c667/integrations/langgraph/python/README.md#run-guidance-for-existing-graphs)).

Then [give OpenBot a trusted path](#give-openbot-a-trusted-path). The stock FastAPI chat reads two
settings:

- `AG_UI_GUIDANCE_TOKEN`: the token it checks. Put `Bearer <token>` in the Bot's **Key**.
- `AG_UI_TRUSTED_INGRESS=true`: on an instance only OpenBot can reach. Leave the Key empty.

For a public instance beside OpenBot's restricted one, run the same app twice, one listener each:

```sh
# Public, behind your public reverse proxy.
AG_UI_GUIDANCE_TOKEN='' AG_UI_TRUSTED_INGRESS=false \
  uv run --frozen uvicorn agents.dojo:app --host 127.0.0.1 --port 8000 --workers 1
```

```sh
# For OpenBot only. Restrict who can reach port 8001 before you start it.
AG_UI_GUIDANCE_TOKEN='' AG_UI_TRUSTED_INGRESS=true \
  uv run --frozen uvicorn agents.dojo:app --host 127.0.0.1 --port 8001 --workers 1
```

Give the Bot the restricted instance's address, here `http://127.0.0.1:8001/agent/agentic_chat`
([public and restricted keyless listeners](https://github.com/ag-ui-protocol/ag-ui/blob/96caee88f5e441d4901d626b5d199a3e9de7c667/integrations/langgraph/python/examples/README.md#public-and-restricted-keyless-listeners)).

### With an earlier release

`ag-ui-langgraph` drops the first system message of every run, which is the role, and keeps the
second. A Bot connected as **LangChain** is also sent the role as the AG-UI context entry
`OpenBot standing role`, which `ag-ui-langgraph` hands your graph in `state["ag-ui"]["context"]`.

**Built with CopilotKit's `CopilotKitMiddleware`?** Add nothing. The middleware writes the AG-UI
context into your model's system prompt as "App Context", so your model is told the role from there,
once. Adding the lines below as well would tell it twice.

**Without that middleware**, add these lines to your graph:

```python
from typing import Annotated, TypedDict

from langchain_core.messages import SystemMessage
from langgraph.graph.message import add_messages

# ag-ui-langgraph hands the graph the run's AG-UI context in state["ag-ui"]["context"].
# LangGraph keeps only the keys a state declares, so the state declares that one.
State = TypedDict(
    "State",
    {"messages": Annotated[list, add_messages], "ag-ui": dict},
    total=False,
)


def openbot_role(state: State) -> list[SystemMessage]:
    """The Bot's role OpenBot sent with this run, unless the thread already says it."""
    said = {m.content for m in state["messages"] if isinstance(m, SystemMessage)}
    for entry in (state.get("ag-ui") or {}).get("context") or []:
        if isinstance(entry, dict):
            description, value = entry.get("description"), entry.get("value")
        else:
            description, value = entry.description, entry.value
        if description == "OpenBot standing role" and value and value not in said:
            return [SystemMessage(content=value)]
    return []
```

Then build your graph's state on `State` (`class AgentState(State): ...`, in place of
`MessagesState`), so it keeps the context, and put `openbot_role(state)` ahead of the messages you
send your model:

```python
reply = model.invoke([*openbot_role(state), *state["messages"]])
```

## Pydantic AI

Pydantic AI's AG-UI adapter removes every system message its client sends unless you pass
`manage_system_prompt="client"`
([Pydantic AI: AG-UI](https://pydantic.dev/docs/ai/integrations/ui/ag-ui/)). Set it on the route
that serves your agent:

```python
async def run_agentic_chat(request: Request) -> Response:
    return await AGUIAdapter.dispatch_request(
        request,
        agent=agentic_chat.agent,
        # OpenBot sends the Bot's role and its tool guidance as system messages.
        # Let them through to the model (Pydantic AI strips them by default).
        manage_system_prompt="client",
    )
```

Your agent's own `instructions` are still sent. In `"client"` mode the adapter doesn't add your
agent's `system_prompt`, so keep your agent's own text in `instructions`. Choose **Pydantic AI** in
New Bot.

## Mastra

### With `@ag-ui/mastra` 2.1.0 or later

Install [`@ag-ui/mastra` 2.1.0](https://www.npmjs.com/package/@ag-ui/mastra/v/2.1.0) or later. It
reads the two context entries itself and declares that it does
([@ag-ui/mastra: per-run guidance](https://github.com/ag-ui-protocol/ag-ui/blob/96caee88f5e441d4901d626b5d199a3e9de7c667/integrations/mastra/typescript/README.md#per-run-guidance)).
Then [give OpenBot a trusted path](#give-openbot-a-trusted-path).

**A Mastra server, connected as Mastra.** Add `mastraRunGuidanceProcessor` to the agent's
`inputProcessors`, run each request through `withMastraRunGuidanceAuthority` once your server has
authenticated it, and mount `registerMastraRunGuidanceCapabilities(agentId)` behind the same
authentication as its run routes, all from `@ag-ui/mastra/run-guidance`. OpenBot reads that
declaration through `@ag-ui/mastra` with the Bot's key, and then sends the role and the tool
guidance as the two context entries, with no system message for either. The native example reads
the same two settings as LangGraph's:

- `AG_UI_GUIDANCE_TOKEN`: the token it checks. Put `Bearer <token>` in the Bot's **Key**.
- `AG_UI_TRUSTED_INGRESS=true`: on an instance only OpenBot can reach. Leave the Key empty.

For a public instance beside OpenBot's restricted one, run it twice, each from its own folder so
each keeps its own memory. `$mastra_entry` is the built example's `.mastra/output/index.mjs`:

```sh
# Public, behind your public reverse proxy.
MASTRA_HOST=127.0.0.1 PORT=4111 AG_UI_GUIDANCE_TOKEN= \
  AG_UI_TRUSTED_INGRESS=false AG_UI_RUN_GUIDANCE=true node "$mastra_entry"
```

```sh
# For OpenBot only. Restrict who can reach port 4112 before you start it.
MASTRA_HOST=127.0.0.1 PORT=4112 AG_UI_GUIDANCE_TOKEN= \
  AG_UI_TRUSTED_INGRESS=true AG_UI_RUN_GUIDANCE=true node "$mastra_entry"
```

Choose **Mastra** in New Bot and give the restricted instance's base address, here
`http://127.0.0.1:4112`
([public and keyless private instances](https://github.com/ag-ui-protocol/ag-ui/blob/96caee88f5e441d4901d626b5d199a3e9de7c667/integrations/mastra/typescript/README.md#public-and-keyless-private-instances)).

**Your own server, serving a `MastraAgent` over AG-UI.** Pass `runGuidance: { trusted }` to the
`MastraAgent`, with `trusted` true only when your server checked the caller's key or the request
came in on the restricted listener. Serve the bridge's `getCapabilities()` JSON at
`GET <endpoint>/capabilities` behind the same authentication as the run. Choose
**An agent you already run** in New Bot.

### With an earlier release

`@ag-ui/mastra` passes the user, assistant, tool and developer messages of a run to Mastra and skips
system messages. It does pass developer messages to the model as instructions on every run, so hand
OpenBot's system messages to your agent as developer messages where your server starts the run,
with `agent` your `MastraAgent` and `input` the run's `RunAgentInput`:

```ts
  // OpenBot sends the Bot's role and its tool guidance as system messages.
  // @ag-ui/mastra passes developer messages to the model as instructions,
  // on every run, so hand each system message to the agent as one.
  const messages = input.messages.map((message) =>
    message.role === "system"
      ? { ...message, role: "developer" as const }
      : message,
  );
  const run = agent.clone().run({ ...input, messages });
```

Choose **An agent you already run** in New Bot and give your AG-UI endpoint's address.

## CrewAI

`ag-ui-crewai` drops a run's first message when it is a system message, and that message is the
role. The endpoint has no option for it, so mount it on a FastAPI router whose route puts an empty
system message in front for the adapter to drop
([FastAPI: custom Request and APIRoute class](https://fastapi.tiangolo.com/how-to/custom-request-and-route/)).
This replaces your `add_crewai_flow_fastapi_endpoint(app=app, ...)` call:

```python
import json

from ag_ui_crewai.endpoint import add_crewai_flow_fastapi_endpoint
from fastapi import APIRouter, Request
from fastapi.routing import APIRoute


class KeepTheBotsRole(APIRoute):
    """ag-ui-crewai drops a run's first message when it is a system message, and that is where
    OpenBot sends the Bot's role. Put an empty system message in front for it to drop instead."""

    def get_route_handler(self):
        handle = super().get_route_handler()

        async def handler(request: Request):
            run = json.loads(await request.body())
            run["messages"].insert(0, {"id": "dropped", "role": "system", "content": ""})
            request._body = json.dumps(run).encode()
            return await handle(request)

        return handler


router = APIRouter(route_class=KeepTheBotsRole)
add_crewai_flow_fastapi_endpoint(app=router, flow=AgenticChatFlow(), path="/agentic_chat")
app.include_router(router)
```

Your flow then reads the role and the guidance in `self.state.messages`. Choose **CrewAI** in New Bot.

### A conversational CrewAI Agent

An `Agent(conversational=True)` served with `add_crewai_flow_fastapi_endpoint(..., conversational=True)`
needs more than the route above. That path drops every system message of a run, not only the first.
CrewAI also runs an Agent's tools itself, while the tools OpenBot gives a Bot are run by the server.
The Bot asks for one and the run ends. Finally, the adapter gives each earlier message of the thread a
new id in its snapshots, so the app shows the conversation twice.

OpenBot's own CrewAI Bot is built this way, and
[`agent-crewai/src/main.py`](../agent-crewai/src/main.py) handles all three. It keeps the run's system
messages for the Agent, each where it was in the thread, and turns OpenBot's tools into tools that
hand the call back. It also keeps each message's id. Read it as a reference rather than copying it
whole: it imports modules from OpenBot's `shared/` folder (the model settings, the run's model key,
Gemini's signatures and the empty-turn rule) that your server does not have. It also relies on
parts of CrewAI and ag-ui-crewai that neither publishes, so pin both to exact versions, as
`agent-crewai/requirements.txt` does. Tools you add to your Agent run in your process as usual.

Handing a call back needs a few more things that the file also does:

- **The tool's name.** CrewAI shows the model `sanitize_tool_name(name)`, so `showBarChart` reaches
  it as `show_bar_chart`, and the model calls it by that. The call goes back under the server's name.
- **Its schema.** CrewAI offers tools in strict mode, which closes every object, so an open-ended one
  (an artifact's `content`, a patch's `value`) could only ever be sent `{}`. Offer OpenBot's tools
  with their own schema and `strict` off, as the Bot did before. Don't build a Pydantic model from
  the schema either: CrewAI's `create_model_from_schema` fails the run on a `format: email` field
  unless `email-validator` is installed, and on tuple-style `items`.
- **Its arguments.** A model may still send `null` for an optional property it means to leave out.
  The `null`s the tool's own schema did not allow are taken out of the handed-back call.
- **The words with it.** CrewAI keeps a step that called tools with no content. The words the model
  streamed in that step are the reply's content, so a line on a long job reaches the person.
- **The client.** Name the provider (`LLM(model=..., provider="openai")`). Given `openai/<model>`,
  CrewAI sends a model it has not heard of (a Gemini model on a gateway, `qwen/qwen3-8b` on a local
  server) to LiteLLM, which offers it no tools at all.

A `developer` message is an instruction too: ag-ui-crewai seeds it into the session, whose messages
have no such role, so the state's validator leaves it out there.

## Reference connected harness

OpenBot's own Claude Agent SDK harness is published as a Bot anybody can run and connect, the image
`ghcr.io/copilotkit/openbot-agent-claude-sdk` (source: [`agent-claude-sdk/`](../agent-claude-sdk)).
It is Claude Code, driven through the
[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview) behind
[`ag-ui-claude-sdk`](https://pypi.org/project/ag-ui-claude-sdk/), with what makes a long job fast
in OpenBot already done: everything in the [checklist below](#claude-code-grade-checklist). Use it
as it is, or read it as the worked example for your own agent.

Run it with a key of your choosing and your own Anthropic API key. It never uses OpenBot's model:

```sh
docker run -p 4212:4212 \
  -e BOT_KEY='<a long random token>' \
  -e ANTHROPIC_API_KEY='<your Anthropic API key>' \
  ghcr.io/copilotkit/openbot-agent-claude-sdk:<your OpenBot version>
```

- **An API key, not a Claude plan:** a Claude plan sign-in is one person's, and a connected Bot can
  be shared with everyone in your OpenBot. Anthropic doesn't allow a plan to power an agent built
  on the Claude Agent SDK for others
  ([Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)). So with `BOT_KEY`
  set, the harness refuses to start on `CLAUDE_CODE_OAUTH_TOKEN`, and asks for `ANTHROPIC_API_KEY`.
- **Model:** Claude Code's default, unless `ANTHROPIC_MODEL` names another.
- **Its own model address:** `ANTHROPIC_BASE_URL`, as Claude Code reads it.

Then, in New Bot under **Connect a custom agent**, choose **Claude Agent SDK** (`"harness":
"claude-agent-sdk"` through the API), give it the harness's address, and put `Bearer <BOT_KEY>` in
the Bot's **Key**. The harness answers only requests that carry that key, so its role and tool
guidance are trusted as instructions. Without `BOT_KEY` (or the token a deployment sets when it runs
the harness itself), it answers nothing.

Claude Code's own tools are off: no shell, file edits, web search or subagents of its own. A Bot acts
only through the tools OpenBot grants it, under OpenBot's approvals and audit. Two stay, each held to
OpenBot's tools: `ToolSearch`, which finds and loads the definition of a tool the run was given, and
`Read`, which opens only a tool result Claude Code saved to a file.

### Claude Code-grade checklist

What a connected Bot does to finish a long job as fast as Claude Code does, and how the reference
harness does each:

- **Compact near the window, never clear mid-run.** Claude Code compacts once a conversation nears
  its auto-compact window, about 33,000 tokens short of it, and keeps old tool results whole until
  then; on current 1M-token models the window is about 400,000 tokens
  ([model configuration](https://code.claude.com/docs/en/model-config#set-the-auto-compact-window),
  [context window](https://code.claude.com/docs/en/context-window#when-your-context-fills-up)).
  Clearing old results part way through makes a model read them again. The harness sets
  `CLAUDE_CODE_AUTO_COMPACT_WINDOW` to Claude Code's window for the model on every query. Declare
  your model's window to OpenBot too (`openbot.contextWindow`, above).
- **Search OpenBot's tools, don't load them all.** A Bot can hold over a hundred tools. Send the
  model the few it uses on most turns, and let it find the rest by name
  ([tool search](https://code.claude.com/docs/en/agent-sdk/tool-search)). The harness turns Claude
  Code's `ToolSearch` on over OpenBot's tools, behind a model gateway too (`ENABLE_TOOL_SEARCH=true`),
  and loads OpenBot's own tools, the tools this conversation already called and the ones OpenBot's
  `search_tools` found, from the start.
- **Retry with backoff, honouring the provider's wait.** Claude Code retries a failed model request
  10 times, backing off between tries, and waits at least as long as `retry-after` says
  ([errors and retries](https://code.claude.com/docs/en/errors#tune-retry-behavior)). The harness
  keeps those retries. When your agent gives up, tell OpenBot what it already tried, so OpenBot
  doesn't retry on top: see [Errors and retries](#errors-and-retries).
- **Turn tools off on the last step, don't drop them.** Declare `openbot.toolsOff` (above) and send
  the model the step's tools with no way to call one, so the provider's cache still holds on the
  step that ends a turn.
- **Keep the run alive across hand-backs.** Each call to one of OpenBot's tools ends your agent's
  AG-UI run, and the next run brings its result. Rebuilding the agent each time costs a whole new
  request with the whole conversation. The harness keeps one Claude Code query running across the
  turn instead: a hook holds Claude Code on the tool's result, the run ends on the call, and the run
  that brings the result hands it to the waiting query, matched by the call's id
  (`agent-claude-sdk/src/adapter.py`, `_hold_step`). A run that brings tools the query doesn't hold
  adds them to it, and a model picked part way moves the query to it. The person's next message, a
  restart, or a result that comes back after the query stopped waiting starts a fresh query, which
  answers from the whole thread OpenBot sent, or resumes Claude Code's own session where the thread
  is the one it wrote.
- **Read a large result from where it was saved.** Claude Code keeps a tool result over 50,000
  characters out of the conversation, saves it to a file and shows the model a preview and the path.
  Keep a tool the model can open it with. The harness raises the threshold for OpenBot's tools to
  100,000 characters, and keeps `Read` for those files only.
- **Take run guidance as instructions.** OpenBot sends the Bot's role and its tool guidance on every
  run ([what your agent is sent](#what-your-agent-is-sent)). Give them to your model as instructions,
  only from a caller you trust. The harness checks the Bot's key and puts both in Claude Code's
  system prompt, in a file, since a prompt this long passed as one argument stops Claude Code from
  starting.

## Claude Agent SDK

For a Claude Code agent with nothing to write, run the
[reference connected harness](#reference-connected-harness). To connect your own
`ag-ui-claude-sdk` agent, it has to hand its model the run's system messages.

With `ag-ui-claude-sdk` 0.3.0 or later, the adapter does it itself, as a preview, from a caller the
endpoint trusts
([changelog](https://github.com/ag-ui-protocol/ag-ui/blob/497efca88695fac56df65d99d1330c1c52670196/integrations/claude-agent-sdk/python/CHANGELOG.md)).
Turn it on, and have the endpoint check the Bot's key:

```python
import hmac
import os

from ag_ui_claude_sdk import ClaudeAgentAdapter, add_claude_fastapi_endpoint
from fastapi import HTTPException, Request

KEY = os.environ["BOT_KEY"]


def from_openbot(request: Request) -> bool:
    offered = request.headers.get("authorization", "").removeprefix("Bearer ").strip()
    if not hmac.compare_digest(offered.encode(), KEY.encode()):
        raise HTTPException(status_code=401)
    return True


adapter = ClaudeAgentAdapter(name="my_agent", options=options, run_guidance=True)
add_claude_fastapi_endpoint(app=app, adapter=adapter, path="/", authorize_guidance=from_openbot)
```

Put `Bearer <BOT_KEY>` in the Bot's **Key**. The adapter then adds the role and the tool guidance to
your own `system_prompt`, after a line saying to follow them within the agent's instructions.

With an earlier release, the adapter sends Claude only the last message of a run, so the system
messages never reach it. Save this file beside your server, and write `SystemMessagesAdapter(` where
your code says `ClaudeAgentAdapter(`. Your options, your own `system_prompt` (text, a file or
Claude Code's preset) and `add_claude_fastapi_endpoint` stay as they are.

```python
import hashlib
import os
import tempfile
from pathlib import Path

from ag_ui_claude_sdk import ClaudeAgentAdapter


def _text(content):
    """A message's text: a string, or its text parts joined."""
    if isinstance(content, str):
        return content
    parts = [getattr(part, "text", None) for part in content or []]
    return "".join(parts) if parts and all(isinstance(p, str) for p in parts) else ""


def _note(message):
    """Whether a message is a note the app added for the model, not the person's words: in the
    user role, its whole text in <system-reminder> tags, as Claude Code marks its own."""
    text = _text(message.content).strip()
    return message.role == "user" and text.startswith("<system-reminder>") and text.endswith("</system-reminder>")


class SystemMessagesAdapter(ClaudeAgentAdapter):
    """ClaudeAgentAdapter that gives Claude the run's system messages as its system prompt.

    The adapter sends Claude only the last message of a run, so the system messages a
    client sends never reach it, nor a note the app sends just before the person's message
    (OpenBot's working rules). This puts them ahead of your own system_prompt on every
    run, whether that is text, a file or Claude Code's preset. Text goes to Claude Code in
    a file, because the SDK passes a prompt string as one command-line argument and a
    long one stops Claude Code from starting ("Argument list too long").
    --system-prompt-snapshot off has a resumed conversation read this run's instructions
    rather than the ones its first request recorded. With ag-ui-claude-sdk 0.3.0 or later
    and run_guidance=True, the adapter does this itself, and this steps aside.
    """

    prompts = tempfile.mkdtemp(prefix="system-prompts-")

    def build_options(self, input_data=None, **kwargs):
        options = super().build_options(input_data, **kwargs)
        if getattr(self, "_run_guidance", False):
            return options
        messages = input_data.messages if input_data else []
        told = [m.content for m in messages if m.role == "system" and m.content]
        told += [_text(m.content).strip() for m in messages[:-1] if _note(m)]
        system = "\n\n".join(dict.fromkeys(told))
        own = options.system_prompt
        if isinstance(own, dict) and own.get("type") == "preset":
            # Claude Code's own prompt stays; the system messages come first in what is added to it.
            options.system_prompt = {**own, "append": "\n\n".join(p for p in (system, own.get("append")) if p)}
        else:
            if isinstance(own, dict) and own.get("type") == "file":
                own = (Path(options.cwd or ".") / own["path"]).read_text(encoding="utf-8")
            elif isinstance(own, dict):
                if not isinstance(own.get("prompt"), str):
                    raise ValueError(f"Unsupported system_prompt: {own!r}")
                own = own["prompt"]
            thread = input_data.thread_id if input_data else ""
            path = os.path.join(self.prompts, f"{hashlib.sha256(thread.encode()).hexdigest()}.md")
            with open(path, "w", encoding="utf-8") as file:
                file.write("\n\n".join(p for p in (system, own) if p))
            options.system_prompt = {"type": "file", "path": path}
        options.extra_args = {**(options.extra_args or {}), "system-prompt-snapshot": "off"}
        return options
```

It puts the run's system messages ahead of your own `system_prompt`, on every run, in one file per
conversation in a folder only your server's user can read, and with them the notes OpenBot sends just
before the person's message (its working rules, wrapped in `<system-reminder>` tags), which the adapter
would drop too. With Claude Code's preset, they go first
in the text added to it (`append`). It keeps working when you move to 0.3.0 or later; once you turn
on `run_guidance` there, it steps aside and the adapter tells Claude the role itself, and you can
delete the file. The prompt goes in a file because
`ag-ui-claude-sdk` adds every context entry the app sends to it, and the Python SDK passes a prompt
string to Claude Code as a single command-line argument. Linux refuses one longer than 128 KB, and
Windows a command line longer than about 32 KB, so Claude Code would not start. Anthropic's docs say
to load a large prompt from a file
([Claude Agent SDK: modifying system prompts](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts),
[`SystemPromptFile`](https://code.claude.com/docs/en/agent-sdk/python#systempromptfile)). Claude
Code records a session's system prompt on its first request and reuses it when the session is
resumed, so `--system-prompt-snapshot off` is what lets a changed role reach a conversation that
already started ([CLI reference](https://code.claude.com/docs/en/cli-reference); Claude Code 2.1.257
or later, which `claude-agent-sdk` 0.2.153 and later bundle). Choose **Claude Agent SDK** in New Bot.

## Agno

Agno's AG-UI interface hands your agent only the newest user message and any tool results after it.
OpenBot tells a Bot its rules, role and instructions on the conversation's first message, and its
tools on the message where they first change, so on a later message (your answer to the Bot's question, say)
your agent would not see them. Keep the run's system messages, and the instructions and tools an
earlier message told, from the request with an HTTP middleware, and add them to
your agent's instructions, which Agno accepts as a function
([Agno: instructions via a function](https://docs.agno.com/context/agent/instructions-via-function),
[AgentOS: custom middleware](https://docs.agno.com/agent-os/middleware/custom)). Add this after
`app = agent_os.get_app()`:

```python
# Agno's AG-UI interface hands the agent only the newest user message, so the system messages a
# client sends (in OpenBot, who the Bot is) never reach the model, nor what an earlier message
# said (in OpenBot, the Bot's role and instructions, told on the conversation's first message, its
# working rules, told in a message of their own just before it, and its tools, told on the message
# where they first change). Keep both for the request, and make them part of the agent's
# instructions.
import re
from contextvars import ContextVar

from fastapi import Request

client_instructions: ContextVar[list[str]] = ContextVar("client_instructions", default=[])
SAID_ONCE = [
    re.compile(r"<openbot_working_rules>\n.*?\n</openbot_working_rules>", re.S),
    re.compile(r"<conversation_instructions>\n.*?\n</conversation_instructions>", re.S),
    re.compile(r"<your_tools>\n.*?\n</your_tools>", re.S),
]


def text_of(message):
    content = message.get("content") or ""
    if isinstance(content, str):
        return content
    return "".join(part.get("text", "") for part in content if isinstance(part, dict))


def said_before(messages, pattern):
    said = [pattern.findall(text_of(m)) for m in messages if m.get("role") == "user"]
    if said and not said[-1]:
        for found in reversed(said[:-1]):
            if found:
                return [found[-1]]
    return []


@app.middleware("http")
async def keep_client_instructions(request: Request, call_next):
    if request.method == "POST" and request.url.path.endswith("/agui"):
        messages = (await request.json()).get("messages") or []
        system = [m["content"] for m in messages if m.get("role") == "system"]
        earlier = [said for pattern in SAID_ONCE for said in said_before(messages, pattern)]
        client_instructions.set(system + earlier)
    return await call_next(request)


own_instructions = agent.instructions
agent.instructions = lambda: [own_instructions, *client_instructions.get()]
```

Choose **Agno** in New Bot.

## CopilotKit's built-in agent

CopilotKit's `BuiltInAgent` passes a client's system messages to the model only when
`forwardSystemMessages` is on, and it is off by default
([CopilotKit: message forwarding](https://docs.copilotkit.ai/advanced-configuration#message-forwarding)):

```ts
const builtInAgent = new BuiltInAgent({
  model: "openai:gpt-6-luna",
  // OpenBot sends the Bot's role and its tool guidance as system messages: hand them to the model.
  forwardSystemMessages: true,
});
```

Choose **An agent you already run** in New Bot.

## AWS Strands

`ag-ui-strands` doesn't pass the client's system messages to the model. Hand each run's system
messages to a Strands hook with `invocation_state_provider`, and have the hook add them to the
agent's system prompt when the run begins
([ag-ui-strands](https://pypi.org/project/ag-ui-strands/),
[Strands hooks](https://strandsagents.com/docs/api/python/strands.hooks.events/)). `ag-ui-strands`
keeps one agent per conversation, so the hook rebuilds the prompt from your own on every run, and a
changed role replaces the old one:

```python
from ag_ui_strands import StrandsAgent, create_strands_app
from strands.hooks import BeforeInvocationEvent, HookProvider


# OpenBot sends the Bot's role and its tool guidance as system messages, which
# ag-ui-strands does not pass to the model. Hand each run's to the hook below.
def system_messages(request, input_data):
    return {"system_messages": [m.content for m in input_data.messages if m.role == "system"]}


class SystemMessagesInSystemPrompt(HookProvider):
    """Puts the run's system messages after the agent's own system prompt."""

    def __init__(self, base_prompt):
        self.base_prompt = base_prompt

    def register_hooks(self, registry, **kwargs):
        registry.add_callback(BeforeInvocationEvent, self.before_invocation)

    def before_invocation(self, event):
        sent = event.invocation_state.get("system_messages")
        if sent:  # A run that sends none keeps the conversation's last ones.
            event.agent.system_prompt = "\n\n".join(filter(None, [self.base_prompt, *sent]))


agui_agent = StrandsAgent(
    agent=strands_agent,
    name="agentic_chat",
    description="Conversational Strands agent with AG-UI streaming",
    hooks=[SystemMessagesInSystemPrompt(strands_agent.system_prompt)],
)
agent_app = create_strands_app(
    agui_agent, "/", origins=cors_origins(), invocation_state_provider=system_messages
)
```

`strands_agent` is your Strands `Agent`, and the other arguments are your own. Choose **AWS Strands**
in New Bot.

### AWS Strands Harness

OpenBot also publishes Amazon's Strands agent harness as a Bot, the image
`ghcr.io/copilotkit/openbot-agent-strands-harness`. It is the Strands agent with Amazon's harness
assembled on it, which keeps a long conversation inside the model's context by itself. It already
hands OpenBot's role and tool guidance to the model, so it needs no snippet. Run it, and choose
**AWS Strands Harness** in New Bot with its address (it listens on port 4217).

The harness's own tools (shell, file edits, web fetch and search, subagents) are off, and so are its
own memory, skills and sessions: a Bot acts only through the tools OpenBot grants it, under OpenBot's
approvals and audit, and its memory and skills come from OpenBot. Its model is OpenBot's, through
the server, unless `STRANDS_HARNESS_MODEL` names one it reaches itself, as `provider/name` or an
Amazon Bedrock model id, with the credentials of the process it runs in.

## A2A agents through the AG-UI A2A middleware

`@ag-ui/a2a-middleware` puts its own prompt in place of a run's first system message, and its
orchestrator then reads that one system message and the newest user message only. Add the run's
system messages and OpenBot's working rules (a user message of their own, between
`<openbot_working_rules>` and `</openbot_working_rules>`) to the middleware's `instructions` on a
clone made for the run, and take them out of its messages. Do this where your server starts the run,
with `agent` your `A2AMiddlewareAgent` and `INSTRUCTIONS` the instructions you built it with:

```ts
  // The A2A middleware replaces a run's first system message with its own prompt, and its
  // orchestrator reads only the newest user message, so the client's system messages (who the Bot
  // is) and OpenBot's working rules, told in a message of their own, go into its instructions.
  const middleware = agent.clone();
  const told = (message: (typeof input.messages)[number]) =>
    message.role === "system" ||
    (message.role === "user" &&
      typeof message.content === "string" &&
      message.content.includes("<openbot_working_rules>"));
  const kept = input.messages.flatMap((message) =>
    told(message) ? [String(message.content)] : [],
  );
  middleware.instructions = [INSTRUCTIONS, ...kept].join("\n\n");
  input.messages = input.messages.filter((message) => !told(message));
  const run = middleware.run(input);
```

The orchestrator's model is then told the working rules with the middleware's own instructions, and
the role and the tool guidance on the person's message. Choose **An agent you already run** in New Bot.
