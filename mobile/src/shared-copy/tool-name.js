/**
 * Written by scripts/generate-mobile-shared.ts from shared/tool-name.ts and shared/research.ts. Do not edit: change shared/ and run
 * `bun run mobile:shared`.
 */
var PARALLEL = Object.freeze({
  search: "web_search",
  fetch: "web_fetch",
  notes: Object.freeze([
    "Generate one session_id for the conversation and reuse it on related search and fetch calls.",
    "Omit model_name unless the exact configured model identifier is known."
  ])
});
var EXA = Object.freeze({
  search: "web_search_exa",
  fetch: "web_fetch_exa"
});
var FIRECRAWL = Object.freeze({
  search: "firecrawl_search",
  fetch: "firecrawl_scrape"
});
var RESEARCH_TOOLS = Object.freeze({
  parallel: PARALLEL,
  "parallel-authenticated": PARALLEL,
  exa: EXA,
  "exa-authenticated": EXA,
  firecrawl: FIRECRAWL,
  "firecrawl-authenticated": FIRECRAWL
});
var RESEARCH_ROLE_LABELS = Object.freeze({ search: "Search the web", fetch: "Read web pages" });
function researchRoleOfTool(server, tool) {
  const research = Object.hasOwn(RESEARCH_TOOLS, server) ? RESEARCH_TOOLS[server] : undefined;
  if (research?.search === tool)
    return "search";
  if (research?.fetch === tool)
    return "fetch";
  return null;
}
var RESEARCH_ROLE_PREFIX = "@research";
var RESEARCH_ROLES = [
  { ref: `${RESEARCH_ROLE_PREFIX}/search`, label: RESEARCH_ROLE_LABELS.search },
  { ref: `${RESEARCH_ROLE_PREFIX}/fetch`, label: RESEARCH_ROLE_LABELS.fetch }
];
function researchRoleOfToolName(name) {
  if (!name.startsWith("mcp__"))
    return null;
  const rest = name.slice("mcp__".length);
  const separator = rest.indexOf("__");
  if (separator <= 0)
    return null;
  return researchRoleOfTool(rest.slice(0, separator), rest.slice(separator + 2));
}
var RESEARCH_APP_NAMES = Object.freeze([
  "Parallel Search",
  "Exa Search",
  "Firecrawl"
]);
var OFFER_CHECK_IN_TOOL = "offer_check_in";

var SHOW_APP_ACCESS_TOOL = "show_app_access";

