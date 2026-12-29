import { describe, expect, test } from "bun:test";
import {
  answersTheModel,
  approvalPhrase,
  approvalWords,
  readToolName,
} from "@openbot/shared/tool-name";

/**
 * What the person watching is told a Bot just did.
 *
 * The names under test are the ones the model is offered, which carry the server and a separator
 * that exists to keep two vendors' `search` apart. A reader should never see either.
 */
describe("naming a tool call", () => {
  test("a Claude Agent SDK Bot looking for a tool says so, as any Bot's tool search does", () => {
    for (const name of ["search_tools", "ToolSearch"]) {
      expect(readToolName(name)).toEqual({ label: "Looked for a tool" });
      expect(readToolName(name, true)).toEqual({ label: "Looking for a tool" });
      expect(answersTheModel(name)).toBe(true);
    }
  });

  test("a connected Bot's call of a tool it found is put in words, when it is drawn at all", () => {
    expect(readToolName("call_found_tool")).toEqual({
      label: "Used a tool it found",
    });
    expect(readToolName("call_found_tool", true)).toEqual({
      label: "Using a tool it found",
    });
    expect(answersTheModel("call_found_tool")).toBe(true);
  });

  test("a research call says what it did and not which provider did it", () => {
    for (const name of [
      "mcp__exa__web_search_exa",
      "mcp__exa-authenticated__web_search_exa",
      "mcp__parallel__web_search",
      "mcp__firecrawl__firecrawl_search",
    ]) {
      expect(readToolName(name)).toEqual({ label: "Search the web" });
    }
    expect(readToolName("mcp__exa__web_fetch_exa")).toEqual({
      label: "Read web pages",
    });
    expect(readToolName("mcp__firecrawl__firecrawl_scrape")).toEqual({
      label: "Read web pages",
    });
    // Only the research pair is relabelled; a provider's other tools keep their own names.
    expect(readToolName("mcp__firecrawl__firecrawl_map")).toEqual({
      label: "Map",
      detail: "Firecrawl",
    });
  });

  test("an MCP tool reads as an action against a named server", () => {
    expect(readToolName("mcp__slack__post_message")).toEqual({
      label: "Post message",
      detail: "Slack",
    });
  });

  test("a vendor that leads its tools with its own name is named once, as the connector", () => {
    expect(readToolName("mcp__notion__notion-fetch")).toEqual({
      label: "Fetch",
      detail: "Notion",
    });
    expect(readToolName("mcp__google-drive__google_drive_search")).toEqual({
      label: "Search",
      detail: "Google Drive",
    });
  });

  test("the server is dropped when the action already names it", () => {
    // "Search notes notes" reads as a bug rather than a label.
    expect(readToolName("mcp__notes__search_notes")).toEqual({
      label: "Search notes",
    });
  });

  test("the server is dropped when the action names it in the singular", () => {
    // A vendor names the server for the collection and the tool for the one item it acts on, so the
    // label is singular where the server is plural. The reader should not be shown "Create routine
    // routines".
    expect(readToolName("mcp__routines__create_routine")).toEqual({
      label: "Create routine",
    });
  });

  test("a goal's tools on the Routines connector read as a goal's run reads them", () => {
    // Asked for a goal in a conversation, the step read "Create goal" beside "routines".
    expect(readToolName("mcp__routines__create_goal")).toEqual({
      label: "Created a goal",
    });
    expect(readToolName("mcp__routines__list_goals", true)).toEqual({
      label: "Checking goals",
    });
  });

  test("camelCase from a vendor reads the same way", () => {
    // The server is dropped here too: the vendor put it in the tool name themselves.
    expect(readToolName("mcp__jira__searchJiraIssues")).toEqual({
      label: "Search jira issues",
    });
  });

  test("an initialism in camelCase is its own word", () => {
    // The capital that starts the next word ends the initialism, so HTML and Content stay apart.
    expect(readToolName("mcp__web__getHTMLContent")).toEqual({
      label: "Get HTML content",
      detail: "web",
    });
    expect(readToolName("mcp__github__getPRDiff")).toEqual({
      label: "Get PR diff",
      detail: "GitHub",
    });
    expect(readToolName("listMCPServers")).toEqual({
      label: "List mcp servers",
    });
  });

  test("a plural initialism in camelCase stays one word", () => {
    // The s after an initialism makes it plural, it does not start a word: APIs, not AP and Is.
    expect(readToolName("mcp__catalog__listAPIs")).toEqual({
      label: "List APIs",
      detail: "catalog",
    });
    expect(readToolName("mcp__web__getURLs")).toEqual({
      label: "Get URLs",
      detail: "web",
    });
    expect(readToolName("mcp__github__listPRs")).toEqual({
      label: "List PRs",
      detail: "GitHub",
    });
    expect(readToolName("mcp__docs__createPDFs")).toEqual({
      label: "Create PDFs",
      detail: "docs",
    });
    expect(readToolName("mcp__users__getIDs")).toEqual({
      label: "Get IDs",
      detail: "users",
    });
    // A plural initialism in the middle of a name is still one word, and the next word still splits.
    expect(readToolName("mcp__github__listPRsForRepo")).toEqual({
      label: "List PRs for repo",
      detail: "GitHub",
    });
    expect(readToolName("getIDsByName")).toEqual({
      label: "Get ids by name",
    });
  });

  test("ordinary camelCase and snake_case names split as before", () => {
    expect(readToolName("searchNotes")).toEqual({ label: "Search notes" });
    expect(readToolName("search_notes")).toEqual({ label: "Search notes" });
    expect(readToolName("list-repos")).toEqual({ label: "List repos" });
    expect(readToolName("getUserById")).toEqual({ label: "Get user by id" });
    expect(readToolName("mcp__notes__searchNotes")).toEqual({
      label: "Search notes",
    });
    expect(readToolName("mcp__google-drive__list_files")).toEqual({
      label: "List files",
      detail: "Google Drive",
    });
  });

  test("a tool name containing the separator keeps all of it", () => {
    // The server is the first segment and everything after it is the tool, however many
    // separators the vendor used.
    expect(readToolName("mcp__box__list__files")).toEqual({
      label: "List files",
      detail: "Box",
    });
  });

  test("a brokered connector's action is named without any vendor's prefix", () => {
    // Composio is how this deployment reaches Gmail, which is plumbing: the reader asked their Bot
    // about their email, not about which broker holds the grant. Composio also prefixes every tool
    // with the app, so the app is dropped from the action and named once, beside it.
    expect(readToolName("mcp__composio-gmail__GMAIL_FETCH_EMAILS")).toEqual({
      label: "Fetch emails",
      detail: "Gmail",
    });
    expect(readToolName("mcp__composio-airtable__AIRTABLE_LIST_BASES")).toEqual(
      { label: "List bases", detail: "Airtable" },
    );
    expect(
      readToolName("mcp__composio-googlecalendar__GOOGLECALENDAR_CREATE_EVENT"),
    ).toEqual({ label: "Create event", detail: "Google Calendar" });
  });

  test("an action that does not lead with its connector is kept whole, beside the connector", () => {
    expect(readToolName("mcp__composio-gmail__FETCH_EMAILS")).toEqual({
      label: "Fetch emails",
      detail: "Gmail",
    });
  });

  test("an Arcade connector is named as the connector, never as arcade-", () => {
    // Arcade already strips its toolkit from the action, so only the broker prefix is left to drop.
    expect(readToolName("mcp__arcade-Gmail__ListEmails")).toEqual({
      label: "List emails",
      detail: "Gmail",
    });
  });

  test("a name outside MCP and the label table still reads in words", () => {
    // A component's line is drawn before its renderer may have loaded, and a model can call a name
    // it was never offered. Either way the line says it in words, from the first frame.
    expect(readToolName("showBarChart")).toEqual({ label: "Show bar chart" });
    expect(readToolName("web_search", true)).toEqual({ label: "Web search" });
    expect(readToolName("web_search")).toEqual({ label: "Web search" });
    expect(readToolName("", true)).toEqual({ label: "Using a tool" });
    expect(readToolName("__")).toEqual({ label: "Used a tool" });
  });

  test("the server is dropped when a hyphenated server's words are already in the label", () => {
    // The server is one token with a separator inside it, `google-drive`. A word-at-a-time compare
    // against the label's words never matches a token that never appears as a whole word itself, so
    // this needs the same splitting `humanise` already does for the tool name.
    expect(readToolName("mcp__google-drive__search_google_drive")).toEqual({
      label: "Search google drive",
    });
  });

  test("the server is dropped when an underscored server's words are already in the label", () => {
    // Same case as the hyphenated server, spelled with an underscore instead. Either separator has to
    // split into the same words.
    expect(readToolName("mcp__google_drive__search_google_drive")).toEqual({
      label: "Search google drive",
    });
  });

  test("a multi-token server the label does not name is kept as detail", () => {
    // "Search files" does not say "google" or "drive" anywhere, so the server still belongs on
    // screen. This is what proves the check was tightened rather than deleted.
    expect(readToolName("mcp__google-drive__search_files")).toEqual({
      label: "Search files",
      detail: "Google Drive",
    });
  });

  test("the server is kept when the singular of its name only matches the label's verb", () => {
    // singular("posts") is "post", which is also the verb `humanise` put first in "Post message".
    // That is a coincidence with the verb, not the server being named as the thing acted upon, so
    // "posts" still belongs on screen.
    expect(readToolName("mcp__posts__post_message")).toEqual({
      label: "Post message",
      detail: "posts",
    });
  });

  test("the server is kept when the singular of its name only matches the label's verb, second case", () => {
    // Same shape as `posts`/`post_message`: singular("lists") is "list", which collides with the
    // verb in "List files" rather than naming the server as the thing acted upon.
    expect(readToolName("mcp__lists__list_files")).toEqual({
      label: "List files",
      detail: "lists",
    });
  });
});

