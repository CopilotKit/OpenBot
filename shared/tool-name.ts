import { appName, brokeredApp } from "./app-name";
import {
  ARTIFACT_COMMENT_REPLY_TOOL,
  ARTIFACT_COMMENT_RESOLVE_TOOL,
  ARTIFACT_COMMENT_TOOL,
  ARTIFACT_COMMENT_TOOL_REF,
  ARTIFACT_COMMENTS_READ_TOOL,
  artifactCommentAsk,
} from "./artifacts/comment-tools";
import {
  ARTIFACT_CREATE_TOOL,
  ARTIFACT_EDIT_TOOL,
  ARTIFACT_EXPORT_TOOL,
  ARTIFACT_LIST_TOOL,
  ARTIFACT_MANAGE_TOOL,
  ARTIFACT_MANAGE_TOOL_REF,
  ARTIFACT_PATCH_TOOL,
  ARTIFACT_PIN_TOOL,
  ARTIFACT_READ_TOOL,
  ARTIFACT_RENAME_TOOL,
  ARTIFACT_RESTORE_TOOL,
  ARTIFACT_REWRITE_TOOL,
  ARTIFACT_SHARE_TOOL,
  ARTIFACT_SHARE_TOOL_REF,
  ARTIFACT_VERSIONS_TOOL,
  artifactManageAsk,
  artifactShareAsk,
} from "./artifacts/tools";
import { READ_BOT_FINDINGS_TOOL } from "./bot-findings";
import { OFFER_CHECK_IN_TOOL } from "./check-in-offer";
import { CURRENT_TIME_TOOL } from "./clock";
import { SHOW_APP_ACCESS_TOOL } from "./connect-prompt";
import { GENERATE_IMAGE_TOOL } from "./generate-image";
import { LOAD_SKILL_TOOL } from "./load-skill";
import {
  DELEGATE_TOOL,
  FOLLOW_UP_TOOL,
  LINK_TOOL,
  REACT_TOOL,
  STOP_TOOL,
  WHICH_JOB_TOOL,
} from "./orchestration";
import { UPDATE_PLAN_TOOL } from "./plan";
import { READ_ATTACHMENT_TOOL } from "./read-attachment";
import { READ_GUIDE_TOOL } from "./read-guide";
import { READ_RESULT_PART } from "./read-result-part";
import { RECALL_EARLIER_RESULTS } from "./recall-earlier-results";
import { RESEARCH_ROLE_LABELS, researchRoleOfTool } from "./research";
import { RUN_PAUSED_TOOL } from "./run-paused";
import { SEND_FILE_CONTENTS_TOOL } from "./send-file";
import { SUBAGENT_TOOL } from "./subagent";
import { formatDateTime } from "./time-text";
import { lowerFirst, nameInWords } from "./tool-name-words";
import { CALL_FOUND_TOOL, SEARCH_TOOLS } from "./tool-search";
import { WEB_FETCH_TOOL } from "./web-fetch";

/**
 * A tool call, named the way the person watching would name it.
 *
 * The model is offered `mcp__notes__search_notes`, because a tool name has to be unique across every
 * server a Bot holds and has to survive two vendors both calling something `search`. None of that is
 * the reader's problem, and putting it on screen tells them how the thing is built rather than what
 * their Bot just did.
 *
 * ANY OTHER NAME IS PUT IN WORDS TOO, never drawn as it came. A line is drawn the moment a call
 * starts, before its arguments and before the app's own renderer for it may have loaded, so its name
 * is all there is to say. FOUND LIVE: a Bot first called `web_search`, a name it was never offered,
 * and its line read "web_search" until the real search joined it. A component the app draws
 * (`showBarChart`) reads "Show bar chart" while its renderer is not there yet, and a name with no
 * words in it reads as a tool being used.
 */
export type ToolName = {
  /** What was done, for the line itself. */
  label: string;
  /** Which server it was done against, muted beside the label. Absent for anything not MCP. */
  detail?: string;
};

/**
 * Tool names shortened for the wire, each with the whole name it stands for.
 *
 * A provider takes a tool name of at most 64 characters, so a long app action travels cut and ended
 * with a hash: `mcp__composio-googlesheets__GOOGLESHEETS_UPDATE_DIMENSI_82883606`. Read as it
 * stands, its step said "Update dimensi 82883606". A hash does not read backwards, so whoever
 * shortened the names says what they stand for ({@link knowShortenedToolNames}), and a call is
 * named by the action's whole name: "Update dimension properties".
 */
const wholeNames = new Map<string, string>();

/** Learn what shortened tool names stand for. Adds to what is known; a name is never forgotten. */
export function knowShortenedToolNames(
  names: Readonly<Record<string, string>>,
): void {
  for (const [shortened, whole] of Object.entries(names))
    if (typeof whole === "string" && whole) wholeNames.set(shortened, whole);
}

/** The whole name a shortened tool name stands for, or the name itself. */
export function wholeToolName(name: string): string {
  return wholeNames.get(name) ?? name;
}

/**
 * APP ACTIONS' OWN NAMES FOR PEOPLE, BY WHOLE TOOL NAME (`mcp__e2e-chat__open_issue` is "Open new
 * issue"). A call's step carries only the tool's name, whichever Bot made it, built in or connected
 * (the server reads a connected Bot's names back to these before anything is stored). Its approval
 * carries the title the app listed (`toolTitle`). So the server says the titles beside the shortened
 * names ({@link knowToolTitles}), and a step says "Open new issue", as its approval card does, and
 * never "Create issue" beside it.
 */
const toolTitles = new Map<string, string>();

/** Learn app actions' titles, by whole tool name. Adds to what is known, and replaces a changed one. */
export function knowToolTitles(titles: Readonly<Record<string, string>>): void {
  for (const [name, title] of Object.entries(titles))
    if (typeof title === "string" && title.trim()) toolTitles.set(name, title);
}

export function readToolName(given: string, running = false): ToolName {
  const name = wholeToolName(given);
  const own = ownToolLabel(name, running);
  if (own) return { label: own };
  const parts = name.split("__");
  /*
   * ONE OF OPENBOT'S OWN TOOLS THIS COPY HAS NO WORDS FOR: newer than the app reading it (a window
   * left open across a release), read without OpenBot's namespace. Found in dogfooding (11 Dec 2026):
   * the morning brief's card, said by a newer OpenBot to a window opened before it had one, read
   * "Openbot morning brief". Every tool OpenBot adds is named `openbot_…` (own-tool-namespace.test.ts).
   */
  const bare = name.startsWith(OWN_NAMESPACE)
    ? name.slice(OWN_NAMESPACE.length)
    : name;
  if (parts.length < 3 || parts[0] !== "mcp")
    return {
      label:
        wordsOf(bare).length > 0
          ? humanise(bare)
          : running
            ? "Using a tool"
            : "Used a tool",
    };

  const [, rawServer, ...rest] = parts;
  /*
   * OpenBot's own Routines app also carries a goal's tools for a conversation. They are the tools a
   * goal's run holds, so they read in its words, "Created a goal", and not "Create goal" beside
   * "routines".
   */
  if (rawServer === ROUTINES_APP) {
    const tool = rest.join("__");
    const goal = ownToolLabel(tool, running);
    if (goal) return { label: goal };
    // The Routines tools that do what its screens do, in the same words: "Started a routine".
    const words = Object.hasOwn(ROUTINES_SCREEN_TOOLS, tool)
      ? ROUTINES_SCREEN_TOOLS[tool]
      : undefined;
    if (words) return { label: running ? words.running : words.done };
  }
  // OpenBot settings' tools that act on another service, named for what they do there.
  if (rawServer === SETTINGS_APP) {
    const tool = rest.join("__");
    const words = Object.hasOwn(SETTINGS_ELSEWHERE_TOOLS, tool)
      ? SETTINGS_ELSEWHERE_TOOLS[tool]
      : Object.hasOwn(SETTINGS_GUIDE_TOOLS, tool)
        ? SETTINGS_GUIDE_TOOLS[tool]
        : undefined;
    if (words) return { label: running ? words.running : words.done };
  }
  return appToolName(rawServer ?? "", rest.join("__"), toolTitles.get(name));
}

/**
 * OpenBot settings' tools that look up how OpenBot works: the screen guide and the docs. Their names
 * are questions in the Bot's voice, written for the model, so read as any app's tool a step said
 * "How do I" beside "OpenBot settings", a question nobody asked. Named for what the Bot did.
 */
const SETTINGS_GUIDE_TOOLS: Readonly<
  Record<string, { running: string; done: string }>
> = {
  how_do_i: {
    running: "Looking up how to do it",
    done: "Looked up how to do it",
  },
  where_do_i_change: {
    running: "Looking up where to change it",
    done: "Looked up where to change it",
  },
  search_openbot_docs: {
    running: "Searching OpenBot's docs",
    done: "Searched OpenBot's docs",
  },
};

/**
 * OpenBot settings' tools that work on another service through the person's own connection to it,
 * named for the moment and for afterwards: "Saving code to GitHub", "Saved code to GitHub". Read as
 * any app's tool they said "Save code to github" beside "OpenBot settings", which names neither
 * GitHub nor the settings they don't change.
 */
const SETTINGS_ELSEWHERE_TOOLS: Readonly<
  Record<string, { running: string; done: string }>
> = {
  get_code_from_github: {
    running: "Getting code from GitHub",
    done: "Got code from GitHub",
  },
  save_code_to_github: {
    running: "Saving code to GitHub",
    done: "Saved code to GitHub",
  },
};

/** The key of OpenBot's own Routines app (`ALWAYS_ON_APP` on the server). */
const ROUTINES_APP = "routines";

/**
 * The Routines app's tools that do what a Routines screen does (Run now, Delete goal, a check-in's
 * page), named for the moment and for afterwards. Only ever under the app (`mcp__routines__…`), so
 * they are not OpenBot's own bare tool names.
 */
const ROUTINES_SCREEN_TOOLS: Readonly<
  Record<string, { running: string; done: string }>
> = {
  run_routine: { running: "Starting a routine", done: "Started a routine" },
  delete_goal: { running: "Deleting a goal", done: "Deleted a goal" },
  list_check_ins: { running: "Checking check-ins", done: "Checked check-ins" },
  update_check_in: {
    running: "Changing a check-in",
    done: "Changed a check-in",
  },
  delete_check_in: {
    running: "Removing a check-in",
    done: "Removed a check-in",
  },
  // Look now on the Chief of Staff's page, or Run now on any proactive check.
  run_check_in: { running: "Starting a look", done: "Started a look" },
  // Triggers on a goal's page, and Repositories on GitHub's page in Apps.
  update_trigger: { running: "Changing a trigger", done: "Changed a trigger" },
  // Run sample in a trigger's options, in the new design's plan panel.
  run_trigger_sample: {
    running: "Running a trigger's sample",
    done: "Ran a trigger's sample",
  },
  list_github_event_sources: {
    running: "Checking GitHub repositories",
    done: "Checked GitHub repositories",
  },
  disconnect_github_events: {
    running: "Disconnecting a repository",
    done: "Disconnected a repository",
  },
};

/**
 * One app's tool, from its server key and the tool's own name: what `readToolName` reads out of an
 * `mcp__server__tool` name, and what an approval is asked about as `server/tool`. The one source
 * that names an app's tool, so the step line, the approval card, the dock and the Inbox say the same.
 *
 * `title`: the tool's own name for people, where its app listed one (`toolTitleOf`, kept by the
 * server on an approval as `toolTitle`). Said as the app wrote it, beside the app unless it names it.
 */
export function appToolName(
  server: string,
  tool: string,
  title?: string,
): ToolName {
  const given = shownToolTitle(title, tool);
  if (given) {
    const app = connectorName(server);
    return namesApp(given, app)
      ? { label: given }
      : { label: given, detail: app };
  }
  const broker = brokeredApp(server);
  /*
   * Research is named for what it did, not for who did it. `web_search_exa` would read "Web search
   * exa", which tells the person which vendor this deployment buys search from and nothing about
   * their answer. Which provider is granted is an administrator's fact, on the Bot's access page.
   */
  const role = researchRoleOfTool(server, tool);
  if (role) return { label: RESEARCH_ROLE_LABELS[role] };
  /*
   * A BROKERED APP IS NAMED ONCE, AS THE APP, BESIDE THE ACTION. Composio publishes
   * `<APP>_<VERB>_<NOUN>`, so its app leads every action and reads as a vendor's prefix
   * ("Airtable list bases"); Arcade has already dropped its toolkit from the name. Either way the
   * action starts at the verb and the app is said once, in its own name.
   */
  if (broker) {
    const appWords = wordsOf(broker);
    const toolWords = wordsOf(tool);
    const brandWords = wordsOf(connectorName(server));
    let action = toolWords;
    // Once as the vendor's prefix, and now and then again in its own words
    // (`GOOGLEDRIVE_GOOGLE_DRIVE_DELETE_FOLDER_OR_FILE_ACTION`).
    for (const lead of [appWords, brandWords])
      if (
        action.length > lead.length &&
        lead.every((word, index) => action[index] === word)
      )
        action = action.slice(lead.length);
    return sayingItsApp(nameInWords(humanise(action.join(" "))), server);
  }
  /*
   * A vendor that leads its own tool names with its name (`notion-fetch`) is named once, as the
   * app, beside the action, the way a brokered app is: "Fetch" on Notion, not "Notion fetch notion".
   */
  const serverLead = wordsOf(server);
  const toolLead = wordsOf(tool);
  if (
    toolLead.length > serverLead.length &&
    serverLead.every((word, index) => toolLead[index] === word)
  )
    return sayingItsApp(
      nameInWords(humanise(toolLead.slice(serverLead.length).join(" "))),
      server,
    );
  const label = humanise(tool);

  /*
   * The server is dropped when the action already names it as the thing acted upon. Vendors name a
   * tool after the thing it acts on, so `mcp__notes__search_notes` would otherwise read "Search
   * notes notes" and `mcp__routines__create_routine` "Create routine routines", both of which look
   * like a bug rather than a label. A server key can itself be more than one word — `google-drive`,
   * `google_drive` — so it is split into words the same way `humanise` splits the tool name, each
   * singularised, and looked for as a contiguous run inside the label's words. Whole words in an
   * unbroken sequence, never a substring test: that is what let "Create routine routines" through in
   * the first place.
   *
   * `humanise` always puts the verb first, and that leading word is excluded from the search:
   * `mcp__posts__post_message` singularises its server to "post", which is also the tool's own verb,
   * so without this exclusion "Post message" would lose its "posts" attribution over a coincidence
   * with the verb rather than a naming of the server. Same shape for `mcp__lists__list_files`
   * against "List". Only the words after the verb describe what the action was taken on, so only
   * those are eligible to match the server.
   *
   * This does not, and cannot, catch every collision: `mcp__news__get_new_items` singularises "news"
   * to "new", which genuinely is the second word of "Get new items", so the server is still dropped
   * there. English plural heuristics cannot tell that "new" apart from the "new" in "news" — that is
   * a known limit of this rule, not a bug to chase with a word list.
   */
  const labelWords = label.toLowerCase().split(" ").map(singular);
  const wordsActedOn = labelWords.slice(1);
  const serverWords = wordsOf(server).map(singular);
  const named = containsPhrase(wordsActedOn, serverWords);
  const said = nameInWords(label);
  return named
    ? { label: sayingItsApp(said, server).label }
    : { label: said, detail: connectorName(server) };
}