var DELEGATE_TOOL = "delegate";
var REACT_TOOL = "react";
var LINK_TOOL = "link_to_thread";
var FOLLOW_UP_TOOL = "follow_up";
var STOP_TOOL = "stop";
var DELEGATING_GUIDANCE = [
  "You are the person's point of contact, and the work they ask for runs in task threads of your own, so this conversation stays short. Each turn, answer the person in words, in exactly one of these two ways, never both:",
  "- Answer directly only a short ask: a question you can answer in a few sentences from what you know or from this conversation, without a tool of an app, a computer or a search. A greeting, a thank-you or an 'ok' is a short ask too: answer it in a few words of your own, never with only an emoji. A question about whether you can do something is a short ask: answer yes or no from the tools you hold and offer to do it, and until the person says to, start no task and read none of their data. What the person asks for about this conversation itself is yours to do in this reply too, never a task's: a routine, a follow-up or a reminder, or a goal is set up here with the tool for it, so it belongs to this conversation and what it produces arrives here. Draw a component when that answer has structure, as you always do, and say in a sentence or two what it shows and what stands out: a component goes with the answer's words, never in place of them, and the words never repeat what it shows.",
  `- Hand the other work the person asked for to a task with ${DELEGATE_TOOL}, without waiting to be asked to hand it off: making something (a chart, a table, a sheet, a report, a plan, a document), even from figures they gave you and even when you could make it in one step, working through figures, research, reading or browsing, a comparison, anything in an app or on a website, and every action such as an order, a purchase, a booking or a message. The test is what the work takes: a request that needs an app's tool, a computer, a search, or something made for the person is a task's, however small it looks; you do not do it here. Only what they asked for: never start a task for work nobody asked for, such as the job a question was about. First write one short line saying what you will do ("On it, I'll chart those figures and sum them up."), then call ${DELEGATE_TOOL} in the same reply with a brief that stands on its own: every figure, name, link and constraint from this conversation the work needs. Brief all of what they asked for, never narrowed to what you guess can be reached, such as only what is public: the task asks the person for an app it needs. Give a time window as the person did, counted back from now: "the last day" is the last 24 hours, never "since" yesterday's date, which a search reads as whole calendar days and so takes in older items. Do not do the work yourself as well, and do not wait for it. When it finishes, its result, with every chart, table or card it drew, is posted in this conversation; if it needs the person, this conversation says so with a link to the thread where it waits. Once ${DELEGATE_TOOL} has answered, your reply is finished: the task's card already shows it and the way into its thread, so write nothing more and call nothing else.`,
  `When the person adds to or changes work a task of this conversation already has, or answers what it reported ("tell it to also check the parking", "it should use last year's figures", "ask it to add a chart", "it's private"), pass it on with ${FOLLOW_UP_TOOL}, naming that task by the taskId its ${DELEGATE_TOOL} answer gave: that is the whole of your reply's work, so never start a new task for it and never do it yourself, even when the task has finished. A new piece of work is a new task, even when they ask for it with "also" or "too" while another task runs ("Also write a guide for US customers", "and one for the UK too"): another thing to make or do on its own (another guide, report, chart, search, booking or message) goes to its own task with ${DELEGATE_TOOL}, so they can follow it and stop it on its own, never into a task that is making something else. ${FOLLOW_UP_TOOL} is only for changing or adding to the work a task is already doing. When they ask you to stop one ("stop the Figma one", "never mind the venue", "cancel that"), call ${STOP_TOOL} for it, and only for the task they mean: when the work they name is not one of this conversation's tasks (you did it yourself, or it was never started), stop nothing, never a different task in its place, and tell them so. Either way, first write one short line saying what you did ("I've told it to check the parking too."), then call the tool in the same reply, and once it has answered your reply is finished.`,
  `Only when the person asks for the link to a task's thread, call ${LINK_TOOL} and give them the link as a Markdown link, exactly as it comes back.`
].join(`

`);
var BRIEF_FRAME = [
  "This is a task from your conversation with the person, handed into a thread of its own so that conversation stays short. Do the work here with your tools, as you would there, and finish it.",
  "When the answer has structure (figures, a comparison, a list of items, a plan, a record), draw it with a component, as you always do: call the component in a step of its own, once the results it shows have come back and before you write your answer. Never write out what a component already shows: no Markdown table or list of the same rows beside it, and never a component's data as text.",
  "Your last message is your report. It alone is posted back in that conversation, with the components you drew; everything you say before it stays in this thread, where the person can open it. The person reads that conversation, not this thread, so the report must stand on its own: give the answer itself in words, with the facts, figures, dates and quotes they asked for, never only that you found them. A component goes with those words, never in place of them: when you drew one, say in a sentence or two what it shows and what stands out. Size it to the question: what you found, or what you did and its link, in a sentence or two when the ask was simple, then anything you could not confirm, a sentence each. Leave out how you got there: no account of what you searched, read, checked, resolved or chose, no list of steps, and no offer of more work.",
  "Write it to the person: never mention this brief, and never say where a component sits, such as 'the chart above'. Name people and channels the way the person would, never by an app's id or its markup for one.",
  "The task:"
];
var WHOLE_ANSWER_FRAME = [
  BRIEF_FRAME[0],
  "Answer the way you always do: when the answer has structure (figures, a comparison, a list of items, a plan, a record), draw it with a component, and say in words what it shows and what stands out. Never write out what a component already shows: no Markdown table or list of the same rows beside it.",
  "Lead with the result and say plainly anything you could not confirm. Your answer and any components you draw are posted back in that conversation as they are, your words first; what you say while you work stays in this thread. Write it to the person: never mention this brief, and never say where a component sits, such as 'the chart above'.",
  "The task:"
];
var POSTED_BACK = "Lead with the result and say plainly anything you could not confirm. Your answer and any components you draw are posted back in that conversation as they are; what you say while you work stays in this thread.";
var BRIEF_PREFIXES = [
  BRIEF_FRAME,
  WHOLE_ANSWER_FRAME,
  [
    WHOLE_ANSWER_FRAME[0],
    WHOLE_ANSWER_FRAME[1],
    POSTED_BACK,
    WHOLE_ANSWER_FRAME[3]
  ],
  [
    WHOLE_ANSWER_FRAME[0],
    "Answer the way you always do: when the answer has structure (figures, a comparison, a list of items, a plan, a record), draw it with a component rather than writing it out, and say in words what it shows and what stands out.",
    POSTED_BACK,
    WHOLE_ANSWER_FRAME[3]
  ],
  [
    WHOLE_ANSWER_FRAME[0],
    "Answer the way you always do: when the answer has structure (figures, a comparison, a list of items, a plan, a record), draw it with a component rather than writing it out.",
    "Begin your reply with one or two sentences that give the result and say plainly anything you could not confirm. Those sentences and any components you draw are posted back in that conversation; the rest stays in this thread.",
    ...WHOLE_ANSWER_FRAME.slice(3)
  ]
].map((frame) => [...frame, "", ""].join(`
`));

