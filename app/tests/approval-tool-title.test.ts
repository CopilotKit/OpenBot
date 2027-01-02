/**
 * One name for an app's action everywhere: the conversation's step line (`readToolName`), and the
 * approval's card, the decision dock and the Inbox (`approvalTitle`, which the server heads the dock's
 * request and the Inbox row with), all from the one source, `appToolName`. It takes the tool's own
 * title where its app listed one (`toolTitleOf`), and says the tool's name in words where it gave none.
 *
 * FOUND IN THE END-TO-END RUN (1 Jan 2027): the card and the dock read "post message on e2e chat", the
 * raw tool name and the app's key, under a step line that read "Post message on E2E Chat".
 *
 * Tool definitions are as their servers publish them: the MCP specification's own example, GitHub's
 * MCP server (titles in `annotations`), an MCP server with no titles, and Composio's listing (a slug
 * and a display name).
 */
import { describe, expect, test } from "bun:test";
import {
  approvalPhrase,
  approvalTitle,
  appToolName,
  connectorName,
  knowToolTitles,
  readToolName,
  toolTitleOf,
} from "@openbot/shared/tool-name";

/** The specification's Tool example (modelcontextprotocol.io, 2025-11-25, Server > Tools). */
const SPEC_WEATHER = {
  name: "get_weather",
  title: "Weather Information Provider",
  description: "Get current weather information for a location",
  inputSchema: { type: "object", properties: { location: { type: "string" } } },
};

/** GitHub's MCP server names its tools for people in `annotations.title`. */
const GITHUB_CREATE_ISSUE = {
  name: "create_issue",
  description: "Create a new issue in a GitHub repository.",
  annotations: { title: "Open new issue", readOnlyHint: false },
};

/** A server that gives no title, as the stand-in chat server the end-to-end run connects. */
const UNTITLED_POST = {
  name: "post_message",
  description: "Post a message to a channel.",
  inputSchema: { type: "object" },
};

describe("a tool's own name for people", () => {
  test("is its title, then its annotations' title, as MCP's own clients read them", () => {
    expect(toolTitleOf(SPEC_WEATHER)).toBe("Weather Information Provider");
    expect(toolTitleOf(GITHUB_CREATE_ISSUE)).toBe("Open new issue");
    // Both given: the top-level title wins (the SDKs' getDisplayName).
    expect(
      toolTitleOf({
        ...GITHUB_CREATE_ISSUE,
        title: "Create an issue",
      }),
    ).toBe("Create an issue");
  });

  test("is nothing where the app gave none, or gave only its name again", () => {
    expect(toolTitleOf(UNTITLED_POST)).toBeUndefined();
    expect(
      toolTitleOf({ name: "post_message", title: "post_message" }),
    ).toBeUndefined();
    expect(
      toolTitleOf({ name: "GMAIL_SEND_EMAIL", title: "GMAIL_SEND_EMAIL" }),
    ).toBeUndefined();
    // A name's spelling is not a name for people.
    expect(
      toolTitleOf({ name: "send", title: "slack.post_message" }),
    ).toBeUndefined();
    expect(toolTitleOf({ name: "send", title: "   " })).toBeUndefined();
    expect(toolTitleOf({ name: "send", title: 42 })).toBeUndefined();
  });

  test("is one line, cut at a word when it runs long", () => {
    expect(toolTitleOf({ name: "x", title: "Post\n  a   message" })).toBe(
      "Post a message",
    );
    const long = toolTitleOf({
      name: "x",
      title:
        "Post a message to a channel, a thread or a person, with blocks, files and a schedule for later",
    });
    expect(long?.endsWith("…")).toBe(true);
    expect(long?.length).toBeLessThanOrEqual(81);
    expect(long).toStartWith(
      "Post a message to a channel, a thread or a person",
    );
  });
});

/** The conversation's step line for an app's tool, as tool-activity.tsx draws it: the action, on the app by its added name. */
function stepLine(name: string, appId: string, appTitle: string): string {
  const { label, detail } = readToolName(name);
  const app =
    detail === appId || detail === connectorName(appId) ? appTitle : detail;
  return app ? `${label} on ${app}` : label;
}

