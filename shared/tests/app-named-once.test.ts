import { expect, test } from "bun:test";
import { approvalPhrase, appToolName, readToolName } from "../tool-name";

/**
 * AN ACTION THAT NAMES ITS APP NAMES IT ONCE, AS THE APP WRITES IT. An approval card read "Upload or
 * create a file in slack on Slack" (31 Dec 2026), and so did its step and its row in the sidebar.
 *
 * The names are real: every action of Outlook, Google Drive, HubSpot, Shopify, Microsoft 365, Linear,
 * Notion and Slack that names its own app again, and GitHub's different kinds, from their connectors'
 * definitions as recorded (5,150 actions of 15 apps).
 */
const SAID: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "composio-slack": {
    SLACK_UPLOAD_OR_CREATE_A_FILE_IN_SLACK: "upload or create a file in Slack",
    SLACK_LIST_FILES_WITH_FILTERS_IN_SLACK: "list files with filters in Slack",
    SLACK_INVITE_USERS_TO_A_SLACK_CHANNEL: "invite users to a Slack channel",
    SLACK_UPDATES_A_SLACK_MESSAGE: "updates a Slack message",
    SLACK_DOWNLOAD_SLACK_FILE: "download Slack file",
    SLACK_CREATE_SLACK_LIST: "create Slack list",
    SLACK_CREATE_SLACK_LIST_ITEM: "create Slack list item",
    SLACK_DELETE_MULTIPLE_SLACK_LIST_ITEMS: "delete multiple Slack list items",
    SLACK_DELETE_SLACK_LIST_ACCESS: "delete Slack list access",
    SLACK_DELETE_SLACK_LIST_ITEM: "delete Slack list item",
    SLACK_GET_SLACK_LIST_ITEM: "get Slack list item",
    SLACK_LIST_SLACK_LIST_ITEMS: "list Slack list items",
    SLACK_SET_SLACK_LIST_ACCESS: "set Slack list access",
    SLACK_UPDATE_SLACK_LIST: "update Slack list",
    SLACK_UPDATE_SLACK_LIST_ITEM: "update Slack list item",
  },
  "composio-linear": {
    LINEAR_CREATE_LINEAR_COMMENT: "create Linear comment",
    LINEAR_CREATE_LINEAR_ISSUE: "create Linear issue",
    LINEAR_CREATE_LINEAR_ISSUE_RELATION: "create Linear issue relation",
    LINEAR_CREATE_LINEAR_LABEL: "create Linear label",
    LINEAR_CREATE_LINEAR_PROJECT: "create Linear project",
    LINEAR_DELETE_LINEAR_ISSUE: "delete Linear issue",
    LINEAR_GET_ALL_LINEAR_TEAMS: "get all Linear teams",
    LINEAR_GET_LINEAR_ISSUE: "get Linear issue",
    LINEAR_GET_LINEAR_PROJECT: "get Linear project",
    LINEAR_LIST_LINEAR_CYCLES: "list Linear cycles",
    LINEAR_LIST_LINEAR_ISSUES: "list Linear issues",
    LINEAR_LIST_LINEAR_LABELS: "list Linear labels",
    LINEAR_LIST_LINEAR_PROJECTS: "list Linear projects",
    LINEAR_LIST_LINEAR_STATES: "list Linear states",
    LINEAR_LIST_LINEAR_TEAMS: "list Linear teams",
    LINEAR_LIST_LINEAR_USERS: "list Linear users",
    LINEAR_UPDATE_LINEAR_COMMENT: "update Linear comment",
    LINEAR_UPDATE_LINEAR_PROJECT: "update Linear project",
  },
  "composio-notion": {
    NOTION_ARCHIVE_NOTION_PAGE: "archive Notion page",
    NOTION_CREATE_NOTION_PAGE: "create Notion page",
    NOTION_SEARCH_NOTION_PAGE: "search Notion page",
  },
  "composio-outlook": {
    OUTLOOK_DOWNLOAD_OUTLOOK_ATTACHMENT: "download Outlook attachment",
    OUTLOOK_GET_ME_OUTLOOK: "get me Outlook",
    OUTLOOK_LIST_OUTLOOK_ATTACHMENTS: "list Outlook attachments",
  },
  "composio-shopify": {
    SHOPIFY_QUERY_SHOPIFY_FUNCTIONS: "query Shopify functions",
    SHOPIFY_TRIGGER_SHOPIFY_FLOW: "trigger Shopify flow",
  },
  "composio-hubspot": {
    HUBSPOT_GET_ALL_MARKETING_EMAILS_FOR_A_HUBSPOT_ACCOUNT:
      "get all marketing emails for a HubSpot account",
  },
  "composio-microsoft_365": {
    MICROSOFT_365_SEARCH_MICROSOFT_365_CONTENT: "search Microsoft 365 content",
  },
  // Its name twice at the front: the action starts at the verb, and the app is beside it.
  "composio-googledrive": {
    GOOGLEDRIVE_GOOGLE_DRIVE_DELETE_FOLDER_OR_FILE_ACTION:
      "delete folder or file action on Google Drive",
  },
  // Kept, never cut out: Pages and Actions are products of GitHub's.
  "composio-github": {
    GITHUB_CANCEL_GITHUB_PAGES_DEPLOYMENT: "cancel GitHub pages deployment",
    GITHUB_ENABLE_REPO_FOR_GITHUB_ACTIONS: "enable repo for GitHub actions",
    GITHUB_GET_THE_ZEN_OF_GITHUB: "get the zen of GitHub",
  },
};