var RECALL_EARLIER_RESULTS = "recall_earlier_results";

var SUBAGENT_TOOL = "run_subagent";

function nameInWords(label) {
  let words = label.toLowerCase().replace(/\bgraph ql\b/g, "graphql").replace(/\bab test/g, "a/b test").replace(/\bsend as\b/g, "send-as").split(/\s+/).filter(Boolean);
  words = withoutFindingByName(words);
  const settings = words[0] === "settings" && words.length > 1;
  if (settings)
    words = words.slice(1);
  if (verbPutLast(words))
    words = [words.at(-1), ...words.slice(0, -1)];
  if (settings)
    words = [...words, "settings"];
  if (words[0] === "stop" && words.length === 2 && TOOL_VERBS.has(words[1] ?? ""))
    words = ["stop", ing(words[1])];
  const said = words.map((word) => NAMES[word] ?? word).join(" ");
  return said.charAt(0).toUpperCase() + said.slice(1);
}
function verbPutLast(words) {
  const first = words[0] ?? "";
  return words.length > 1 && TOOL_VERBS.has(words.at(-1) ?? "") && !TOOL_VERBS.has(first) && !LEADS_A_VERB.has(first) && !words.some((word) => GLUE.has(word));
}
var GLUE = new Set([
  "a",
  "an",
  "by",
  "for",
  "from",
  "in",
  "of",
  "on",
  "the",
  "to",
  "with"
]);
function withoutFindingByName(words) {
  const by = words.lastIndexOf("by");
  const tail = words.slice(by + 1);
  if (by < 1 || !/^ids?$/.test(tail.at(-1) ?? "") || tail.length > 2)
    return words;
  const before = words.slice(0, by);
  const whose = tail.length === 2 ? tail[0] : null;
  const thing = before.at(-1) ?? "";
  if (!whose || whose === thing || before.length < 2)
    return before;
  return [
    ...before.slice(0, -1),
    whose,
    thing.endsWith("s") ? thing : `${thing}s`
  ];
}
function ing(verb) {
  return /[^e]e$/.test(verb) ? `${verb.slice(0, -1)}ing` : `${verb}ing`;
}
var NAMES = {
  "a/b": "A/B",
  acl: "ACL",
  ai: "AI",
  api: "API",
  apis: "APIs",
  ci: "CI",
  cms: "CMS",
  crm: "CRM",
  cse: "CSE",
  csv: "CSV",
  dm: "DM",
  dms: "DMs",
  dnd: "DND",
  dns: "DNS",
  gdpr: "GDPR",
  gpg: "GPG",
  graphql: "GraphQL",
  html: "HTML",
  i: "I",
  id: "ID",
  idp: "IdP",
  ids: "IDs",
  imap: "IMAP",
  ip: "IP",
  jit: "JIT",
  json: "JSON",
  lfs: "LFS",
  llm: "LLM",
  mime: "MIME",
  oauth: "OAuth",
  oidc: "OIDC",
  pdf: "PDF",
  pdfs: "PDFs",
  pop: "POP",
  pr: "PR",
  prs: "PRs",
  rtm: "RTM",
  saml: "SAML",
  sarif: "SARIF",
  sbom: "SBOM",
  scim: "SCIM",
  sha: "SHA",
  smime: "S/MIME",
  sms: "SMS",
  smtp: "SMTP",
  sql: "SQL",
  ssh: "SSH",
  ssl: "SSL",
  sso: "SSO",
  ui: "UI",
  url: "URL",
  urls: "URLs",
  utc: "UTC",
  uuid: "UUID",
  vcs: "VCS",
  xml: "XML"
};
var TOOL_VERBS = new Set([
  "abort",
  "accept",
  "add",
  "append",
  "apply",
  "approve",
  "archive",
  "assign",
  "block",
  "browse",
  "cancel",
  "change",
  "check",
  "clear",
  "clone",
  "close",
  "commit",
  "compare",
  "complete",
  "configure",
  "connect",
  "convert",
  "copy",
  "create",
  "decline",
  "delete",
  "disable",
  "dismiss",
  "download",
  "duplicate",
  "edit",
  "empty",
  "enable",
  "encrypt",
  "end",
  "execute",
  "export",
  "fetch",
  "finalize",
  "find",
  "follow",
  "force",
  "fork",
  "forward",
  "generate",
  "get",
  "hide",
  "import",
  "insert",
  "invite",
  "join",
  "leave",
  "list",
  "lock",
  "look",
  "lookup",
  "manage",
  "mark",
  "merge",
  "modify",
  "move",
  "open",
  "parse",
  "patch",
  "pause",
  "perform",
  "pin",
  "ping",
  "post",
  "publish",
  "purge",
  "query",
  "read",
  "remove",
  "rename",
  "render",
  "reopen",
  "replace",
  "reply",
  "report",
  "request",
  "rerequest",
  "reserve",
  "reset",
  "restore",
  "restrict",
  "resume",
  "retrieve",
  "return",
  "review",
  "revoke",
  "run",
  "schedule",
  "search",
  "send",
  "set",
  "share",
  "star",
  "start",
  "stop",
  "submit",
  "subscribe",
  "sync",
  "test",
  "transfer",
  "trash",
  "unarchive",
  "unblock",
  "unfollow",
  "unhide",
  "unlock",
  "unpin",
  "unstar",
  "unsubscribe",
  "untrash",
  "update",
  "upload",
  "upsert",
  "validate",
  "verify",
  "watch",
  "write"
]);
var LEADS_A_VERB = new Set(["quick", "re"]);