describe("what an approval is headed by", () => {
  test("one name everywhere: the step line, the card, the dock and the Inbox say the same", () => {
    const action = {
      toolRef: "e2e-chat/post_message",
      scope: "e2e-chat",
      appTitle: "E2E Chat",
    };
    const line = stepLine(
      "mcp__e2e-chat__post_message",
      "e2e-chat",
      "E2E Chat",
    );
    expect(line).toBe("Post message on E2E Chat");
    // The card's heading, and the server's dock subject and Inbox title, are the same words.
    expect(approvalTitle(action)).toBe(line);
    // The app by the name it was added under, from the screen's own lookup too.
    expect(
      approvalTitle(
        { toolRef: "e2e-chat/post_message", scope: "e2e-chat" },
        undefined,
        (app) => (app === "e2e-chat" ? "E2E Chat" : undefined),
      ),
    ).toBe(line);
    // Never the app's key, in a sentence either.
    expect(approvalPhrase(action)).toBe("post message on E2E Chat");
  });

  test("the tool's own title where its app gave one, from the step line's own source", () => {
    expect(
      appToolName("github", "create_issue", toolTitleOf(GITHUB_CREATE_ISSUE)),
    ).toEqual({ label: "Open new issue", detail: "GitHub" });
    expect(
      approvalTitle({
        toolRef: "github/create_issue",
        scope: "github",
        appTitle: "GitHub",
        toolTitle: toolTitleOf(GITHUB_CREATE_ISSUE),
      }),
    ).toBe("Open new issue on GitHub");
    // A title that names its app says it once.
    expect(
      approvalTitle({
        toolRef: "weather/get_weather",
        scope: "weather",
        appTitle: "Weather",
        toolTitle: toolTitleOf(SPEC_WEATHER),
      }),
    ).toBe("Weather Information Provider");
  });

  test("a titled action's step line says its title, as its card does", () => {
    /*
     * FOUND AFTER THE FIRST FIX (1 Jan 2027): a step carries only the tool's name, so a titled tool read
     * "Create issue" on its step and "Open new issue" on its card. The server says the titles with the
     * shortened names (`getShortenedToolNames`), and the step reads them, for any Bot's call.
     */
    knowToolTitles({ "mcp__acme-tracker__create_issue": "Open new issue" });
    const line = stepLine(
      "mcp__acme-tracker__create_issue",
      "acme-tracker",
      "Acme Tracker",
    );
    expect(line).toBe("Open new issue on Acme Tracker");
    expect(
      approvalTitle({
        toolRef: "acme-tracker/create_issue",
        scope: "acme-tracker",
        appTitle: "Acme Tracker",
        toolTitle: "Open new issue",
      }),
    ).toBe(line);
    // Its untitled neighbour still reads its name in words.
    expect(readToolName("mcp__acme-tracker__close_issue").label).toBe(
      "Close issue",
    );
  });

  test("a Composio action by its display name, or by its slug in words without one", () => {
    const send = {
      toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
      scope: "composio-gmail",
      appTitle: "Gmail",
    };
    expect(approvalTitle({ ...send, toolTitle: "Send Email" })).toBe(
      "Send Email on Gmail",
    );
    expect(approvalTitle(send)).toBe("Send email on Gmail");
    // The step line reads the slug the same way.
    expect(
      stepLine(
        "mcp__composio-gmail__GMAIL_SEND_EMAIL",
        "composio-gmail",
        "Gmail",
      ),
    ).toBe("Send email on Gmail");
    // A display name that names the app already says it once.
    expect(
      approvalTitle({
        toolRef: "composio-linear/LINEAR_CREATE_LINEAR_ISSUE",
        scope: "composio-linear",
        appTitle: "Linear",
        toolTitle: "Create Linear issue",
      }),
    ).toBe("Create Linear issue");
  });

  test("which account, where the person holds several", () => {
    expect(
      approvalTitle({
        toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
        scope: "composio-gmail",
        appTitle: "Gmail",
        toolTitle: "Send Email",
        account: "dana@work.example",
      }),
    ).toBe("Send Email from dana@work.example on Gmail");
  });

  test("an action of OpenBot's own, or off any app, as its phrase says it", () => {
    const shell = { toolRef: "computer_shell", scope: "workspace" };
    expect(approvalTitle(shell, "Scout")).toBe(
      upper(approvalPhrase(shell, "Scout")),
    );
  });
});

function upper(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