/** Actions that don't name their app: it is said beside them, as before. */
const BESIDE: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "composio-slack": { SLACK_SEND_MESSAGE: "send message on Slack" },
  "composio-gmail": { GMAIL_SEND_EMAIL: "send email on Gmail" },
  "composio-github": { GITHUB_CREATE_AN_ISSUE: "create an issue on GitHub" },
};

test("an approval's title names the app once, as the app writes it", () => {
  for (const [app, tools] of [
    ...Object.entries(SAID),
    ...Object.entries(BESIDE),
  ])
    for (const [tool, said] of Object.entries(tools))
      expect(approvalPhrase({ toolRef: `${app}/${tool}`, scope: app })).toBe(
        said,
      );
});

test("a step, its list and a search for tools join the same words", () => {
  for (const [app, tools] of [
    ...Object.entries(SAID),
    ...Object.entries(BESIDE),
  ])
    for (const [tool, said] of Object.entries(tools)) {
      const { label, detail } = readToolName(`mcp__${app}__${tool}`);
      const line = detail ? `${label} on ${detail}` : label;
      expect(line.charAt(0).toLowerCase() + line.slice(1)).toBe(said);
    }
});

test("an app with a name of its own, or an account, still says which", () => {
  const action = {
    toolRef: "composio-slack/SLACK_UPLOAD_OR_CREATE_A_FILE_IN_SLACK",
    scope: "composio-slack",
  };
  expect(approvalPhrase(action, undefined, () => "Acme Slack")).toBe(
    "upload or create a file in Slack on Acme Slack",
  );
  expect(approvalPhrase({ ...action, account: "dana@work.example" })).toBe(
    "upload or create a file in Slack from dana@work.example",
  );
});

test("an app somebody named with a plain word is always named on a card", () => {
  for (const [app, tool, said] of [
    ["requests", "get_request", "get request on requests"],
    ["notes", "search_notes", "search notes on notes"],
  ] as const)
    expect(approvalPhrase({ toolRef: `${app}/${tool}`, scope: app })).toBe(
      said,
    );
});

test("a vendor's own server reads the same, and a word that only looks like the app is left alone", () => {
  expect(appToolName("linear", "create_linear_issue")).toEqual({
    label: "Create Linear issue",
  });
  expect(appToolName("notes", "search_notes")).toEqual({
    label: "Search notes",
  });
  expect(appToolName("routines", "list_routines")).toEqual({
    label: "List routines",
  });
  // Part of a longer word is not the app's name.
  expect(appToolName("composio-linear", "LINEAR_FIT_LINEARITY")).toEqual({
    label: "Fit linearity",
    detail: "Linear",
  });
});