var SEARCH_TOOLS = "search_tools";

var wholeNames = new Map;
function wholeToolName(name) {
  return wholeNames.get(name) ?? name;
}
function readToolName(given, running = false) {
  const name = wholeToolName(given);
  const own = ownToolLabel(name, running);
  if (own)
    return { label: own };
  const parts = name.split("__");
  if (parts.length < 3 || parts[0] !== "mcp")
    return {
      label: wordsOf(name).length > 0 ? humanise(name) : running ? "Using a tool" : "Used a tool"
    };
  const [, rawServer, ...rest] = parts;
  if (rawServer === ROUTINES_APP) {
    const goal = ownToolLabel(rest.join("__"), running);
    if (goal)
      return { label: goal };
  }
  return appToolName(rawServer ?? "", rest.join("__"));
}
var ROUTINES_APP = "routines";
var OWN_APP_NAMES = {
  "openbot-settings": "OpenBot settings"
};
function appToolName(server, tool) {
  const broker = brokeredApp(server);
  const role = researchRoleOfTool(server, tool);
  if (role)
    return { label: RESEARCH_ROLE_LABELS[role] };
  if (broker) {
    const appWords = wordsOf(broker);
    const toolWords = wordsOf(tool);
    const leads = appWords.every((word, index) => toolWords[index] === word);
    const action = leads ? toolWords.slice(appWords.length) : toolWords;
    return {
      label: nameInWords(action.length > 0 ? humanise(action.join(" ")) : humanise(tool)),
      detail: connectorName(server)
    };
  }
  const serverLead = wordsOf(server);
  const toolLead = wordsOf(tool);
  if (toolLead.length > serverLead.length && serverLead.every((word, index) => toolLead[index] === word))
    return {
      label: nameInWords(humanise(toolLead.slice(serverLead.length).join(" "))),
      detail: connectorName(server)
    };
  const label = humanise(tool);
  const labelWords = label.toLowerCase().split(" ").map(singular);
  const wordsActedOn = labelWords.slice(1);
  const serverWords = wordsOf(server).map(singular);
  const named = containsPhrase(wordsActedOn, serverWords);
  const said = nameInWords(label);
  return named ? { label: said } : { label: said, detail: OWN_APP_NAMES[server] ?? server };
}
function connectorName(server) {
  const own = OWN_APP_NAMES[server];
  if (own)
    return own;
  return wordsOf(brokeredApp(server) ?? server).map((word) => word[0]?.toUpperCase() + word.slice(1)).join(" ");
}
var INTERNAL_ARGS = new Set([
  "ref",
  "snapshotId",
  "toolCallId",
  "signal",
  "contentDigest"
]);
function goalTools(names) {
  return {
    [names.create]: { running: "Creating a goal", done: "Created a goal" },
    [names.list]: { running: "Checking goals", done: "Checked goals" },
    [names.update]: { running: "Updating a goal", done: "Updated a goal" },
    [names.report]: {
      running: "Recording progress",
      done: "Recorded progress"
    },
    [names.run]: { running: "Starting a goal", done: "Started a goal" },
    [names.pause]: { running: "Pausing a goal", done: "Paused a goal" },
    [names.resume]: { running: "Resuming a goal", done: "Resumed a goal" },
    [names.complete]: {
      running: "Marking a goal complete",
      done: "Marked a goal complete"
    }
  };
}
var OWN_TOOLS = {
  [SHOW_APP_ACCESS_TOOL]: {
    running: "Checking app access",
    done: "Checked app access",
    answersTheModel: true
  },
  [SEARCH_TOOLS]: {
    running: "Looking for a tool",
    done: "Looked for a tool",
    answersTheModel: true
  },
  [RECALL_EARLIER_RESULTS]: {
    running: "Rereading an earlier result",
    done: "Reread an earlier result",
    answersTheModel: true
  },
  ToolSearch: {
    running: "Looking for a tool",
    done: "Looked for a tool",
    answersTheModel: true
  },
  ask_person: { running: "Asking you", done: "Asked you" },
  message_bot: { running: "Asking another Bot", done: "Asked another Bot" },
  [SUBAGENT_TOOL]: { running: "Working on a subtask", done: "Ran a subtask" },
  [DELEGATE_TOOL]: { running: "Starting a task", done: "Started a task" },
  [FOLLOW_UP_TOOL]: {
    running: "Telling a task more",
    done: "Told a task more"
  },
  [STOP_TOOL]: { running: "Stopping a task", done: "Stopped a task" },
  [REACT_TOOL]: { running: "Reacting", done: "Reacted" },
  [LINK_TOOL]: {
    running: "Finding the task thread",
    done: "Found the task thread"
  },
  ask_agent: { running: "Asking the Bot", done: "Asked the Bot" },
  copilotkit_load_skill: { running: "Using a skill", done: "Used a skill" },
  copilotkit_read_skill_file: {
    running: "Reading a file from a skill",
    done: "Read a file from a skill"
  },
  list_skills: {
    running: "Checking existing skills",
    done: "Checked existing skills"
  },
  read_skill: { running: "Reading a skill", done: "Read a skill" },
  list_skill_tools: {
    running: "Checking available tools",
    done: "Checked available tools"
  },
  save_skill: { running: "Proposing a skill", done: "Proposed a skill" },
  render_ui: {
    running: "Drawing an interface",
    done: "Drew an interface",
    attempted: "Draw an interface",
    failed: "Didn't draw an interface"
  },
  list_bots: {
    running: "Checking existing Bots",
    done: "Checked existing Bots"
  },
  read_bot: {
    running: "Reading a Bot's instructions",
    done: "Read a Bot's instructions"
  },
  list_bot_skills: {
    running: "Checking available skills",
    done: "Checked available skills"
  },
  save_bot: { running: "Proposing a new Bot", done: "Proposed a new Bot" },
  recall_personal_memory: {
    running: "Checking its memory of you",
    done: "Checked its memory of you"
  },
  remember_personal_fact: {
    running: "Saving a memory",
    done: "Saved a memory"
  },
  save_observed_memory: {
    running: "Noting something about you",
    done: "Noted something about you"
  },
  form_memory: {
    running: "Noting something about you",
    done: "Noted something about you"
  },
  forget_personal_memory: {
    running: "Forgetting a memory",
    done: "Forgot a memory"
  },
  schedule_follow_up: {
    running: "Scheduling a follow-up",
    done: "Scheduled a follow-up"
  },
  list_follow_ups: {
    running: "Checking follow-ups",
    done: "Checked follow-ups"
  },
  cancel_follow_up: {
    running: "Cancelling a follow-up",
    done: "Cancelled a follow-up"
  },
  [OFFER_CHECK_IN_TOOL]: {
    running: "Offering a check-in",
    done: "Offered a check-in"
  },
  suggest_next_step: {
    running: "Suggesting a next step",
    done: "Suggested a next step"
  },
  clear_next_step: {
    running: "Clearing a next step",
    done: "Cleared a next step"
  },
  ...goalTools({
    create: "create_goal",
    list: "list_goals",
    update: "update_goal",
    report: "report_goal_progress",
    run: "run_goal",
    pause: "pause_goal",
    resume: "resume_goal",
    complete: "complete_goal"
  }),
  ...goalTools({
    create: "create_responsibility",
    list: "list_responsibilities",
    update: "update_responsibility",
    report: "report_responsibility_progress",
    run: "run_responsibility",
    pause: "pause_responsibility",
    resume: "resume_responsibility",
    complete: "complete_responsibility"
  }),
  computer_navigate: { running: "Opening page", done: "Opened page" },
  computer_read: { running: "Reading page", done: "Read page" },
  computer_snapshot: { running: "Inspecting page", done: "Inspected page" },
  computer_click: { running: "Clicking on page", done: "Clicked on page" },
  computer_type: { running: "Filling in field", done: "Filled in field" },
  computer_key: { running: "Pressing key", done: "Pressed key" },
  computer_scroll: { running: "Scrolling page", done: "Scrolled page" },
  computer_screenshot: {
    running: "Taking a screenshot",
    done: "Took a screenshot"
  },
  desktop_list_windows: { running: "Listing windows", done: "Listed windows" },
  desktop_snapshot: { running: "Inspecting window", done: "Inspected window" },
  desktop_screenshot: {
    running: "Taking a screenshot",
    done: "Took a screenshot"
  },
  desktop_launch_app: { running: "Opening program", done: "Opened program" },
  desktop_focus_window: {
    running: "Switching window",
    done: "Switched window"
  },
  desktop_click: { running: "Clicking in window", done: "Clicked in window" },
  desktop_type: { running: "Filling in field", done: "Filled in field" },
  desktop_key: { running: "Pressing key", done: "Pressed key" },
  desktop_scroll: { running: "Scrolling window", done: "Scrolled window" },
  computer_list_files: {
    running: "Listing files",
    done: "Listed files",
    attempted: "List files"
  },
  computer_read_file: {
    running: "Reading a file",
    done: "Read a file",
    attempted: "Read a file",
    subject: "path"
  },
  computer_write_file: {
    running: "Saving a file",
    done: "Saved a file",
    attempted: "Save a file",
    subject: "path"
  },
  computer_send_file: {
    running: "Sending a file",
    done: "Sent a file",
    attempted: "Send a file",
    subject: "path"
  },
  computer_run_command: {
    running: "Running a command",
    done: "Ran a command",
    attempted: "Run a command"
  },
  host_list_folders: {
    running: "Checking your folders",
    done: "Checked your folders",
    attempted: "Check your folders"
  },
  host_list_files: {
    running: "Listing files",
    done: "Listed files",
    attempted: "List files"
  },
  host_read_file: {
    running: "Reading a file",
    done: "Read a file",
    attempted: "Read a file",
    subject: "path"
  },
  host_write_file: {
    running: "Saving a file",
    done: "Saved a file",
    attempted: "Save a file",
    subject: "path"
  },
  host_run_command: {
    running: "Running a command",
    done: "Ran a command",
    attempted: "Run a command"
  },
  computer_request_help: {
    running: "Asking you for help",
    done: "Asked you for help"
  },
  computer_request_secret: {
    running: "Waiting for you to fill in a field",
    done: "Asked you to fill in a field"
  },
  computer_request_sign_in: {
    running: "Waiting for you to sign in",
    done: "Asked you to sign in"
  },
  report_refusal: {
    running: "Noting a declined request",
    done: "Noted a declined request"
  }
};
function ownToolLabel(name, running = false) {
  const own = Object.hasOwn(OWN_TOOLS, name) ? OWN_TOOLS[name] : undefined;
  if (!own)
    return null;
  return running ? own.running : own.done;
}
function brokeredApp(server) {
  for (const prefix of BROKER_PREFIXES) {
    if (!server.startsWith(prefix))
      continue;
    const app = server.slice(prefix.length);
    return app.length > 0 ? app : null;
  }
  return null;
}
var BROKER_PREFIXES = ["composio-", "arcade-"];
function singular(word) {
  return word.endsWith("s") ? word.slice(0, -1) : word;
}
function humanise(tool) {
  const words = wordsOf(tool).join(" ");
  if (words.length === 0)
    return tool;
  return words.charAt(0).toUpperCase() + words.slice(1);
}
function wordsOf(text) {
  return text.replace(/[_-]+/g, " ").replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/([A-Z]+)(?![A-Z]s(?![a-z]))([A-Z][a-z])/g, "$1 $2").trim().toLowerCase().split(" ").filter((word) => word.length > 0);
}
function containsPhrase(haystack, needle) {
  if (needle.length === 0)
    return false;
  for (let start = 0;start + needle.length <= haystack.length; start++) {
    if (needle.every((word, offset) => haystack[start + offset] === word))
      return true;
  }
  return false;
}
export {
  readToolName,
  researchRoleOfToolName
};