describe("this deployment's own tools", () => {
  test("show_app_access is named for what it is doing, then for what it did", () => {
    expect(readToolName("show_app_access", true)).toEqual({
      label: "Checking connector access",
    });
    expect(readToolName("show_app_access")).toEqual({
      label: "Checked connector access",
    });
  });

  test("generate_image says it is making an image, then that it made one", () => {
    expect(readToolName("generate_image", true)).toEqual({
      label: "Making an image",
    });
    expect(readToolName("generate_image")).toEqual({ label: "Made an image" });
  });

  test("any other bare name reads in words, never as its identifier", () => {
    expect(readToolName("run_command", true)).toEqual({ label: "Run command" });
  });
});

/**
 * What an approval says it waits on, from the `toolRef` and `scope` the server asks under: an app's
 * tool as `<app>/<tool>` on the app, a computer action on the site it acts on, a command on the
 * computer it runs on.
 */
describe("naming what an approval asks to do", () => {
  test("a connector's tool reads as the action in words, on the connector by its name", () => {
    expect(
      approvalWords({ toolRef: "requests/get_request", scope: "requests" }),
    ).toEqual({ action: "get request", place: "requests" });
    expect(
      approvalWords({
        toolRef: "google-drive/createFile",
        scope: "google-drive",
      }),
    ).toEqual({ action: "create file", place: "Google Drive" });
  });

  test("a brokered connector is named as the connector, and its action without the connector's prefix", () => {
    expect(
      approvalWords({
        toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
        scope: "composio-gmail",
      }),
    ).toEqual({ action: "send email", place: "Gmail" });
    expect(
      approvalWords({
        toolRef: "arcade-Slack/SendMessage",
        scope: "arcade-Slack",
      }),
    ).toEqual({ action: "send message", place: "Slack" });
  });

  test("a computer action keeps its words, and a file or a command reads as its step does", () => {
    expect(
      approvalWords({ toolRef: "computer_click", scope: "example.com" }),
    ).toEqual({ action: "click", place: "example.com" });
    /*
     * A command or a file on the Bot's own computer is on its computer, never "on workspace", which
     * read as a folder on the person's own computer (dogfooding, 8 Dec 2026).
     */
    expect(
      approvalWords({ toolRef: "computer_write_file", scope: "workspace" }),
    ).toEqual({ action: "save a file", place: "its computer" });
    expect(
      approvalPhrase({ toolRef: "computer_run_command", scope: "workspace" }),
    ).toBe("run a command on its computer");
    // A card's heading has no subject for "its", so it names whose (dogfooding, 16 Dec 2026).
    expect(
      approvalPhrase(
        { toolRef: "computer_run_command", scope: "workspace" },
        "Scout",
      ),
    ).toBe("run a command on Scout's computer");
    expect(
      approvalWords({ toolRef: "host/run_command", scope: "grant-1" }),
    ).toEqual({ action: "run a command", place: "grant-1" });
  });

  test("a share reads as who it goes to, and a hand-off as the Bot it asks", () => {
    expect(
      approvalWords({
        toolRef: "openbot/share_private_information",
        scope: "handoff:usr_dana",
        args: { audience: "Pipeline Bot", recipients: 1 },
      }),
    ).toEqual({
      action: "share your private information with",
      place: "someone else's Bot “Pipeline Bot”",
    });
    // Named by whose Bot it is where the server says so, never by an id or as if it were OpenBot's.
    expect(
      approvalWords({
        toolRef: "openbot/share_private_information",
        scope: "handoff:usr_sam",
        args: { audience: "Sam Rivera's Bot “LangGraph (TypeScript)”" },
      }),
    ).toEqual({
      action: "share your private information with",
      place: "Sam Rivera's Bot “LangGraph (TypeScript)”",
    });
    // A share named by its address alone says who in words, never the address.
    expect(
      approvalWords({
        toolRef: "openbot/share_private_information",
        scope: "group:g1:members:9f2c",
        args: { audience: "group:g1:members:9f2c" },
      }),
    ).toEqual({
      action: "share private information with",
      place: "other people",
    });
    expect(
      approvalWords({ toolRef: "bot/message_bot", scope: "Pipeline Bot" }),
    ).toEqual({ action: "ask", place: "Pipeline Bot" });
    // One card for a hand-off that also shares: it names the Bot the work is handed to.
    expect(
      approvalWords({
        toolRef: "openbot/share_private_information",
        scope: "handoff:usr_dana",
        args: { audience: "Pipeline Bot", handOff: "Pipeline Bot" },
      }),
    ).toEqual({ action: "hand this to", place: "Pipeline Bot" });
  });
});