/**
 * An action that names its own app, with the app's name as the app writes it and not said a second
 * time beside it: "Upload or create a file in Slack", "Create Linear issue", "Cancel GitHub pages
 * deployment". Any other action has its app beside it.
 *
 * FOUND ON AN APPROVAL CARD (31 Dec 2026): "Upload or create a file in slack on Slack". Of the 5,150
 * actions recorded from 15 apps, 72 name their app in the middle or at the end, where the vendor's
 * prefix rule doesn't look. The name is kept, never cut out: GitHub's Pages and Actions are products.
 */
function sayingItsApp(label: string, server: string): ToolName {
  const app = connectorName(server);
  // OpenBot's own Routines act on routines, which is a word there and not the app's name.
  if (server === ROUTINES_APP) return { label };
  const forms = [wordsOf(app), wordsOf(brokeredApp(server) ?? server)]
    .filter((words) => words.length > 0)
    .map((words) => words.map(escaped).join("\\s+"));
  const named = new RegExp(`(?<=\\s)(?:${forms.join("|")})(?=\\s|$)`, "gi");
  const said = label.replace(named, () => app);
  return named.test(label) ? { label: said } : { label, detail: app };
}

function escaped(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The connector a server key names, the way a person would say it: "google-drive" as "Google
 * Drive", and a broker's "composio-airtable" or "arcade-Gmail" as the app alone. The one naming
 * rule, `appName` in `./app-name`, from the key alone.
 */
export function connectorName(server: string): string {
  return appName(server);
}

/**
 * The name an app was given, by its key, where the caller knows it: the title an admin or a person
 * gave an app added by its address ("Claude on Ben's Mac"), which its key can't spell back. The
 * screens hold the apps list and pass a lookup; without one an app is named from its key alone.
 *
 * FOUND IN DOGFOODING (16 Dec 2026): approval rules read "claude on ben s mac", the key read back,
 * for an app everywhere else called "Claude on Ben's Mac". Every line that names an app an approval
 * acts on takes this, so a rule, its card and the waiting line name the app as the Apps page does.
 */
export type AppTitleOf = (key: string) => string | null | undefined;

/** An app by its key, in the name it was given where `titleOf` knows it (`appName`'s rule). */
function namedApp(key: string, titleOf: AppTitleOf | undefined): string {
  return appName(key, titleOf?.(key));
}

/**
 * What an approval asks to do and where, as its card says it: "Waiting for your approval: {action}
 * on {place}", and "{Bot} wants to {action}" over the place on a list.
 *
 * An app's tool is asked about as `<app>/<tool>` on the app itself (`toolRef` and `scope` in
 * the server), so it read "requests/get request on requests": the app's
 * key twice and the tool's raw name. It is named the way the conversation names the same call, the
 * action in words and the app by its name, so the card reads "get request on Requests". Every other
 * action keeps the words it had: a computer's on the site or folder it acts on, a command on the
 * computer it runs on.
 */
export function approvalWords(
  action: {
    toolRef: string;
    scope: string;
    /** What the action is aimed at, as the server resolved it. A folder's carries its name. */
    target?: unknown;
    /** Which of the person's accounts at the app, where they hold several: "from dana@work.example". */
    account?: string;
    /** What it would send, which names who a share goes to. */
    args?: unknown;
    /** The tool's own title, as the server kept it from the app's listing (`toolTitleOf`). */
    toolTitle?: string;
    /** The app's name as the Apps page shows it, as the server kept it. */
    appTitle?: string;
  },
  titleOf?: AppTitleOf,
): {
  action: string;
  place: string;
} {
  const { action: words, place } = approvalParts(action, titleOf);
  return { action: words, place };
}

/**
 * What an approval waits on as one phrase, for a card's title and a task's waiting line: "send
 * email on Gmail", "click on example.com", and a file as its step and its Activity row name it,
 * "save a file todo.txt in share". A step on a whole folder is "in" it.
 */
export function approvalPhrase(
  action: {
    toolRef: string;
    scope: string;
    target?: unknown;
    /** Which of the person's accounts at the app, where they hold several: "from dana@work.example". */
    account?: string;
    /** What it would send, which names who a share goes to. */
    args?: unknown;
    /** The tool's own title, as the server kept it from the app's listing (`toolTitleOf`). */
    toolTitle?: string;
    /** The app's name as the Apps page shows it, as the server kept it. */
    appTitle?: string;
  },
  /**
   * The Bot by name, for a phrase with no subject (a card's heading), so a command on its computer
   * reads "run a command on Scout's computer". Without it, "its computer", for a line that names the
   * Bot first.
   */
  whose?: string,
  titleOf?: AppTitleOf,
): string {
  const {
    action: words,
    place,
    joiner,
  } = approvalParts(action, titleOf, whose);
  if (joiner === null) return words;
  return joiner ? `${words} ${joiner} ${place}` : `${words} ${place}`;
}

/** OpenBot's own settings app (`SETTINGS_APP` on the server). */
const SETTINGS_APP = "openbot-settings";

/**
 * How many jobs a "stop everything" (`stop_jobs`) stops, from what the server wrote for it (an
 * approval's target, `{ change }`, or the change itself): its one count (`change.count`), the jobs
 * still going, each once; else the jobs its preview lists (`change.before`, keyed by job). Undefined
 * when neither is there, so nothing claims a number.
 *
 * NEVER THE JOBS THE BOT NAMED. A job it named that had already ended is stopped by nobody. FOUND IN
 * THE END-TO-END TEST (1 Jan 2027): the title said "Stop 11 jobs" over a card that stopped 4, and
 * later the chat's step line said "Stop 3 jobs" over a card, rows and receipt that said 2, and
 * "Stop 3 jobs" again when nothing was running at all. Every surface that gives the number reads it
 * here: the approval's title, the server's request and receipt, and the chat card.
 */
export function stopJobsCount(said: unknown): number | undefined {
  if (!said || typeof said !== "object") return undefined;
  const held = said as { change?: unknown };
  const change = (
    held.change && typeof held.change === "object" ? held.change : said
  ) as { count?: unknown; before?: unknown };
  const { count, before } = change;
  if (typeof count === "number" && Number.isInteger(count) && count >= 0)
    return count;
  if (before && typeof before === "object" && !Array.isArray(before))
    return Object.keys(before).length;
  return undefined;
}

/**
 * What a change to OpenBot's settings asks to do, said whole: "change your settings", "change
 * Scout's settings", "invite someone to your organization". The card's body says what exactly.
 *
 * The app's name is never added. Read as any other app's tool, the card said "Update my settings on
 * OpenBot settings": the tool's own name, written for the model in the Bot's voice, then the app.
 * Undefined for a tool this doesn't know, which is then named as any app's tool is. Exported for
 * OpenBot Mobile's written copy (scripts/generate-mobile-shared.ts), so the phone's approval card
 * reads in these words and never keeps a list of its own.
 */
export function settingsAsk(
  tool: string,
  args: unknown,
  target: unknown,
): string | undefined {
  const asked =
    args && typeof args === "object"
      ? (args as { action?: unknown }).action
      : undefined;
  switch (tool) {
    case "update_my_settings":
      return "change your settings";
    case "update_my_bot": {
      // The Bot it changes, by the name its preview gives (`change.bot`).
      const change =
        target && typeof target === "object"
          ? (target as { change?: { bot?: { name?: unknown } } }).change
          : undefined;
      const name =
        typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
      return name ? `change ${name}'s settings` : "change a Bot's settings";
    }
    case "update_bot_apps": {
      // The Bot and the app, by the names its preview gives (`change.bot`, `change.app`).
      const change =
        target && typeof target === "object"
          ? (
              target as {
                change?: { bot?: { name?: unknown }; app?: { name?: unknown } };
              }
            ).change
          : undefined;
      const bot =
        typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
      const app =
        typeof change?.app?.name === "string" ? change.app.name.trim() : "";
      const what = `change what ${bot || "a Bot"} can use`;
      return app ? `${what} in ${app}` : what;
    }
    case "set_bot_connector_levels":
    case "add_bot_connector": {
      // Bot admin's Connectors: the Bot by the name its preview gives (`change.bot`), the app by
      // the key the call names ("change what Deal Desk can do in Gmail", "add Slack to Deal Desk").
      const change =
        target && typeof target === "object"
          ? (target as { change?: { bot?: { name?: unknown } } }).change
          : undefined;
      const bot =
        typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
      const key =
        args && typeof args === "object"
          ? (args as { app?: unknown }).app
          : undefined;
      const app = typeof key === "string" && key.trim() ? appName(key) : "";
      if (tool === "add_bot_connector")
        return `add ${app || "a connector"} to ${bot || "a Bot"}`;
      const what = `change what ${bot || "a Bot"} can do`;
      return app ? `${what} in ${app}` : what;
    }
    case "approve_bot_app_request":
    case "decline_bot_app_request": {
      // Bot admin's app requests: the Bot by the name its preview gives (`change.bot`), the app by
      // the key the call names ("approve Salesforce for Deal Desk", "decline Notion for Deal Desk").
      const change =
        target && typeof target === "object"
          ? (target as { change?: { bot?: { name?: unknown } } }).change
          : undefined;
      const bot =
        typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
      const key =
        args && typeof args === "object"
          ? (args as { app?: unknown }).app
          : undefined;
      const app = typeof key === "string" && key.trim() ? appName(key) : "";
      const verb = tool === "approve_bot_app_request" ? "approve" : "decline";
      return `${verb} the request for ${app || "a connector"} on ${bot || "a Bot"}`;
    }
    case "add_custom_mcp": {
      // The app by the name its preview gives (`change.app`): "add Sandbar as an app".
      const change =
        target && typeof target === "object"
          ? (target as { change?: { app?: { name?: unknown } } }).change
          : undefined;
      const app =
        typeof change?.app?.name === "string" ? change.app.name.trim() : "";
      return app
        ? `add ${app} as a connector`
        : "add an MCP server as a connector";
    }
    case "create_bot":
      return createBotAsk(args, target);
    case "write_skill":
      return writeSkillAsk(target);
    case "save_code_to_github":
      return saveCodeAsk(args, target);
    case "get_code_from_github":
      return "get code from GitHub";
    case "manage_bot":
      return manageBotAsk(asked, botNamed(target), templateNamed(target));
    case "manage_agents":
      return manageAgentsAsk(asked, args, target);
    case "report_a_bug":
      return "send a bug report to OpenBot by CopilotKit";
    case "ask_for_more_time":
      return "ask OpenBot by CopilotKit for more time on your license";
    case "edit_bot_determined_file":
      return determinedFileAsk(asked, args, target);
    case "set_bot_models":
      return `choose which models people can use with ${botAsked(args, target) || "a Bot"}`;
    // Bot admin's learned/ folder, as each skill's card says it, on the Bot its preview names.
    case "edit_learned_skill":
    case "forget_learned_skill":
    case "move_learned_skill":
      return learnedSkillAsk(tool, args, target);
    // Bot admin's folders, as the card says it (askedBotFoldersTitle).
    case "manage_bot_folders": {
      const bot = botNamed(target);
      return (
        {
          create_folder: "make a folder",
          rename_folder: "rename a folder",
          move_folder: "move a folder",
          delete_folder: "delete a folder",
          move_bot: `move ${bot || "a Bot"} to another folder`,
        }[String(asked)] ?? "change your Bot folders"
      );
    }
    // Admin, Support access, as its switch says it.
    case "manage_support_access":
      return (
        {
          turn_on: "turn on support access",
          turn_off: "turn off support access",
        }[String(asked)] ?? "change support access"
      );
    case "share_bot":
      return shareBotAsk(asked, botNamed(target));
    case "manage_bot_model_gateway":
      return modelGatewayAsk(asked, botNamed(target));
    case "manage_bot_sharing": {
      // The Bot by the name its preview gives (`change.bot`).
      const bot = botNamed(target) || "a Bot";
      return asked === "set_for"
        ? `change someone's sharing on ${bot}`
        : `change ${bot === "a Bot" ? "a Bot's" : `${bot}'s`} sharing`;
    }
    case "bot_shared_conversations":
      return (
        {
          join: "join a shared conversation",
          set_private: "change who can see a conversation",
        }[String(asked)] ?? "change a shared conversation"
      );
    case "update_organization_settings":
      return "change your organization's settings";
    case "manage_people":
      return (
        {
          invite: "invite someone to your organization",
          change_role: "change someone's role in your organization",
          remove: "remove someone from your organization",
          cancel_invitation: "cancel an invitation to your organization",
        }[String(asked)] ?? "change people in your organization"
      );
    case "manage_teams":
      return (
        {
          create: "create a team",
          rename: "rename a team",
          move: "move a team",
          add_member: "add someone to a team",
          remove_member: "take someone out of a team",
          leave: "leave a team",
          delete: "delete a team",
        }[String(asked)] ?? "change your organization's teams"
      );
    case "manage_skills": {
      // The Bot a skill goes on or comes off, by the name its preview gives (`change.bot`).
      const change =
        target && typeof target === "object"
          ? (target as { change?: { bot?: { name?: unknown } } }).change
          : undefined;
      const bot =
        typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
      return (
        {
          give_to_bot: `give ${bot || "a Bot"} a skill`,
          take_from_bot: `take a skill from ${bot || "a Bot"}`,
          set_bots: "choose which Bots offer a skill",
          set_teams: "choose which teams can use a skill",
          delete: "delete a skill",
          save_for_everyone: "write a skill for everyone",
        }[String(asked)] ?? "change skills"
      );
    }
    case "review_learned_skills":
      return (
        {
          approve: "approve and publish a learned skill",
          reject: "reject a proposed skill",
          set_sharing: "change who else's Bots use your skills",
          open_skill: "open a skill to everyone's Bots",
          close_skill: "keep a skill to your own Bots",
          ask_to_share: "ask an admin to share a skill",
          auto_approve: "change how new skills are approved",
          turn_on_learning: "turn on automatic learning",
          turn_off_learning: "turn off automatic learning",
          set_who_approves: "change who approves learned skills",
          approve_sharing: "share a skill with every Bot",
          decline_sharing: "decline sharing a skill",
          learn_now: "look for new skills now",
        }[String(asked)] ?? "change learned skills"
      );
    case "manage_memory": {
      const change =
        target && typeof target === "object"
          ? (target as { change?: { bot?: { name?: unknown } } }).change
          : undefined;
      const bot =
        typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
      return (
        {
          update: "change a memory",
          turn_off: "turn off a memory",
          turn_on: "turn on a memory",
          add_source: `let ${bot || "a Bot"} learn from a connector`,
          sync_source: "read a memory source now",
          remove_source: "remove a memory source",
          bring_over: "bring your memory over from another assistant",
        }[String(asked)] ?? "change your memory"
      );
    }
    case "manage_approval_rules": {
      const organization =
        args && typeof args === "object"
          ? (args as { scope?: unknown }).scope === "organization"
          : false;
      const skip =
        args && typeof args === "object"
          ? (args as { skip?: { on?: unknown } | null }).skip
          : undefined;
      return (
        {
          skip_approvals:
            skip?.on === true
              ? "turn on Skip approvals"
              : skip?.on === false
                ? "turn off Skip approvals"
                : "change Skip approvals",
          add: organization
            ? "add organization approval rules"
            : "add an approval rule",
          remove: organization
            ? "remove an organization approval rule"
            : "remove an approval rule",
          settings: "change your organization's approval settings",
          guidance: "change the guidance for auto-review",
          reset_shared_bot_answers: "make shared Bots ask again",
          remove_conversation_allow:
            "turn off something you allowed in a conversation",
        }[String(asked)] ?? "change approval rules"
      );
    }
    case "manage_boundaries": {
      const mode =
        args && typeof args === "object"
          ? (args as { mode?: unknown }).mode
          : undefined;
      return (
        {
          add: "add a boundary",
          remove: "remove a boundary",
          trial_mode:
            mode === "trial"
              ? "turn on trial mode for boundaries"
              : "turn off trial mode for boundaries",
          network_policy: "change where Bot computers can connect",
        }[String(asked)] ?? "change your organization's boundaries"
      );
    }
    case "manage_my_connections": {
      // A Bot's browser by the name its preview gives (`change.bot`).
      if (asked === "reset_bot_browser" || asked === "sign_out_of_site") {
        const change =
          target && typeof target === "object"
            ? (target as { change?: { bot?: { name?: unknown } } }).change
            : undefined;
        const name =
          typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
        if (asked === "sign_out_of_site")
          return name
            ? `sign ${name} out of a site`
            : "sign a Bot out of a site";
        return name ? `reset ${name}'s browser` : "reset a Bot's browser";
      }
      return (
        {
          disconnect_app: "disconnect one of your connectors",
          disconnect_account: "disconnect one of your accounts",
          default_account: "change which account your Bots use",
          remove_ai: "remove your own AI",
          default_ai: "change your default AI",
          revoke_api_key: "revoke an API key",
          revoke_vault_key: "remove a key from your Vault",
          delete_saved_login: "delete a saved login",
          disconnect_browser: "disconnect a browser from the Recorder",
          revoke_folder: "take a folder back from a Bot",
          stop_folders: "stop every Bot reading your folders",
          clear_my_browser: "clear your OpenBot browser",
          check_key: "check that a connector's key still works",
        }[String(asked)] ?? "change what you've connected"
      );
    }
    case "manage_my_membership":
      return (
        {
          accept_invitation: "join an organization",
          decline_invitation: "decline an invitation",
          leave_organization: "leave this organization",
          create_organization: "make a new organization",
        }[String(asked)] ?? "change which organizations you're in"
      );
    case "create_my_windows_computer":
      return "create your Windows computer";
    case "manage_chief_of_staff":
      return (
        {
          set_up: "set up your checks across Bots",
          change_coverage: "change which Bots your checks across Bots include",
          change_instructions:
            "change what matters to you in your checks across Bots",
          reset_instructions:
            "reset what matters to you in your checks across Bots",
        }[String(asked)] ?? "change your checks across Bots"
      );
    case "manage_tasks_list":
      return (
        {
          mark_done: "mark a task done",
          keep_open: "keep a task open",
          reopen: "reopen a task",
          retry: "try a task again",
          stop: "stop a task",
          // The Inbox's own actions, as its buttons and the tool's card say them.
          dismiss: "dismiss something from review",
          restore: "bring something back to review",
          put_off_request: "save a request for Later",
          bring_back_request: "bring a request back from Later",
        }[String(asked)] ?? "change your Inbox"
      );
    // "Stop everything": the jobs of this conversation the Bot names, asked about once as a set.
    case "stop_jobs": {
      // How many it stops, by the server's one count (`stopJobsCount`); none said, no number.
      const count = stopJobsCount(target) ?? 0;
      if (count === 1) return "stop a job in this conversation";
      return count > 1
        ? `stop ${count} jobs in this conversation`
        : "stop jobs in this conversation";
    }
    case "manage_morning_brief":
      return "change your morning brief";
    // The Proactivity Activity tab's Raise, as its card says it.
    case "raise_held_back_item":
      return "raise what your checks across Bots held back";
    // A proactive check's Wakes when, as the Bot's Proactivity tab and its card say it.
    case "manage_event_wake_ups":
      return (
        {
          add: "add an event that wakes a proactive check",
          change: "change an event that wakes a proactive check",
          remove: "stop an event waking a proactive check",
        }[String(asked)] ?? "change the events that wake a proactive check"
      );
    // Bot Admin's Routines & triggers, as its switch says it, on the Bot its preview names
    // (`change.bot`). The card's body names which routine or trigger.
    case "manage_bot_routines": {
      const bot = botNamed(target) || "a Bot";
      return (
        {
          pause: `pause a routine or trigger on ${bot}`,
          resume: `turn on a routine or trigger on ${bot}`,
        }[String(asked)] ?? `change ${bot}'s routines and triggers`
      );
    }
    // Bot Admin's Sharing, as its buttons say it, on the Bot its preview names (`change.bot`).
    case "manage_bot_access": {
      const bot = botNamed(target) || "a Bot";
      return (
        {
          grant: `share ${bot}`,
          remove: `remove someone's access to ${bot}`,
          transfer: `give ${bot} a new owner`,
        }[String(asked)] ?? `change who can use ${bot}`
      );
    }
    // Bot Admin's routine drafts: the box that drafts one from a description, More triggers' app
    // events, Change on Posts in, and Test, as Routines & triggers says them, on the Bot its preview
    // names (`change.bot`).
    case "build_bot_routine": {
      const bot = botNamed(target) || "a Bot";
      return (
        {
          draft: `draft a routine for ${bot}`,
          from_event: `draft a trigger for ${bot} from a connector event`,
          change: `change a routine on ${bot}`,
          test: `test a routine on ${bot}`,
        }[String(asked)] ?? `change ${bot}'s routines`
      );
    }
    case "manage_enterprise_history":
      return (
        {
          sync_now: "sync enterprise history now",
          pause: "pause the hourly enterprise history sync",
          resume: "resume the hourly enterprise history sync",
          disconnect: "disconnect enterprise history",
        }[String(asked)] ?? "change your organization's enterprise history"
      );
    // A conversation's menu and a group's People list, as they say it. The card's body names which.
    case "manage_conversation":
      return (
        {
          rename: "rename a conversation",
          pin: "pin a conversation to the top of your list",
          unpin: "unpin a conversation",
          delete: "delete a conversation",
          add_person: "add someone to a group conversation",
          remove_person: "take someone out of a group conversation",
          leave: "leave a group conversation",
        }[String(asked)] ?? "change your conversations"
      );
    // The new design's Bot rail, as its own menus say each change.
    case "arrange_my_bots":
      return (
        {
          move: "move a Bot in your Bots",
          create_group: "make a group of your Bots",
          rename_group: "rename a group of your Bots",
          fold_group: "fold or unfold a group of your Bots",
          move_group: "move a group of your Bots",
          remove_group: "remove a group of your Bots",
        }[String(asked)] ?? "arrange your Bots"
      );
    // A shared conversation's jobs, as its People list and its Bot lines say them.
    case "manage_shared_conversation":
      return (
        {
          start: "start a shared conversation",
          add_person: "add someone to a shared conversation",
          remove_person: "take someone out of a shared conversation",
          add_bot: "add a Bot to a shared conversation",
          remove_bot: "take a Bot out of a shared conversation",
          stop: "stop a Bot's turn",
          answer: "answer a Bot's question",
          approve: "decide what a Bot asked to do",
        }[String(asked)] ?? "change a shared conversation"
      );
    case "manage_app_for_org":
      return (
        {
          approve_request: "approve a request for a connector",
          dismiss_request: "dismiss a request for a connector",
          withdraw_request: "withdraw your request for a connector",
          owner_grants: "change who can give a connector to a Bot",
          every_bot: "change whether every Bot gets a connector",
          account_mode: "change whose account a connector uses",
          turn_off: "turn a connector off for everyone",
          component_bots: "change which Bots can display a component",
          save_component: "save a draft of a component",
          publish_component: "publish or unpublish a component",
          team_grants: "change which teams get a connector",
        }[String(asked)] ?? "change your organization's connectors"
      );
    case "manage_organization":
      return (
        {
          rename: "rename your organization",
          default_ai: "change your organization's default AI",
          revoke_key: "revoke one of your organization's keys",
          reset_computer: "reset a computer",
          update_computer: "update a computer",
          stop_person_computers: "stop someone's computers",
        }[String(asked)] ?? "change your organization"
      );
    default:
      return undefined;
  }
}

/**
 * What a Routines tool that acts through a Routines screen asks to do, by what it acts on, named as
 * its preview names it (`change.subject`): "run “Morning brief” now", "delete the goal “Ship 1.3”",
 * "remove the check-in “Vendor renewal”". Undefined for the other Routines tools, which are named as
 * any app's tool is. Exported for OpenBot Mobile's written copy, as `settingsAsk` is.
 */
export function routinesAsk(tool: string, target: unknown): string | undefined {
  const subject =
    target && typeof target === "object"
      ? (target as { change?: { subject?: { name?: unknown } } }).change
          ?.subject
      : undefined;
  const name =
    typeof subject?.name === "string" && subject.name.trim()
      ? `“${subject.name.trim()}”`
      : null;
  switch (tool) {
    case "run_routine":
      return name ? `run ${name} now` : "run a routine now";
    case "delete_goal":
      return name ? `delete the goal ${name}` : "delete a goal";
    case "update_check_in":
      return name ? `change the check-in ${name}` : "change a check-in";
    case "delete_check_in":
      return name ? `remove the check-in ${name}` : "remove a check-in";
    case "run_check_in":
      return name ? `have ${name} look now` : "have a check-in look now";
    // Named by the goal the trigger is on, as its Triggers section sits on that goal's page.
    case "update_trigger":
      return name
        ? `change a trigger on the goal ${name}`
        : "change a goal's trigger";
    case "run_trigger_sample":
      return name
        ? `start the goal ${name} with a sample event`
        : "start a goal with a sample event";
    // Named by the repository, owner/name, as its row under Repositories is.
    case "disconnect_github_events":
      return name
        ? `stop ${name} sending events to your goals`
        : "stop a repository sending events to your goals";
    default:
      return undefined;
  }
}

/** The Bot a settings change is to, by the name its preview gives (`change.bot`), or "" for none. */
function botNamed(target: unknown): string {
  const change =
    target && typeof target === "object"
      ? (target as { change?: { bot?: { name?: unknown } } }).change
      : undefined;
  return typeof change?.bot?.name === "string" ? change.bot.name.trim() : "";
}

/** The Bot a Bot Admin tool acts on: its preview's name, or the name the call gave (`args.bot`). */
function botAsked(args: unknown, target: unknown): string {
  const named = botNamed(target);
  if (named) return named;
  const bot =
    args && typeof args === "object"
      ? (args as { bot?: unknown }).bot
      : undefined;
  return typeof bot === "string" ? bot.trim() : "";
}

/**
 * What a learned skill's tool asks to do (Bot admin), naming the skill as the call does
 * (`skillName`) and the Bot by its preview: "edit the learned skill “Pipeline review” on Deal Desk",
 * "forget a learned skill", "move the learned skill “Score deal risk” to determined/".
 */
function learnedSkillAsk(
  tool: "edit_learned_skill" | "forget_learned_skill" | "move_learned_skill",
  args: unknown,
  target: unknown,
): string {
  const named =
    args && typeof args === "object"
      ? (args as { skillName?: unknown }).skillName
      : undefined;
  const name = typeof named === "string" ? named.trim() : "";
  const skill = name ? `the learned skill “${name}”` : "a learned skill";
  const bot = botNamed(target);
  const on = bot ? ` on ${bot}` : "";
  if (tool === "edit_learned_skill") return `edit ${skill}${on}`;
  if (tool === "move_learned_skill") return `move ${skill}${on} to determined/`;
  return `forget ${skill}${on}`;
}

/**
 * What `edit_bot_determined_file` asks to do (Bot Admin), from its path and its preview: "change
 * Deal Desk's instructions", "add a skill to Deal Desk", "change Deal Desk's skill
 * contracts-redline-review", "delete a file from Deal Desk's skills".
 */
function determinedFileAsk(
  asked: unknown,
  args: unknown,
  target: unknown,
): string {
  const bot = botAsked(args, target);
  const whose = bot ? `${bot}'s` : "a Bot's";
  const path =
    args && typeof args === "object"
      ? (args as { path?: unknown }).path
      : undefined;
  if (asked === "delete") return `delete a file from ${whose} skills`;
  if (path === "INSTRUCTIONS.md") return `change ${whose} instructions`;
  const change =
    target && typeof target === "object"
      ? (target as { change?: { before?: { text?: unknown } } }).change
      : undefined;
  const skill =
    typeof path === "string" ? /^skills\/([^/]+)\//.exec(path)?.[1] : undefined;
  const added = change?.before !== undefined && change.before.text === null;
  if (added && typeof path === "string" && path.endsWith("/SKILL.md"))
    return `add a skill to ${bot || "a Bot"}`;
  if (added && skill) return `add a file to ${whose} skill ${skill}`;
  return skill ? `change ${whose} skill ${skill}` : `change ${whose} skills`;
}

/**
 * What `manage_agents` asks to do, naming the agent by its preview's name (`change.before.name`)
 * and the Bot whose agents change by `change.bot`: "remove the agent Researcher", "change which
 * agents Scout works with", "put Scout back to how it works by default".
 */
function manageAgentsAsk(
  asked: unknown,
  args: unknown,
  target: unknown,
): string {
  const change =
    target && typeof target === "object"
      ? (target as { change?: { before?: { name?: unknown } } }).change
      : undefined;
  const name =
    typeof change?.before?.name === "string" ? change.before.name.trim() : "";
  const agent = name ? `the agent ${name}` : "an agent";
  const { visibility, mode } =
    args && typeof args === "object"
      ? (args as { visibility?: unknown; mode?: unknown })
      : { visibility: undefined, mode: undefined };
  switch (asked) {
    case "change":
      return visibility === "public"
        ? `share ${agent} with everyone's Bots`
        : `change ${agent}`;
    case "delete":
      return `remove ${agent}`;
    case "set_delegation": {
      const bot = botNamed(target) || "a Bot";
      return mode === "default"
        ? `put ${bot} back to how it works by default`
        : `change which agents ${bot} works with`;
    }
    default:
      return "change your agents";
  }
}

/**
 * The template a new Bot is made from, by the name its preview gives (`change.after.template`), or
 * "" for none.
 */
function templateNamed(target: unknown): string {
  const change =
    target && typeof target === "object"
      ? (target as { change?: { after?: { template?: { name?: unknown } } } })
          .change
      : undefined;
  const name = change?.after?.template?.name;
  return typeof name === "string" ? name.trim() : "";
}

/**
 * What `manage_bot` asks to do, as the Bot page's Manage section says it: "delete Scout", "pin
 * Scout to your list". A preview with no Bot's name says "a Bot". A new Bot from a template, as the
 * Templates tab says it: "make a new Bot from the Plan my day template".
 */
function manageBotAsk(action: unknown, name: string, template = ""): string {
  const bot = name || "a Bot";
  switch (action) {
    case "from_template":
      return template
        ? `make a new Bot from the ${template} template`
        : "make a new Bot from a template";
    case "pause":
      return `pause ${bot} for you`;
    case "resume":
      return `start ${bot} again for you`;
    case "pin":
      return `pin ${bot} to your Bots list`;
    case "unpin":
      return `unpin ${bot} from your Bots list`;
    case "hide":
      return `hide ${bot} from your Bots list`;
    case "unhide":
      return `put ${bot} back on your Bots list`;
    case "duplicate":
      return `make your own copy of ${bot}`;
    case "reset":
      return `reset ${bot}`;
    case "delete":
      return `delete ${bot}`;
    case "allow_handoff":
      return `let ${bot} hand work to another Bot`;
    case "stop_handoff":
      return `stop ${bot} handing work to another Bot`;
    // A Bot's Proactivity page, as it says it: what it has learned, Useful and Not useful, Turn back on.
    case "read_proactivity":
      return `read ${name ? `${name}'s` : "a Bot's"} proactivity`;
    case "teach_proactivity":
      return `teach ${bot} what's worth raising`;
    case "rate_raised":
      return `tell ${bot} whether what it raised was useful`;
    case "turn_proactivity_back_on":
      return `turn ${name ? `${name}'s` : "a Bot's"} proactivity back on`;
    // A Bot's Activity and Computer pages, as Stop and Restore say it.
    case "stop_handed_work":
      return `stop ${name ? `${name}'s` : "a Bot's"} delegated task`;
    case "restore_computer":
      return `restore ${name ? `${name}'s` : "a Bot's"} computer from a saved copy`;
    // Computer settings' Pause computer and Resume computer, for the person alone.
    case "pause_computer":
      return `pause ${name ? `${name}'s` : "a Bot's"} computer for you`;
    case "resume_computer":
      return `resume ${name ? `${name}'s` : "a Bot's"} computer for you`;
    // The Computer beside a conversation, as its Turn on says it.
    case "turn_on_computer":
      return `turn on ${name ? `${name}'s` : "a Bot's"} computer`;
    default:
      return `change ${bot}`;
  }
}

/**
 * What `create_bot` asks to do, as the New Bot sheet does it: "make a new Bot, CEO talks", by the
 * name its preview gives (`change.after.bot`), or the one asked for. A saved rule names none.
 */
function createBotAsk(args: unknown, target: unknown): string {
  const change =
    target && typeof target === "object"
      ? (target as { change?: { after?: { bot?: { name?: unknown } } } }).change
      : undefined;
  const previewed = change?.after?.bot?.name;
  const asked =
    args && typeof args === "object"
      ? (args as { name?: unknown }).name
      : undefined;
  const name =
    typeof previewed === "string" && previewed.trim()
      ? previewed.trim()
      : typeof asked === "string"
        ? asked.trim()
        : "";
  return name ? `make a new Bot, ${name}` : "make a new Bot";
}

/**
 * What `write_skill` asks to do, as its preview says it: "write a new skill, /weekly-report" when
 * there is no skill of the person's by that command (`change.before.skill` is null), "change your
 * skill /weekly-report" when there is. A saved rule, or a preview with no skill, says "write a skill".
 */
function writeSkillAsk(target: unknown): string {
  const change =
    target && typeof target === "object"
      ? (
          target as {
            change?: {
              before?: { skill?: unknown };
              after?: { skill?: { slug?: unknown } };
            };
          }
        ).change
      : undefined;
  const slug =
    typeof change?.after?.skill?.slug === "string"
      ? change.after.skill.slug.trim().replace(/^\//, "")
      : "";
  if (!slug || !change?.before || !("skill" in change.before))
    return "write a skill";
  return change.before.skill
    ? `change your skill /${slug}`
    : `write a new skill, /${slug}`;
}

/**
 * What `save_code_to_github` asks to do: "save code to fix/login on GitHub", by the branch its plan
 * names (`change.after.branch`) or the one asked for. A save that moves the branch off commits on
 * GitHub says so in the title too, since those commits leave the branch: "…, replacing its history".
 * The plan says it (`change.after.replaces`); before there is one, asking for it (`replaceHistory`)
 * does. A saved rule names no branch: "save code to GitHub".
 */
function saveCodeAsk(args: unknown, target: unknown): string {
  const plan =
    target && typeof target === "object"
      ? (
          target as {
            change?: { after?: { branch?: unknown; replaces?: unknown } };
          }
        ).change?.after
      : undefined;
  const asked =
    args && typeof args === "object"
      ? (args as { branch?: unknown; replaceHistory?: unknown })
      : {};
  const branch =
    typeof plan?.branch === "string" && plan.branch.trim()
      ? plan.branch.trim()
      : typeof asked.branch === "string"
        ? asked.branch.trim()
        : "";
  const replaces = plan
    ? Boolean(plan.replaces)
    : asked.replaceHistory === true;
  const where = branch
    ? `save code to ${branch} on GitHub`
    : "save code to GitHub";
  return replaces
    ? `${where}, replacing ${branch ? "its" : "a branch's"} history`
    : where;
}

/** What `share_bot` asks to do, as the Bot's Sharing page says it: "publish Scout". */
function shareBotAsk(action: unknown, name: string): string {
  const bot = name || "a Bot";
  switch (action) {
    case "publish":
      return `publish ${bot}`;
    case "unpublish":
      return `stop sharing ${bot}`;
    case "assign":
      return `pin ${bot} on a team's Bots lists`;
    case "unassign":
      return `stop pinning ${bot} on a team's Bots lists`;
    default:
      return `change who can use ${bot}`;
  }
}

/**
 * What `manage_bot_model_gateway` asks to do, as the switch on the Bot's Setup says it: "let Scout
 * use this OpenBot's models".
 */
function modelGatewayAsk(action: unknown, name: string): string {
  const bot = name || "a Bot";
  switch (action) {
    case "turn_on":
      return `let ${bot} use this OpenBot's models`;
    case "turn_off":
      return `stop ${bot} using this OpenBot's models`;
    default:
      return `change whether ${bot} uses this OpenBot's models`;
  }
}

/**
 * A TOOL'S OWN NAME FOR PEOPLE, where its listing gives one, or undefined where it gives none and the
 * caller says its name in words instead (`appToolName`).
 *
 * MCP gives a tool a `name` for programs and an optional `title` for people, and an older
 * `annotations.title`; a client shows `title`, then `annotations.title`, then the name (the
 * specification's Tool type, and `getDisplayName` in the official TypeScript and Python SDKs). A
 * broker's listing gives its display name the same way. What a server sends is its own words, so it
 * is kept to one line, cut at a word past {@link TOOL_TITLE_MAX} characters, and not taken where it
 * is only the name again (`post_message`, `GMAIL_SEND_EMAIL`): that reads no better than the name.
 */
export function toolTitleOf(tool: {
  name?: string;
  title?: unknown;
  annotations?: unknown;
}): string | undefined {
  const annotated =
    tool.annotations && typeof tool.annotations === "object"
      ? (tool.annotations as { title?: unknown }).title
      : undefined;
  return (
    shownToolTitle(tool.title, tool.name) ??
    shownToolTitle(annotated, tool.name)
  );
}

/** The longest tool title a card says; a longer one is cut at a word. */
export const TOOL_TITLE_MAX = 80;

/** Whether a tool's title names its app as a word of its own: "Create Linear issue" on Linear. */
function namesApp(title: string, app: string): boolean {
  const words = app
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(escaped)
    .join("\\s+");
  return (
    words !== "" && new RegExp(`(?:^|\\s)${words}(?=\\s|$)`, "i").test(title)
  );
}

function shownToolTitle(
  value: unknown,
  name: string | undefined,
): string | undefined {
  if (typeof value !== "string") return undefined;
  let said = value.replace(/\s+/g, " ").trim();
  if (!said) return undefined;
  // Only the name again, or a name's spelling (no space, words joined by _ . or -): not for people.
  if (name && said.toLowerCase() === name.toLowerCase()) return undefined;
  if (!/\s/.test(said) && /[_.]|[a-z]-[a-z]/i.test(said)) return undefined;
  if (said.length > TOOL_TITLE_MAX) {
    const cut = said.slice(0, TOOL_TITLE_MAX);
    const space = cut.lastIndexOf(" ");
    said = `${(space > TOOL_TITLE_MAX / 2 ? cut.slice(0, space) : cut).trim()}…`;
  }
  return said;
}

/**
 * What an approval's card, its place in the decision dock and its Inbox row are headed by: its phrase
 * (`approvalPhrase`), capitalised, so an action has one name everywhere. An app's tool is named by
 * `appToolName`, the one source the conversation's step line reads too, with the app by the name it
 * was added under: "Post message on E2E Chat", as the step line reads.
 *
 * FOUND IN THE END-TO-END RUN (1 Jan 2027): the dock's heading read "post message on e2e chat", the
 * tool's name and the app's key, because the server named it without the app's title and the card
 * capitalised it on its own, while the step line above it read "Post message on E2E Chat".
 */
export function approvalTitle(
  action: Parameters<typeof approvalPhrase>[0],
  whose?: string,
  titleOf?: AppTitleOf,
): string {
  return upperFirst(approvalPhrase(action, whose, titleOf));
}

function approvalParts(
  action: {
    toolRef: string;
    scope: string;
    target?: unknown;
    account?: string;
    args?: unknown;
    /** The tool's own title, as the server kept it from the app's listing (`toolTitleOf`). */
    toolTitle?: string;
    /** The app's name as the Apps page shows it, as the server kept it: where no lookup is given. */
    appTitle?: string;
  },
  titleOf?: AppTitleOf,
  /** Whose computer a Bot's own computer is, by name, for words with no subject: "Scout". */
  whose?: string,
): {
  action: string;
  place: string;
  /** Null when the action says where on its own, so nothing is added to it. */
  joiner: "on" | "in" | "" | null;
} {
  // A change to OpenBot's own settings, in its own words: "change your settings".
  if (action.toolRef.startsWith(`${SETTINGS_APP}/`)) {
    const ask = settingsAsk(
      action.toolRef.slice(SETTINGS_APP.length + 1),
      action.args,
      action.target,
    );
    if (ask)
      return { action: ask, place: connectorName(SETTINGS_APP), joiner: null };
  }
  // A Routines tool that does what a Routines screen does, by what it acts on: "delete the goal …".
  if (action.toolRef.startsWith(`${ROUTINES_APP}/`)) {
    const ask = routinesAsk(
      action.toolRef.slice(ROUTINES_APP.length + 1),
      action.target,
    );
    if (ask) return { action: ask, place: "", joiner: null };
  }
  /*
   * Sharing something private with other people, by who it goes to: "share private information with
   * Pipeline Bot". It read "openbot/share private information on handoff:" and a person's id.
   */
  if (action.toolRef === PRIVATE_SHARE_TOOL_REF) {
    const { audience, handOff } = (action.args ?? {}) as {
      audience?: unknown;
      handOff?: unknown;
    };
    // One card for a hand-off that also shares: "hand this to Pipeline Bot".
    if (typeof handOff === "string" && handOff.trim())
      return { action: "hand this to", place: handOff.trim(), joiner: "" };
    const label = typeof audience === "string" ? audience.trim() : "";
    // Work given to another person's Bot, by whose Bot it is (`anotherPersonsBot`).
    const bot = anotherPersonsBot(action.scope, label);
    if (bot)
      return {
        action: "share your private information with",
        place: bot.said,
        joiner: "",
      };
    /*
     * An app's send names its app and where it goes: "composio-slack: C0CPQKJ2HTN". It read "other
     * people", so the card hid where the text was going (PX-36 in the parity runs). Now it is the
     * place, on the app: "share private information with C0CPQKJ2HTN on Slack".
     */
    const sent = /^([^\s:]+):\s+(.+)$/.exec(label);
    if (sent?.[1] && sent[2])
      return {
        action: `share private information with ${sent[2]}`,
        place: namedApp(sent[1], titleOf),
        joiner: "on",
      };
    return {
      action: "share private information with",
      place: label && !label.includes(":") ? label : "other people",
      joiner: "",
    };
  }
  /*
   * Sharing an artifact, by what it is and who it would reach: "share “Q4 launch plan” with anyone
   * who has the link". The card's lines say exactly who is added and taken off.
   */
  if (action.toolRef === ARTIFACT_SHARE_TOOL_REF)
    return {
      action: artifactShareAsk(action.args, action.target),
      place: "",
      joiner: null,
    };
  /*
   * Deleting, copying, asking for access to or turning down a request for an artifact, and starting,
   * deleting or reopening a comment on one, by what it is: "delete “Q4 launch plan” and every version
   * of it", "comment on “Q4 launch plan”". The card's sentence and rows say what follows.
   */
  if (action.toolRef === ARTIFACT_MANAGE_TOOL_REF)
    return {
      action: artifactManageAsk(action.args, action.target),
      place: "",
      joiner: null,
    };
  if (action.toolRef === ARTIFACT_COMMENT_TOOL_REF)
    return {
      action: artifactCommentAsk(action.args, action.target),
      place: "",
      joiner: null,
    };
  // Handing work to another Bot, by the Bot it goes to: "ask Pipeline Bot".
  if (action.toolRef === HANDOFF_TOOL_REF)
    return { action: "ask", place: action.scope, joiner: "" };
  const slash = action.toolRef.indexOf("/");
  const app = action.toolRef.slice(0, slash);
  if (slash > 0 && app === action.scope) {
    // Named as the conversation's step line names it (`readToolName`), with its own title where its
    // app gave one.
    const { label, detail } = appToolName(
      app,
      action.toolRef.slice(slash + 1),
      action.toolTitle,
    );
    const words = lowerFirst(label);
    // The app by the name it was given: the caller's lookup, else the one the server kept.
    const place = appName(app, titleOf?.(app) ?? action.appTitle);
    // Said already, by the name it goes by: "create Linear issue". An app somebody named with a plain
    // word is still named ("get request on requests"), and so is one given a name of its own.
    const said = detail === undefined && place !== app && label.includes(place);
    return {
      action: action.account ? `${words} from ${action.account}` : words,
      place,
      joiner: said ? null : "on",
    };
  }
  /*
   * A browser action on the site it acts on, with the control it presses when the page named one:
   * "click the link “Python” on en.wikipedia.org". Activity said "Approve computer_click".
   */
  const browser = browserAction(action.toolRef, action.target);
  if (browser) return { action: browser, place: action.scope, joiner: "on" };
  /*
   * A computer's or a folder's own action in the words its step and its Activity row use. The card
   * said "write file on todo.txt in share" above a step that read "Save a file todo.txt in share".
   */
  const own = ownToolAttempt(action.toolRef.replace(/^host\//, "host_"));
  const words = own
    ? lowerFirst(own)
    : action.toolRef.replace(/^computer_|^host\//, "").replaceAll("_", " ");
  /*
   * A folder on the person's computer by the name Settings > Computer shows. Its scope is the id
   * OpenBot gave the grant, which kept a rule saved from the card on that grant, and read on the
   * card as "write file on host-grant-15407-1794112361547002000".
   */
  if (action.toolRef.startsWith("host/")) {
    const file = folderFile(action.target);
    const folder = folderName(action.target);
    // "save a file todo.txt in share"; a command or a listing is in the folder itself.
    if (file)
      return {
        action: words,
        place: inFolder(file, folder) ?? file,
        joiner: "",
      };
    if (folder) return { action: words, place: folder, joiner: "in" };
  }
  // A file on the Bot's own computer by its path, as its step names it, not the folder it is in.
  const path = computerFile(action.target);
  if (path) return { action: words, place: path, joiner: "" };
  /*
   * A command on the Bot's own computer, whose scope is its `workspace` (`approvalScopeOf` on the
   * server), by whose computer it is. FOUND IN DOGFOODING (8 Dec 2026): on OpenBot Cloud the card
   * read "Run a command on workspace" above a reason about the home folder and ~/.ssh, and the
   * person took it for a folder on their own computer, which no Bot there can reach.
   *
   * By the Bot's name where the words have no subject to say whose. FOUND IN DOGFOODING (16 Dec
   * 2026): the card's heading read "Run a command on its computer", and the person couldn't tell
   * whether "its" was the Bot, their own computer or some other one. A line that names the Bot
   * first ("Scout wants to run a command on its computer") keeps "its".
   */
  if (action.toolRef.startsWith("computer_") && action.scope === "workspace")
    return {
      action: words,
      place: whose ? `${whose}'s computer` : "its computer",
      joiner: "on",
    };
  return { action: words, place: action.scope, joiner: "on" };
}

/** Handles the model cites and the run carries, which name nothing a person could check. */
const INTERNAL_ARGS = new Set([
  "ref",
  "snapshotId",
  "toolCallId",
  "signal",
  // A share's fingerprint of what it sends, which the server matches an answer against.
  "contentDigest",
]);

/**
 * Whether an argument is OpenBot's or the run's, never the app's. A key that starts with two
 * underscores is reserved: `__version` is the app version OpenBot pins a call to, which no app
 * publishes and which is taken off before the call leaves. FOUND IN THE PARITY RUNS (PX-22, PX-28):
 * a Google Docs card read "Version: 20261125_00".
 */
function internalArg(key: string): boolean {
  return INTERNAL_ARGS.has(key) || key.startsWith("__");
}

/**
 * Whether an argument only stands for the person's own default, which says nothing to them: the
 * signed-in account (`user_id: "me"`, Gmail's and Microsoft Graph's word for it) or their main
 * calendar (`calendar_id: "primary"`). SEEN IN REAL USE (NX-03, 12 Dec 2026): a send
 * card read "User ID: me". The card's title already says whose account acts.
 */
export function placeholderArg(key: string, value: unknown): boolean {
  if (typeof value !== "string") return false;
  const said = value.trim().toLowerCase();
  const words = keyWords(key).toLowerCase().split(" ");
  if (said === "me" || said === "self" || said === "@me")
    return words.some((word) =>
      ["user", "owner", "account", "person", "sender", "author", "id"].includes(
        word,
      ),
    );
  return said === "primary" && words.includes("calendar");
}

/**
 * A message named by its timestamp (Slack's `ts`: seconds since 1970, a dot, microseconds), as the
 * time it was sent: "Dec 12, 2026, 9:24 AM", never `1797096216.707399`. Where the server named the
 * message by its first line, that is shown instead. Undefined for anything else.
 */
function messageTime(key: string, value: unknown): string | undefined {
  if (typeof value !== "string" || !/^\d{9,11}\.\d{1,9}$/.test(value.trim()))
    return undefined;
  const last = wordsOf(key).at(-1);
  if (last !== "ts" && last !== "timestamp") return undefined;
  // Through the one way a time is written (./time-text), never broken inside.
  return (
    formatDateTime(Number.parseFloat(value) * 1000, MESSAGE_TIME, "en-US") ||
    undefined
  );
}
/** A message's time, as its card writes it: "Dec 12, 2026, 9:24 AM". */
const MESSAGE_TIME: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
};

/** How OpenBot asks before a Bot shares something private with other people. */
export const PRIVATE_SHARE_TOOL_REF = "openbot/share_private_information";
/** How OpenBot asks before a Bot hands work to another Bot. */
const HANDOFF_TOOL_REF = "bot/message_bot";

/**
 * Another person's Bot that a share gives work to (`handoff:<its owner>`), by whose Bot it is:
 * "Sam Rivera's Bot “Pipeline”", as the server names it, with Sam Rivera as who reads it. A request
 * from a server that named only the Bot ("LangGraph (TypeScript)", a colleague's Bot named after the
 * framework it ran on) reads "someone else's Bot “LangGraph (TypeScript)”", never as if the name were
 * an engine of OpenBot's. Undefined for any other audience.
 */
function anotherPersonsBot(
  scope: string,
  label: string,
): { said: string; owner: string | undefined } | undefined {
  if (!scope.startsWith("handoff:") || !label) return undefined;
  const named = /^(.+)'s Bot “.+”$/.exec(label);
  if (named?.[1]) return { said: label, owner: named[1] };
  return { said: `someone else's Bot “${label}”`, owner: undefined };
}

/**
 * What a request to share something private says under its title, on every card that shows one (the
 * web app's conversation card, Needs you and the Bot's page, OpenBot Mobile's Notifications, chat and
 * shared-conversation cards): what is shared, who reads it and why, in a sentence or two, and the text
 * itself. Undefined for any other request.
 *
 * Work given to another person's Bot is instructions written for that Bot, so it is `forBot`: the
 * card says in words what it is, and shows the instructions only when asked. A post to a channel or a
 * group is what those people will read, so it is shown as it is.
 *
 * Its own fields (`audience`, `recipients`, `contentDigest`, `preview`) are the server's. FOUND IN
 * DOGFOODING (18 Dec 2026): OpenBot Mobile listed them as they came, "Audience: LangGraph
 * (TypeScript)", "Recipients: 1" and "Preview:" over a Chief of Staff's whole instructions to a
 * colleague's Bot (times in Unix seconds, "Already known and not to repeat: …"), under a title that
 * named the audience by its key, "share private information on handoff:1Mt7…". The person couldn't
 * tell what was shared, with whom, or why. One rule for every card, so no surface reads them out again.
 */
export function shareWords(action: {
  toolRef: string;
  scope?: string;
  target?: unknown;
  args?: unknown;
}):
  | { caption: string | undefined; text: string | undefined; forBot: boolean }
  | undefined {
  if (action.toolRef !== PRIVATE_SHARE_TOOL_REF) return undefined;
  const share = (action.args ?? {}) as {
    preview?: unknown;
    audience?: unknown;
    handOff?: unknown;
  };
  const text =
    typeof share.preview === "string" && share.preview.trim()
      ? share.preview
      : undefined;
  const kind = (action.target as { kind?: unknown } | undefined)?.kind;
  const scope =
    action.scope ??
    (kind === "handoff"
      ? `handoff:${String((action.target as { id?: unknown }).id ?? "")}`
      : "");
  const label = typeof share.audience === "string" ? share.audience.trim() : "";
  const bot = anotherPersonsBot(scope, label);
  if (!bot) return { caption: undefined, text, forBot: false };
  const reader = bot.owner ?? "That Bot's owner";
  const read = `${reader} can read the instructions it gets, which may include things from your private conversations.`;
  const caption =
    typeof share.handOff === "string" && share.handOff.trim()
      ? `This hands the work to ${bot.said}. ${read}`
      : `This asks that Bot to do part of the work for you. ${read}`;
  return { caption, text, forBot: true };
}

/**
 * What an approval would send, as labelled lines for its card: "Text: hello", "To: sam@example.test".
 * The card showed the arguments as JSON, and a click read `{ "ref": "f3e43", "snapshotId": 4 }`, two
 * handles to a page snapshot nobody can see. Those are left out, so a click has nothing to add to its
 * title and shows no lines at all. Everything else stays whole: nobody allows what they were not shown.
 */
export function approvalDetails(
  args: unknown,
): { label: string; value: string }[] {
  if (!args || typeof args !== "object" || Array.isArray(args)) return [];
  return Object.entries(args).flatMap(([key, value]) => {
    if (
      internalArg(key) ||
      value === undefined ||
      value === null ||
      placeholderArg(key, value)
    )
      return [];
    const text = messageTime(key, value) ?? readableValue(value);
    if (!text) return [];
    const words = keyWords(key);
    const label = words ? upperFirst(words) : key;
    return [{ label, value: text }];
  });
}

/** An argument's name in words, initialisms in capitals: `sheetId` as "sheet ID". */
function keyWords(key: string): string {
  return wordsOf(key)
    .map((word) => ACRONYMS[word] ?? word)
    .join(" ");
}

function upperFirst(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The parts of a value that say something a structured message carries for its shape, not its
 * words: a Slack block's `type`, a rich-text run's `style`.
 */
const STRUCTURE_KEYS = new Set(["type", "style", "emoji", "verbatim"]);

/**
 * A value as a person reads it, never as JSON. FOUND IN THE PARITY RUNS (PX-36): a Slack message's
 * `blocks` reached the card as raw JSON. Text is kept wherever it sits in the structure, a list of
 * words reads as a list, and a yes or no as one; the structure itself is left out. Any app, any shape.
 */
export function readableValue(value: unknown, depth = 0): string {
  if (value === undefined || value === null || depth > 6) return "";
  if (typeof value === "string") return value === CUT ? "" : value;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every(operationOf))
      return operationLines(value, depth).join("\n");
    const flat = value.every(
      (entry) => typeof entry !== "object" || entry === null,
    );
    return value
      .map((entry) => readableValue(entry, depth + 1))
      .filter(Boolean)
      .join(flat ? ", " : "\n");
  }
  if (typeof value === "object") {
    if (!carriesWords(value, undefined, depth))
      return settingLines(value as Record<string, unknown>, depth).join("\n");
    return Object.entries(value)
      .filter(([key]) => !STRUCTURE_KEYS.has(key) && !internalArg(key))
      .map(([, entry]) => readableValue(entry, depth + 1))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/*
 * SETTINGS READ BY THEIR NAMES. FOUND IN THE PARITY RUNS (PX-22, PX-28): a Google Docs edit card read
 * "pageBreakBefore,spaceAbove …" and a Google Sheets one a column of bare numbers. Those arguments
 * hold no words for a person: they are a list of edits (`{ updateTextStyle: { fields: "fontSize" } }`)
 * or a structure of settings (a rule's ranges, condition and format), and the numbers, flags and
 * codes in them, cut short for the card besides, mean nothing without the names they sit under. So
 * a structure that carries no words is read by its names, "Start row index 9", "Format (text format,
 * background color)", and a list of edits as one line per kind of edit with what it changes,
 * "Update text style: font size (8 times)". A structure that carries words (a Slack message's
 * blocks) still reads as its words. Any app, any shape: nothing here names an app.
 */

/** What the server shows in place of a value too deep to put on a card (`approvalPreview`). */
const CUT = "…";

/**
 * Whether a structure carries words a person wrote: a phrase anywhere in it, or a single word under
 * a name for text (`text: "Thanks"`). An id, a code, a list of field names or a number is not words.
 */
function carriesWords(
  value: unknown,
  key: string | undefined,
  depth: number,
): boolean {
  if (depth > 6) return false;
  if (typeof value === "string")
    return (
      /\s/.test(value.trim()) ||
      (key !== undefined &&
        value !== CUT &&
        wordsOf(key).some(
          (word) => MESSAGE_WORDS.has(word) || TITLE_WORDS.has(word),
        ))
    );
  if (Array.isArray(value))
    return value.some((entry) => carriesWords(entry, key, depth + 1));
  if (value && typeof value === "object")
    return Object.entries(value).some(
      ([name, entry]) =>
        !STRUCTURE_KEYS.has(name) &&
        !internalArg(name) &&
        carriesWords(entry, name, depth + 1),
    );
  return false;
}

/** Whether a value holds anything the card can show, rather than only what was cut from it. */
function known(value: unknown, depth = 0): boolean {
  if (value === undefined || value === null || depth > 6) return false;
  if (typeof value === "string") return value !== CUT && value !== "";
  if (Array.isArray(value))
    return value.some((entry) => known(entry, depth + 1));
  if (typeof value === "object")
    return Object.entries(value).some(
      ([key, entry]) => !internalArg(key) && known(entry, depth + 1),
    );
  return true;
}

/** An app's code as words, `CUSTOM_FORMULA` as "custom formula"; anything else as it is. */
function codeWords(text: string): string {
  return /^[A-Z][A-Z\d]*(?:_[A-Z\d]+)+$/.test(text)
    ? wordsOf(text).join(" ")
    : text;
}

/** Whether an argument names which fields an edit changes: Google's `fields`, a REST `updateMask`. */
function namesFields(key: string): boolean {
  return wordsOf(key).some((word) => word === "fields" || word === "mask");
}

/**
 * A list of field names as words: "pageBreakBefore,spaceAbove" as "page break before, space above",
 * and "userEnteredFormat(backgroundColor,textFormat.bold)" as "background color, bold". Kept as it
 * is when it isn't such a list.
 */
function fieldNames(text: string): string {
  let flat = text.replace(/\s+/g, "");
  for (let pass = 0; pass < 4 && flat.includes("("); pass++)
    flat = flat.replace(/[\w.]+\(([^()]*)\)/g, "$1");
  if (!/^[A-Za-z*][\w.*]*(?:,[A-Za-z*][\w.*]*)*$/.test(flat)) return text;
  const names = flat
    .split(",")
    .map((path) => path.split(".").pop() ?? "")
    .map((leaf) => (leaf === "*" ? "everything" : wordsOf(leaf).join(" ")))
    .filter(Boolean);
  return [...new Set(names)].join(", ");
}

/** One setting: its name in words and what it is set to, if the card was given that. */
type Setting = { label: string; detail: string; nested: boolean };

function settingOf(
  key: string,
  value: unknown,
  depth: number,
  keepUnknown: boolean,
): Setting | undefined {
  if (internalArg(key) || value === undefined || value === null) return;
  // A structure's kind, "type: CUSTOM_FORMULA", is said as the kind alone: "custom formula".
  if (key === "type")
    return typeof value === "string" && known(value)
      ? { label: codeWords(value), detail: "", nested: false }
      : undefined;
  if (STRUCTURE_KEYS.has(key)) return;
  const label = keyWords(key);
  if (!known(value) && !keepUnknown) return;
  // Cut, or a group of values all cut ("background color" with its red, green and blue cut): its
  // name says what it sets.
  const leaves =
    typeof value !== "object" ||
    Object.values(value).every(
      (entry) => typeof entry !== "object" || entry === null,
    );
  if (depth > 6 || (leaves && !known(value)))
    return { label, detail: "", nested: false };
  if (typeof value === "string")
    return {
      label,
      detail: namesFields(key)
        ? fieldNames(value)
        : /\s/.test(value.trim())
          ? `“${value.trim()}”`
          : codeWords(value),
      nested: false,
    };
  if (typeof value === "boolean")
    return { label, detail: value ? "yes" : "no", nested: false };
  if (typeof value === "number")
    return { label, detail: String(value), nested: false };
  return {
    label,
    detail: settingsPhrase(value, depth, keepUnknown),
    nested: true,
  };
}

function phraseOf(setting: Setting | undefined): string {
  if (!setting) return "";
  if (!setting.detail) return setting.label;
  if (!setting.label) return setting.detail;
  return setting.nested
    ? `${setting.label} (${setting.detail})`
    : `${setting.label} ${setting.detail}`;
}

/** A structure's settings as one phrase: "sheet ID 0, start row index 9, end row index 24". */
function settingsPhrase(
  value: unknown,
  depth: number,
  keepUnknown: boolean,
): string {
  if (depth > 6) return "";
  if (Array.isArray(value))
    return value
      .map((entry) => settingsPhrase(entry, depth + 1, keepUnknown))
      .filter(Boolean)
      .join("; ");
  if (value && typeof value === "object")
    return Object.entries(value)
      .map(([key, entry]) =>
        phraseOf(settingOf(key, entry, depth + 1, keepUnknown)),
      )
      .filter(Boolean)
      .join(", ");
  if (!known(value)) return "";
  if (typeof value === "string") return codeWords(value);
  if (typeof value === "boolean") return value ? "yes" : "no";
  return String(value);
}

/** A structure of settings as one line per setting: "Ranges: sheet ID 0, start row index 9". */
function settingLines(value: Record<string, unknown>, depth: number): string[] {
  return Object.entries(value).flatMap(([key, entry]) => {
    const setting = settingOf(key, entry, depth + 1, true);
    if (!setting) return [];
    const label = upperFirst(setting.label);
    return [setting.detail ? `${label}: ${setting.detail}` : label];
  });
}

/**
 * An entry of a list of edits, as its name and what it carries: `{ updateTextStyle: {…} }`. Google
 * Docs, Sheets and Slides take their edits this way, and so do other apps' batch calls. The name is
 * an action of more than one word, so a structure such as `{ text: { content } }` is not taken for one.
 */
function operationOf(
  entry: unknown,
): [string, Record<string, unknown>] | undefined {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
  const keys = Object.keys(entry);
  if (keys.length !== 1) return;
  const name = keys[0] ?? "";
  const body = (entry as Record<string, unknown>)[name];
  if (
    wordsOf(name).length < 2 ||
    !body ||
    typeof body !== "object" ||
    Array.isArray(body)
  )
    return;
  return [name, body as Record<string, unknown>];
}

/**
 * A list of edits, one line per kind of edit and what it changes: the fields it names where it names
 * them, its settings otherwise. The same edit made in several places is one line with a count.
 */
function operationLines(value: unknown[], depth: number): string[] {
  const counted = new Map<string, number>();
  for (const entry of value) {
    const operation = operationOf(entry);
    if (!operation) continue;
    const [name, body] = operation;
    const fields = Object.entries(body).find(
      ([key, field]) => namesFields(key) && typeof field === "string",
    );
    const detail =
      typeof fields?.[1] === "string"
        ? fieldNames(fields[1])
        : settingsPhrase(body, depth + 2, false);
    const line = detail ? `${humanise(name)}: ${detail}` : humanise(name);
    counted.set(line, (counted.get(line) ?? 0) + 1);
  }
  return [...counted].map(([line, times]) =>
    times > 1 ? `${line} (${times} times)` : line,
  );
}

/** Argument words that name where an action goes: a person, a channel, a page, a folder. */
const WHERE_WORDS = new Set([
  "to",
  "cc",
  "bcc",
  "recipient",
  "recipients",
  "attendee",
  "attendees",
  "invitee",
  "invitees",
  "guest",
  "guests",
  "channel",
  "conversation",
  "chat",
  "thread",
  "user",
  "users",
  "email",
  "emails",
  "parent",
  "folder",
  "calendar",
  "spreadsheet",
  "sheet",
  "document",
  "doc",
  "database",
  "page",
  "repo",
  "repository",
  "project",
  "board",
  "list",
  "team",
  "workspace",
  "destination",
  "path",
]);
/** Argument words that name what an action writes: the message, the body, the page's text. */
const MESSAGE_WORDS = new Set([
  "text",
  "message",
  "body",
  "content",
  "markdown",
  "html",
  "comment",
  "blocks",
]);
/** Argument words that name what an action is about: a subject line, a title. */
const TITLE_WORDS = new Set(["subject", "title", "summary", "name"]);

/**
 * What an action does, as its approval card says it: where it goes (the recipients, the channel,
 * the page), what it is called (its subject or title), the words it writes, and anything else it
 * carries, each as a person reads it. Read from the names of its arguments, as any app names them,
 * so it holds for an app nobody has seen before. A card showed none of this for an email or a Slack
 * post, and raw JSON for a message update (PX-36, PX-44 in the parity runs).
 */
export function actionSummary(args: unknown): {
  where: { label: string; value: string }[];
  title: { label: string; value: string }[];
  message: string | undefined;
  rest: { label: string; value: string }[];
} {
  const where: { label: string; value: string }[] = [];
  const title: { label: string; value: string }[] = [];
  const rest: { label: string; value: string }[] = [];
  const messages: string[] = [];
  if (!args || typeof args !== "object" || Array.isArray(args))
    return { where, title, message: undefined, rest };
  for (const [key, value] of Object.entries(args)) {
    const [line] = approvalDetails({ [key]: value });
    if (!line) continue;
    const words = wordsOf(key);
    // A message's timestamp (`message_ts`) says which message, not what it says.
    const which = words.at(-1) === "ts" || words.at(-1) === "timestamp";
    if (!which && words.some((word) => MESSAGE_WORDS.has(word)))
      messages.push(plainText(line.value));
    else if (words.some((word) => WHERE_WORDS.has(word))) where.push(line);
    else if (words.some((word) => TITLE_WORDS.has(word))) title.push(line);
    else rest.push(line);
  }
  return {
    where,
    title,
    message: messages.filter(Boolean).join("\n\n") || undefined,
    rest,
  };
}

/** An HTML body as its words, so a card shows the letter rather than its markup. */
function plainText(text: string): string {
  if (!/<\/?[a-z][^>]*>/i.test(text)) return text;
  return text
    .replace(/<(br|\/p|\/div|\/li|\/h\d)\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Whether an approval is about an app's own tool: "send message on Slack", not a browser step. */
export function isAppToolAction(action: {
  toolRef: string;
  scope: string;
}): boolean {
  const slash = action.toolRef.indexOf("/");
  return (
    slash > 0 &&
    action.toolRef.slice(0, slash) === action.scope &&
    action.toolRef !== PRIVATE_SHARE_TOOL_REF &&
    !action.toolRef.startsWith(`${SETTINGS_APP}/`)
  );
}

/**
 * What the thing an action names by its id is, as the app described it when the card was raised:
 * who a draft goes to, its subject and a preview, a file's name, an event's title and time. The
 * server sends it as `target.item` beside what the action was aimed at; a server that sends none, or
 * an action that names nothing by id, has none. Read by the same names as an action's arguments
 * (`actionSummary`), so it needs no list of apps.
 */
export function approvalItemOf(
  target: unknown,
): Record<string, unknown> | undefined {
  if (!target || typeof target !== "object" || Array.isArray(target))
    return undefined;
  const item = (target as { item?: unknown }).item;
  return item && typeof item === "object" && !Array.isArray(item)
    ? (item as Record<string, unknown>)
    : undefined;
}

/** Argument words a person reads in capitals. */
const ACRONYMS: Record<string, string> = {
  url: "URL",
  id: "ID",
  // Slack names a message by its timestamp (`ts`, `thread_ts`): it is the message a person picks.
  ts: "message",
};

/**
 * A saved approval rule's title, in the words its approval card used for the action it covers:
 * "Click", "Send email on Gmail", "Any action on Gmail". The list titled each rule by its tool id
 * ("computer_click", "mcp/gmail/*"). `place` is true when the title already names where the rule
 * applies, so the line under it need not say "on composio-gmail" again. A pattern a person typed
 * that matches several actions some other way is kept as they wrote it.
 */
export function ruleTitle(
  rule: { toolRef: string; scope: string },
  titleOf?: AppTitleOf,
): {
  title: string;
  place: boolean;
} {
  const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  if (rule.toolRef === "*") return { title: "Any action", place: false };
  if (rule.toolRef === "host/*")
    return { title: "Any action in your folders", place: false };
  /*
   * A rule kept for one action and place of a tool, as Claude Code keeps a permission under a tool
   * and its specifier: "openbot-settings/manage_bot_folders(create_folder, place=mine)". Titled as
   * the tool is, with what it covers after it in plain words.
   */
  const specified = /^(.+)\(([^()]+)\)$/.exec(rule.toolRef);
  if (specified?.[1] && specified[2]) {
    const base = ruleTitle({ ...rule, toolRef: specified[1] }, titleOf);
    return {
      title: `${base.title} (${specifierWords(specified[2])})`,
      place: base.place,
    };
  }
  const ref = rule.toolRef.replace(/^mcp\//, "");
  const slash = ref.indexOf("/");
  if (slash > 0 && !ref.startsWith("host/")) {
    const app = ref.slice(0, slash);
    const tool = ref.slice(slash + 1);
    if (app.includes("*")) return { title: rule.toolRef, place: false };
    const named = rule.scope === "*" || rule.scope === app;
    if (tool === "*")
      return {
        title: `Any action on ${namedApp(app, titleOf)}`,
        place: named,
      };
    if (tool.includes("*")) return { title: rule.toolRef, place: false };
    // A rule for a settings change is titled as its card was: "Change your settings".
    const ask =
      app === SETTINGS_APP
        ? settingsAsk(tool, undefined, undefined)
        : undefined;
    if (ask) return { title: upper(ask), place: named };
    return {
      title: upper(
        approvalPhrase({ toolRef: ref, scope: app }, undefined, titleOf),
      ),
      place: named,
    };
  }
  if (ref.includes("*")) return { title: rule.toolRef, place: false };
  return {
    title: upper(approvalWords({ toolRef: ref, scope: rule.scope }).action),
    place: false,
  };
}

/** Where a Bot admin folder is, as the Bots page names it. */
const PLACE_WORDS: Record<string, string> = {
  mine: "My bots",
  library: "Org library",
};

/** A rule's specifier in a person's words: "create_folder, place=mine" is "create folder, My bots". */
function specifierWords(specifier: string): string {
  return specifier
    .split(",")
    .map((part) => {
      const [key, value] = part.trim().split("=", 2);
      if (value === undefined) return (key ?? "").replaceAll("_", " ");
      if (key === "place") return PLACE_WORDS[value] ?? value;
      return value.replaceAll("_", " ");
    })
    .filter(Boolean)
    .join(", ");
}

/** What a browser action asks to do, said as its step says it. */
const BROWSER_ACTIONS: Record<string, string> = {
  computer_navigate: "open a page",
  computer_click: "click",
  computer_type: "fill in a field",
  computer_key: "press a key",
  computer_scroll: "scroll the page",
};

/** A page control's role in the words a person uses for it. */
const CONTROL_WORDS: Record<string, string> = {
  link: "link",
  button: "button",
  checkbox: "checkbox",
  radio: "option",
  option: "option",
  tab: "tab",
  menuitem: "menu item",
  switch: "switch",
  textbox: "field",
  searchbox: "search field",
  combobox: "list",
};

/**
 * A browser action in words, naming the control it presses from the label the server resolved
 * (`target.element`), never the ref and snapshot the model cited. Undefined for any other action.
 */
function browserAction(toolRef: string, target: unknown): string | undefined {
  const own = ownBrowserAction(toolRef, target);
  if (own) return own;
  const base = BROWSER_ACTIONS[toolRef];
  if (!base) return undefined;
  const element =
    target && typeof target === "object"
      ? (target as { element?: { role?: unknown; name?: unknown } }).element
      : undefined;
  const name =
    typeof element?.name === "string"
      ? element.name.replace(/\s+/g, " ").trim()
      : "";
  const role =
    typeof element?.role === "string" ? CONTROL_WORDS[element.role] : undefined;
  if (toolRef === "computer_click") {
    if (name) return `click ${role ? `the ${role} ` : ""}“${clipName(name)}”`;
    return role ? `click ${/^[aeiou]/.test(role) ? "an" : "a"} ${role}` : base;
  }
  if (toolRef === "computer_type" && name) return `fill in “${clipName(name)}”`;
  return base;
}

/**
 * A Bot's step in the person's own signed-in browser (`own-browser/<action>`), on the site it acts
 * on: "use your browser on copilotkit.ai", "click the button “Send” in your browser on
 * copilotkit.ai". It always says "your browser", so the card never reads as the Bot's own.
 */
function ownBrowserAction(
  toolRef: string,
  target: unknown,
): string | undefined {
  if (!toolRef.startsWith("own-browser/")) return undefined;
  const action = toolRef.slice("own-browser/".length);
  const element =
    target && typeof target === "object"
      ? (target as { element?: { role?: unknown; name?: unknown } }).element
      : undefined;
  const name =
    typeof element?.name === "string"
      ? element.name.replace(/\s+/g, " ").trim()
      : "";
  const role =
    typeof element?.role === "string" ? CONTROL_WORDS[element.role] : undefined;
  if (action === "click") {
    if (name)
      return `click ${role ? `the ${role} ` : ""}“${clipName(name)}” in your browser`;
    return "click in your browser";
  }
  if (action === "type")
    return name
      ? `fill in “${clipName(name)}” in your browser`
      : "type in your browser";
  return "use your browser";
}

/** A control's label, short enough for a title. */
function clipName(name: string): string {
  const chars = Array.from(name);
  return chars.length > 60 ? `${chars.slice(0, 59).join("")}…` : name;
}

/** The path a file action on the Bot's own computer names (`target.filePath`), or undefined. */
function computerFile(target: unknown): string | undefined {
  if (!target || typeof target !== "object") return undefined;
  const { filePath } = target as { filePath?: unknown };
  return typeof filePath === "string" && filePath.trim() ? filePath : undefined;
}

/**
 * A file and the folder on the person's computer it is in, said the same way on the approval card,
 * on the step and in Activity: "todo.txt in share". A step on the whole folder (a listing, a
 * command) is "in share". Undefined when neither is known.
 */
export function inFolder(
  file: string | undefined,
  folder: string | undefined,
): string | undefined {
  if (file && folder) return `${file} in ${folder}`;
  if (folder) return `in ${folder}`;
  return file || undefined;
}

/** The file a folder action's target names, or undefined for the folder itself. */
function folderFile(target: unknown): string | undefined {
  if (!target || typeof target !== "object") return undefined;
  const { relativePath } = target as { relativePath?: unknown };
  return typeof relativePath === "string" &&
    relativePath.trim() &&
    relativePath !== "."
    ? relativePath
    : undefined;
}

/** The name of the folder a folder action's target names, or undefined. */
function folderName(target: unknown): string | undefined {
  if (!target || typeof target !== "object") return undefined;
  const { displayName } = target as { displayName?: unknown };
  return typeof displayName === "string" && displayName.trim()
    ? displayName
    : undefined;
}

type OwnTool = {
  running: string;
  done: string;
  /**
   * What was asked for, for a step that was blocked: "Save a file", not "Saved a file". A blocked
   * step did not happen, so its line says what was tried. Without it the line keeps `done`.
   */
  attempted?: string;
  /**
   * What a step that did not work says, where `done` would claim it happened: "Didn't draw an
   * interface". Without it the line says "<done>, didn't work", as a command that ran and failed does.
   */
  failed?: string;
  /** The argument naming what the step acted on, said beside its words: a file's path. */
  subject?: "path";
  /**
   * What it was given and what it answered were both written for the model (a tool search's query
   * and limit), so its step in a folded group says what it did and does not open.
   */
  answersTheModel?: true;
  /**
   * Whether it only asks the person to do something, and answers with how their part went, never
   * with anything a drawing could show: a component asked for beside it in one step is then drawn
   * (`shared/tool-steps.ts`). Unsaid is false, so a tool is held to the same-step rule until its
   * entry says otherwise, and `shared/tests/drawn-beside.test.ts` holds every tool that asks the
   * person to say which it is.
   */
  asksThePersonOnly?: boolean;
};

/** A goal's tools, under the names they are offered as. */
function goalTools(names: {
  create: string;
  list: string;
  update: string;
  report: string;
  run: string;
  pause: string;
  resume: string;
  complete: string;
}): Record<string, OwnTool> {
  return {
    [names.create]: { running: "Creating a goal", done: "Created a goal" },
    [names.list]: { running: "Checking goals", done: "Checked goals" },
    [names.update]: { running: "Updating a goal", done: "Updated a goal" },
    [names.report]: {
      running: "Recording progress",
      done: "Recorded progress",
    },
    [names.run]: { running: "Starting a goal", done: "Started a goal" },
    [names.pause]: { running: "Pausing a goal", done: "Paused a goal" },
    [names.resume]: { running: "Resuming a goal", done: "Resumed a goal" },
    [names.complete]: {
      running: "Marking a goal complete",
      done: "Marked a goal complete",
    },
  };
}

/**
 * The tools OpenBot itself offers a Bot, named in words somebody chose.
 *
 * These are not MCP names, so nothing above rewrites them, and the bare identifier is what a line
 * would otherwise say: "show_app_access", shimmering, while the Bot works out what an app is for the
 * person. Named twice, for the moment and for afterwards, because a line is drawn while it runs AND
 * left on screen once done.
 *
 * EVERY ONE OF THEM, including those the app draws a card for. A card is the usual picture, but the
 * same call is also a step inside a subtask, a line in a conversation opened where its card is not
 * registered, and a line in a run with no browser at all. The server's own test
 * reads every tool OpenBot registers and fails on one missing here.
 */
const OWN_TOOLS: Record<string, OwnTool> = {
  [SHOW_APP_ACCESS_TOOL]: {
    running: "Checking connector access",
    done: "Checked connector access",
    answersTheModel: true,
  },
  // The time now, which a Bot reads before judging what is due or new on a long run.
  [CURRENT_TIME_TOOL]: {
    running: "Checking the time",
    done: "Checked the time",
    answersTheModel: true,
  },
  // Reading a web page without the browser (`web-fetch.ts`), in the words a research app's page read has.
  [WEB_FETCH_TOOL]: {
    running: "Reading a web page",
    done: "Read a web page",
    attempted: "Read a web page",
    failed: "Didn't read a web page",
  },
  /*
   * Reading how to do a kind of work before doing it (`bot-guides.ts`): acting on a web page, making
   * an artifact, building a document. What it reads is written for the model.
   */
  [READ_GUIDE_TOOL]: {
    running: "Checking how to do this",
    done: "Checked how to do this",
    answersTheModel: true,
  },
  // Loading one of the Bot's skills (`load-skill.ts`). What it reads is written for the model.
  [LOAD_SKILL_TOOL]: {
    running: "Using a skill",
    done: "Used a skill",
    answersTheModel: true,
  },
  [SEARCH_TOOLS]: {
    running: "Looking for a tool",
    done: "Looked for a tool",
    answersTheModel: true,
  },
  // OpenBot's search where the provider's own finds the tools a Bot holds: it finds what could be added.
  openbot_find_tools_to_add: {
    running: "Looking for a connector to add",
    done: "Looked for a connector to add",
    answersTheModel: true,
  },
  /*
   * The stub that waits in every tool list from the first step, so a tool a search loads joins a list
   * that already defers one (the server's `deferredPlaceholder`). It is not a tool: a call to it runs
   * nothing and tells the model to load the tool it meant first.
   */
  openbot_deferred_placeholder: {
    running: "Getting a tool ready",
    done: "Got a tool ready",
    attempted: "Use a tool it hadn't loaded",
    failed: "Didn't use a tool it hadn't loaded",
    answersTheModel: true,
  },
  // Drawn only when the server couldn't turn it into the tool it names; see `CALL_FOUND_TOOL`.
  [CALL_FOUND_TOOL]: {
    running: "Using a tool it found",
    done: "Used a tool it found",
    attempted: "Use a tool it found",
    failed: "Couldn't use a tool it found",
    answersTheModel: true,
  },
  [RECALL_EARLIER_RESULTS]: {
    running: "Rereading an earlier result",
    done: "Reread an earlier result",
    answersTheModel: true,
  },
  // A page of a file attached to the conversation. Its text is the person's own file, already theirs.
  [READ_ATTACHMENT_TOOL]: {
    running: "Reading an attached file",
    done: "Read an attached file",
    answersTheModel: true,
  },
  // The next part of an app's long answer: the app's own text, so its step opens like the app's.
  [READ_RESULT_PART]: {
    running: "Reading the next part of an answer",
    done: "Read the next part of an answer",
  },
  // Claude Code's own search over the tools a Claude Agent SDK Bot holds, the same step as the one
  // above (`TOOL_SEARCH` in agent-claude-sdk/src/adapter.py).
  ToolSearch: {
    running: "Looking for a tool",
    done: "Looked for a tool",
    answersTheModel: true,
  },

  // Bringing someone else in.
  // Its answer is what the person said, which a drawing beside it could only have guessed.
  ask_person: {
    running: "Asking you",
    done: "Asked you",
    asksThePersonOnly: false,
  },
  message_bot: { running: "Asking another Bot", done: "Asked another Bot" },
  [SUBAGENT_TOOL]: { running: "Working on a subtask", done: "Ran a subtask" },
  // What the person's other Bots found: their open items, last proactive run and routine results.
  [READ_BOT_FINDINGS_TOOL]: {
    running: "Reading what your Bots found",
    done: "Read what your Bots found",
  },
  // What is under way for the person: tasks finished, failed or stalled, approvals waiting, failed runs
  // and broken app connections (`openbot_read_in_flight`, offered where the tool above is).
  openbot_read_in_flight: {
    running: "Reading what's under way",
    done: "Read what's under way",
  },
  [DELEGATE_TOOL]: { running: "Starting a task", done: "Started a task" },
  [FOLLOW_UP_TOOL]: {
    running: "Telling a task more",
    done: "Told a task more",
  },
  [STOP_TOOL]: { running: "Stopping a task", done: "Stopped a task" },
  // The tasks this conversation handed out that are still open, read before the Bot decides whether a
  // message is new work or more for one of them (`openbot_read_open_jobs`, offered while any is open).
  openbot_read_open_jobs: {
    running: "Checking open tasks",
    done: "Checked open tasks",
  },
  // Its answer is the task the person picked, which a drawing beside it could only have guessed.
  [WHICH_JOB_TOOL]: {
    running: "Asking which task you mean",
    done: "Asked which task you mean",
    asksThePersonOnly: false,
  },
  [REACT_TOOL]: { running: "Reacting", done: "Reacted" },
  [LINK_TOOL]: {
    running: "Finding the task thread",
    done: "Found the task thread",
  },
  // A voice conversation handing what was said to the Bot behind it.
  ask_agent: { running: "Asking the Bot", done: "Asked the Bot" },

  // Artifacts: what a Bot makes for the person, changes, finds, exports and shares.
  [ARTIFACT_CREATE_TOOL]: {
    running: "Making an artifact",
    done: "Made an artifact",
    attempted: "Make an artifact",
    failed: "Didn't make an artifact",
  },
  [ARTIFACT_EDIT_TOOL]: {
    running: "Editing an artifact",
    done: "Edited an artifact",
    attempted: "Edit an artifact",
    failed: "Didn't edit the artifact",
  },
  [ARTIFACT_REWRITE_TOOL]: {
    running: "Rewriting an artifact",
    done: "Rewrote an artifact",
    attempted: "Rewrite an artifact",
    failed: "Didn't rewrite the artifact",
  },
  [ARTIFACT_PATCH_TOOL]: {
    running: "Updating an artifact",
    done: "Updated an artifact",
    attempted: "Update an artifact",
    failed: "Didn't update the artifact",
  },
  [ARTIFACT_RENAME_TOOL]: {
    running: "Renaming an artifact",
    done: "Renamed an artifact",
    attempted: "Rename an artifact",
    failed: "Didn't rename the artifact",
  },
  [ARTIFACT_READ_TOOL]: {
    running: "Reading an artifact",
    done: "Read an artifact",
  },
  [ARTIFACT_LIST_TOOL]: {
    running: "Looking through artifacts",
    done: "Looked through artifacts",
  },
  [ARTIFACT_VERSIONS_TOOL]: {
    running: "Checking an artifact's versions",
    done: "Checked an artifact's versions",
  },
  [ARTIFACT_RESTORE_TOOL]: {
    running: "Restoring a version",
    done: "Restored a version",
    attempted: "Restore a version",
    failed: "Didn't restore the version",
  },
  [ARTIFACT_EXPORT_TOOL]: {
    running: "Making a file",
    done: "Made a file",
    attempted: "Make a file",
    failed: "Didn't make the file",
  },
  [ARTIFACT_SHARE_TOOL]: {
    running: "Sharing an artifact",
    done: "Shared an artifact",
    attempted: "Share an artifact",
    failed: "Didn't share the artifact",
  },
  /*
   * Pin and unpin are one tool; the step reads the same either way, and the card says which it was
   * ("Pinned for you", "Unpinned").
   */
  [ARTIFACT_PIN_TOOL]: {
    running: "Pinning an artifact",
    done: "Pinned an artifact",
    attempted: "Pin an artifact",
    failed: "Didn't pin the artifact",
  },
  /*
   * Delete, duplicate, ask for access, list and turn down requests: one tool, so the step reads the
   * same for each, and its card says which it was ("Deleted", "Copied", "Asked for access").
   */
  [ARTIFACT_MANAGE_TOOL]: {
    running: "Working on an artifact",
    done: "Worked on an artifact",
    attempted: "Change an artifact",
    failed: "Didn't change the artifact",
  },
  // The comments people leave on an artifact.
  [ARTIFACT_COMMENTS_READ_TOOL]: {
    running: "Reading comments",
    done: "Read comments",
  },
  [ARTIFACT_COMMENT_REPLY_TOOL]: {
    running: "Replying to a comment",
    done: "Replied to a comment",
    attempted: "Reply to a comment",
    failed: "Didn't reply to the comment",
  },
  [ARTIFACT_COMMENT_RESOLVE_TOOL]: {
    running: "Resolving a comment",
    done: "Resolved a comment",
    attempted: "Resolve a comment",
    failed: "Didn't resolve the comment",
  },
  // Start, delete and reopen are one tool; the card says which it was.
  [ARTIFACT_COMMENT_TOOL]: {
    running: "Commenting on an artifact",
    done: "Commented on an artifact",
    attempted: "Comment on an artifact",
    failed: "Didn't change the comments",
  },

  // Skills: the ones it learned, and the ones a person writes with it.
  copilotkit_load_skill: { running: "Using a skill", done: "Used a skill" },
  copilotkit_read_skill_file: {
    running: "Reading a file from a skill",
    done: "Read a file from a skill",
  },
  list_skills: {
    running: "Checking existing skills",
    done: "Checked existing skills",
  },
  read_skill: { running: "Reading a skill", done: "Read a skill" },
  list_skill_tools: {
    running: "Checking available tools",
    done: "Checked available tools",
  },
  save_skill: { running: "Proposing a skill", done: "Proposed a skill" },

  /*
   * Drawing a generated interface in the conversation. The runtime offers it, not an OpenBot
   * registration, so `built-in-tool-labels.test.ts` cannot find it; its words go here by hand.
   */
  render_ui: {
    running: "Drawing an interface",
    done: "Drew an interface",
    attempted: "Draw an interface",
    failed: "Didn't draw an interface",
  },
  /*
   * Reading how to draw an interface before drawing it: the components it names, and how to call
   * `render_ui`. The server offers it beside `render_ui` and answers it in the run, so it is named
   * here by hand as `render_ui` is. What it asks and reads is written for the model.
   */
  read_ui_guide: {
    running: "Getting ready to draw",
    done: "Got ready to draw",
    answersTheModel: true,
  },

  // Making a Bot from a conversation.
  list_bots: {
    running: "Checking existing Bots",
    done: "Checked existing Bots",
  },
  read_bot: {
    running: "Reading a Bot's instructions",
    done: "Read a Bot's instructions",
  },
  list_bot_skills: {
    running: "Checking available skills",
    done: "Checked available skills",
  },
  save_bot: { running: "Proposing a new Bot", done: "Proposed a new Bot" },

  // Its memory of you.
  recall_personal_memory: {
    running: "Checking its memory of you",
    done: "Checked its memory of you",
  },
  remember_personal_fact: {
    running: "Saving a memory",
    done: "Saved a memory",
  },
  save_observed_memory: {
    running: "Noting something about you",
    done: "Noted something about you",
  },
  form_memory: {
    running: "Noting something about you",
    done: "Noted something about you",
  },
  forget_personal_memory: {
    running: "Forgetting a memory",
    done: "Forgot a memory",
  },

  // Follow-ups, check-ins and next steps.
  schedule_follow_up: {
    running: "Scheduling a follow-up",
    done: "Scheduled a follow-up",
  },
  list_follow_ups: {
    running: "Checking follow-ups",
    done: "Checked follow-ups",
  },
  cancel_follow_up: {
    running: "Cancelling a follow-up",
    done: "Cancelled a follow-up",
  },
  [OFFER_CHECK_IN_TOOL]: {
    running: "Offering a check-in",
    done: "Offered a check-in",
  },
  suggest_next_step: {
    running: "Suggesting a next step",
    done: "Suggested a next step",
  },
  clear_next_step: {
    running: "Clearing a next step",
    done: "Cleared a next step",
  },
  // A Chief of Staff keeping back something its Bots raised, with the reason Activity shows.
  openbot_hold_back_next_step: {
    running: "Holding back a next step",
    done: "Held back a next step",
  },
  // The morning brief: the Chief of Staff writing it, and its card, which OpenBot says.
  openbot_post_morning_brief: {
    running: "Writing the morning brief",
    done: "Wrote the morning brief",
  },
  openbot_morning_brief: {
    running: "Posting the morning brief",
    done: "Morning brief",
  },
  // A run nobody was watching, paused at its limit to ask the person: its card, which OpenBot puts on
  // the run (run-paused.ts).
  [RUN_PAUSED_TOOL]: {
    running: "Pausing to check with you",
    done: "Paused to check with you",
    // A card the person answers, held to the rule as a card, as every approval and question is.
    asksThePersonOnly: false,
  },
  // A look that raised something: its card, which OpenBot says in the Chief of Staff's conversation.
  openbot_look_raised: {
    running: "Posting what the look found",
    done: "What the look found",
  },

  // Goals. The `*_responsibility` names are what a goal's tools were called before they said goal,
  // kept so the steps in a conversation recorded then still read as words.
  ...goalTools({
    create: "create_goal",
    list: "list_goals",
    update: "update_goal",
    report: "report_goal_progress",
    run: "run_goal",
    pause: "pause_goal",
    resume: "resume_goal",
    complete: "complete_goal",
  }),
  ...goalTools({
    create: "create_responsibility",
    list: "list_responsibilities",
    update: "update_responsibility",
    report: "report_responsibility_progress",
    run: "run_responsibility",
    pause: "pause_responsibility",
    resume: "resume_responsibility",
    complete: "complete_responsibility",
  }),

  // The browser. A folded group names these steps in the same words (`browser-activity.ts`).
  computer_navigate: { running: "Opening page", done: "Opened page" },
  computer_read: { running: "Reading page", done: "Read page" },
  computer_snapshot: { running: "Inspecting page", done: "Inspected page" },
  computer_click: { running: "Clicking on page", done: "Clicked on page" },
  computer_type: { running: "Filling in field", done: "Filled in field" },
  computer_key: { running: "Pressing key", done: "Pressed key" },
  computer_scroll: { running: "Scrolling page", done: "Scrolled page" },
  computer_screenshot: {
    running: "Taking a screenshot",
    done: "Took a screenshot",
  },
  // The browser's log: what its pages wrote to the console, and the requests they made.
  openbot_browser_console_messages: {
    running: "Reading the page's console",
    done: "Read the page's console",
  },
  openbot_browser_network_requests: {
    running: "Checking the page's requests",
    done: "Checked the page's requests",
  },
  openbot_browser_network_request: {
    running: "Reading a request",
    done: "Read a request",
  },

  // The person's own signed-in browser, through OpenBot Recorder. Every step says whose browser it is.
  // Deprecated (8 Dec 2026): no Bot is offered these any more; kept so a call already in a
  // conversation still reads in words.
  openbot_own_browser_open: {
    running: "Opening a page in your browser",
    done: "Opened a page in your browser",
    attempted: "Open a page in your browser",
    failed: "Didn't open a page in your browser",
  },
  openbot_own_browser_read: {
    running: "Reading a page in your browser",
    done: "Read a page in your browser",
    attempted: "Read a page in your browser",
    failed: "Didn't read a page in your browser",
  },
  openbot_own_browser_click: {
    running: "Clicking in your browser",
    done: "Clicked in your browser",
    attempted: "Click in your browser",
    failed: "Didn't click in your browser",
  },
  openbot_own_browser_type: {
    running: "Typing in your browser",
    done: "Typed in your browser",
    attempted: "Type in your browser",
    failed: "Didn't type in your browser",
  },

  // A person's Windows computer, which they and their Bot take turns on. Its programs are "programs":
  // an app is a service a Bot uses, like Gmail.
  // A step it didn't do (no computer yet, or refused there) says what was tried, never its done words.
  desktop_list_windows: {
    running: "Listing windows",
    done: "Listed windows",
    attempted: "List windows",
    failed: "Didn't list windows",
  },
  desktop_snapshot: {
    running: "Inspecting window",
    done: "Inspected window",
    attempted: "Inspect window",
    failed: "Didn't inspect window",
  },
  desktop_screenshot: {
    running: "Taking a screenshot",
    done: "Took a screenshot",
    attempted: "Take a screenshot",
    failed: "Didn't take a screenshot",
  },
  desktop_launch_app: {
    running: "Opening program",
    done: "Opened program",
    attempted: "Open program",
    failed: "Didn't open program",
  },
  desktop_focus_window: {
    running: "Switching window",
    done: "Switched window",
    attempted: "Switch window",
    failed: "Didn't switch window",
  },
  desktop_click: {
    running: "Clicking in window",
    done: "Clicked in window",
    attempted: "Click in window",
    failed: "Didn't click in window",
  },
  desktop_type: {
    running: "Filling in field",
    done: "Filled in field",
    attempted: "Fill in field",
    failed: "Didn't fill in field",
  },
  desktop_key: {
    running: "Pressing key",
    done: "Pressed key",
    attempted: "Press key",
    failed: "Didn't press key",
  },
  desktop_scroll: {
    running: "Scrolling window",
    done: "Scrolled window",
    attempted: "Scroll window",
    failed: "Didn't scroll window",
  },

  // The Bot's computer, and folders on yours. The same action reads the same on either.
  computer_list_files: {
    running: "Listing files",
    done: "Listed files",
    attempted: "List files",
  },
  computer_read_file: {
    running: "Reading a file",
    done: "Read a file",
    attempted: "Read a file",
    subject: "path",
  },
  computer_write_file: {
    running: "Saving a file",
    done: "Saved a file",
    attempted: "Save a file",
    subject: "path",
  },
  computer_send_file: {
    running: "Sending a file",
    done: "Sent a file",
    attempted: "Send a file",
    subject: "path",
  },
  // A file a Bot sent with its contents, from wherever it made it. Read as the computer's send is.
  [SEND_FILE_CONTENTS_TOOL]: {
    running: "Sending a file",
    done: "Sent a file",
    attempted: "Send a file",
    failed: "Didn't send a file",
  },
  // A Bot's checklist of a long job. The app draws it as one (plan-tool.tsx); where it does not, a
  // line. Its answer is a note for the model.
  [UPDATE_PLAN_TOOL]: {
    running: "Updating the plan",
    done: "Updated the plan",
    answersTheModel: true,
  },
  [GENERATE_IMAGE_TOOL]: {
    running: "Making an image",
    done: "Made an image",
    attempted: "Make an image",
    failed: "Didn't make an image",
  },
  computer_run_command: {
    running: "Running a command",
    done: "Ran a command",
    attempted: "Run a command",
  },
  host_list_folders: {
    running: "Checking your folders",
    done: "Checked your folders",
    attempted: "Check your folders",
  },
  host_list_files: {
    running: "Listing files",
    done: "Listed files",
    attempted: "List files",
  },
  host_read_file: {
    running: "Reading a file",
    done: "Read a file",
    attempted: "Read a file",
    subject: "path",
  },
  host_write_file: {
    running: "Saving a file",
    done: "Saved a file",
    attempted: "Save a file",
    subject: "path",
  },
  host_run_command: {
    running: "Running a command",
    done: "Ran a command",
    attempted: "Run a command",
  },

  // Asking the person, from the computer. Each answers only whether the person's part went through
  // (the value typed, the login used and the page they left are never in it), so a drawing beside one
  // is drawn.
  computer_request_help: {
    running: "Asking you for help",
    done: "Asked you for help",
    asksThePersonOnly: true,
  },
  computer_request_secret: {
    running: "Waiting for you to fill in a field",
    done: "Asked you to fill in a field",
    asksThePersonOnly: true,
  },
  computer_request_sign_in: {
    running: "Waiting for you to sign in",
    done: "Asked you to sign in",
    asksThePersonOnly: true,
  },
  report_refusal: {
    running: "Noting a declined request",
    done: "Noted a declined request",
  },
};

/**
 * Every name the table above has words for: each tool OpenBot offers a Bot, and some names it reads
 * that others offer. `shared/tests/own-tool-namespace.test.ts` holds a new one to OpenBot's own
 * namespace.
 */
export const OWN_TOOL_NAMES: readonly string[] = Object.keys(OWN_TOOLS);

/** The namespace every tool OpenBot adds is named in (`shared/tests/own-tool-namespace.test.ts`). */
const OWN_NAMESPACE = "openbot_";

/**
 * Whether a tool is one of OpenBot's own: named in the table above, or in OpenBot's namespace, so a
 * tool added after this copy was built counts too. What such a tool answers is OpenBot's, and a
 * person never reads it as JSON.
 */
export function isOwnTool(name: string): boolean {
  return Object.hasOwn(OWN_TOOLS, name) || name.startsWith(OWN_NAMESPACE);
}

/** One of OpenBot's own tools in words, or null for any other name. */
export function ownToolLabel(name: string, running = false): string | null {
  const own = Object.hasOwn(OWN_TOOLS, name) ? OWN_TOOLS[name] : undefined;
  if (!own) return null;
  return running ? own.running : own.done;
}

/**
 * What one of OpenBot's own steps asked for, for a step that was blocked and so did not happen, or
 * null when it has no words of its own for that.
 */
export function ownToolAttempt(name: string): string | null {
  const own = Object.hasOwn(OWN_TOOLS, name) ? OWN_TOOLS[name] : undefined;
  return own?.attempted ?? null;
}

/**
 * What one of OpenBot's own steps says when it did not work and so did not happen ("Didn't draw an
 * interface"), or null when it has no words of its own for that.
 */
export function ownToolFailedLabel(name: string): string | null {
  const own = Object.hasOwn(OWN_TOOLS, name) ? OWN_TOOLS[name] : undefined;
  return own?.failed ?? null;
}

/**
 * What one of OpenBot's own steps acted on, read from its arguments (a JSON string while it streams,
 * or already parsed): the file a file step read or saved. Undefined for any other step, and for
 * arguments not yet complete.
 */
export function ownToolSubject(
  name: string,
  args: unknown,
): string | undefined {
  const own = Object.hasOwn(OWN_TOOLS, name) ? OWN_TOOLS[name] : undefined;
  if (!own?.subject) return undefined;
  let value = args;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (!value || typeof value !== "object") return undefined;
  const subject = (value as Record<string, unknown>)[own.subject];
  return typeof subject === "string" && subject.trim()
    ? subject.trim()
    : undefined;
}

/**
 * Whether a tool only asks the person to do something, as its entry above says (`asksThePersonOnly`).
 * False for every other name: a tool OpenBot does not know, a connected Bot's own included.
 */
export function asksThePersonOnly(name: string): boolean {
  return (
    Object.hasOwn(OWN_TOOLS, name) &&
    OWN_TOOLS[name]?.asksThePersonOnly === true
  );
}

/** What each of OpenBot's own tools says of `asksThePersonOnly`, undefined where its entry is silent. */
export function asksThePersonOnlySaid(): Readonly<
  Record<string, boolean | undefined>
> {
  return Object.fromEntries(
    Object.entries(OWN_TOOLS).map(([name, tool]) => [
      name,
      tool.asksThePersonOnly,
    ]),
  );
}

/** Whether a step's arguments and answer were written for the model and are not shown to the person. */
export function answersTheModel(name: string): boolean {
  return (
    Object.hasOwn(OWN_TOOLS, name) && OWN_TOOLS[name]?.answersTheModel === true
  );
}

/**
 * The app behind a brokered server key, or null for a server this deployment dials itself.
 *
 * A brokered server is keyed `<broker>-<app>` — `composio-gmail`, `arcade-Gmail` — because the broker is how the
 * credential is held and two brokers could both offer Gmail. Neither of those is the reader's
 * business: they asked their Bot about their email, not about which company holds the grant. This
 * is the same argument the research relabelling above makes, and the answer is the same — which
 * broker a deployment buys through is an administrator's fact, on the Bot's access page.
 *
 * Only the prefix is removed, never the app. "Gmail" is what was acted upon and stays legible.
 * `brokeredApp` lives with the one naming rule, in `./app-name`.
 */

/**
 * `routines` and `routine` are the same word for this purpose.
 *
 * A vendor names the server for the collection and the tool for the one item —
 * `mcp__routines__create_routine` — so the exact-substring test that stops "Search notes notes" lets
 * "Create routine routines" straight through, and it reads as a typo rather than as a label.
 *
 * Dropping one trailing `s` from each side before comparing is the whole of the difference between
 * those two cases. This is not a stemmer and must not grow into one: the only thing it has to catch
 * is one vendor writing the same noun twice, once plural and once not.
 */
function singular(word: string): string {
  return word.endsWith("s") ? word.slice(0, -1) : word;
}

/**
 * `search_notes` as "Search notes".
 *
 * Vendors write tool names in snake_case, camelCase or a mixture, and the only thing they agree on
 * is that the first word is a verb. Splitting on both and sentence-casing the result gets a phrase
 * that reads as an action without anybody maintaining a table of names.
 */
export function humanise(tool: string): string {
  const words = wordsOf(tool).join(" ");
  if (words.length === 0) return tool;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * `google-drive`, `google_drive` and `googleDrive` all split to the same `["google", "drive"]`.
 * An initialism ends where the next capitalised word starts: `getHTMLContent` is
 * `["get", "html", "content"]`, not `["get", "htmlcontent"]`. A lone `s` after it is its plural,
 * not a word: `listAPIs` is `["list", "apis"]` and `listPRsForRepo` is
 * `["list", "prs", "for", "repo"]`, not `["list", "ap", "is"]`.
 *
 * The same splitting `humanise` does for a tool name, pulled out so a server key can be broken into
 * words too rather than compared as one opaque token.
 */
function wordsOf(text: string): string[] {
  return text
    .replace(/[_-]+/g, " ")
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)(?![A-Z]s(?![a-z]))([A-Z][a-z])/g, "$1 $2")
    .trim()
    .toLowerCase()
    .split(" ")
    .filter((word) => word.length > 0);
}

/**
 * Whether `needle` occurs in `haystack` as a run of whole words, in order and unbroken.
 *
 * This is the whole-word alternative to a substring test: `["routine"]` must line up with a word
 * in `["create", "routine"]`, not merely appear inside one of its letters.
 */
function containsPhrase(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0) return false;
  for (let start = 0; start + needle.length <= haystack.length; start++) {
    if (needle.every((word, offset) => haystack[start + offset] === word))
      return true;
  }
  return false;
}
