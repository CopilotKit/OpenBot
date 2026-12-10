import { describe, expect, test } from "bun:test";
import { eventName, eventWords, whenEvent } from "./event-name";

/*
 * Every event a person sees reads in plain words (`event-name.ts`). The end-to-end test of
 * Proactivity 2 found Add event saying Composio's own name for an event ("New Gmail Message
 * Received Trigger") and Recent looks saying "github: issue_comment.created". The backend walks
 * every trigger Composio offers through the same rule; these pin the cases a person meets first.
 */

/** What an event must never read as: an identifier, the broker's name or its wording. */
function wrong(words: string): string[] {
  return [
    /composio/i.test(words) && "names the broker",
    /\btrigger\b/i.test(words) && "says Trigger",
    /[A-Z0-9]+_[A-Z0-9_]+/.test(words) && "shows a slug",
    /\b[a-z]+_[a-z_]+(\.[a-z_]+)?\b/.test(words) && "shows an identifier",
    /\b[A-Za-z]+\.[a-z_]+\b/.test(words) && "shows an identifier",
  ].filter((said): said is string => Boolean(said));
}

describe("an event, in plain words", () => {
  test.each([
    // A connected app's events, as Composio names them.
    [
      "gmail",
      "GMAIL_NEW_GMAIL_MESSAGE",
      "New Gmail Message Received Trigger",
      "A new email arrives in Gmail",
    ],
    [
      "Gmail",
      "GMAIL_NEW_GMAIL_MESSAGE",
      undefined,
      "A new email arrives in Gmail",
    ],
    [
      "googlecalendar",
      "GOOGLECALENDAR_GOOGLE_CALENDAR_EVENT_CREATED_TRIGGER",
      "Event Created",
      "An event is added to Google Calendar",
    ],
    [
      "hubspot",
      "HUBSPOT_DEAL_STAGE_UPDATED_TRIGGER",
      "Deal Stage UpdatedTrigger",
      "A deal moves stage in HubSpot",
    ],
    [
      "slack",
      "SLACK_CHANNEL_CREATED",
      "New Channel Created Trigger",
      "New channel created in Slack",
    ],
    [
      "coda",
      "CODA_NEW_DOC_TRIGGER",
      "New Coda Document Trigger",
      "New document in Coda",
    ],
    [
      "googledocs",
      "GOOGLEDOCS_DOCUMENT_UPDATED_TRIGGER",
      "Document Updated",
      "Document updated in Google Docs",
    ],
    [
      "github",
      "GITHUB_README_CHANGED_TRIGGER",
      "GitHub Repository README Changed",
      "Repository README changed in GitHub",
    ],
    // Without Composio's name (a stored look holds only the slug), its slug in words.
    [
      "Google Drive",
      "GOOGLEDRIVE_FILE_DELETED_OR_TRASHED_TRIGGER",
      undefined,
      "File deleted or trashed in Google Drive",
    ],
    [
      "microsoft_teams",
      "MICROSOFT_TEAMS_CHAT_MESSAGE_TRIGGER",
      undefined,
      "Chat message in Microsoft Teams",
    ],
    // OpenBot's own senders.
    [
      "github",
      "issue_comment.created",
      undefined,
      "Someone comments on GitHub",
    ],
    ["GitHub", "issues.opened", undefined, "A GitHub issue opens"],
    ["github", "deployment_status", undefined, "A GitHub event arrives"],
    ["github", "*", undefined, "Any GitHub event arrives"],
    ["linear", "Issue.create", undefined, "A Linear issue is created"],
    ["email", "received", undefined, "An email arrives"],
    ["webhook", "build.finished", undefined, "A Webhook event arrives"],
  ] as const)("%s %s reads “%s”", (from, eventType, published, words) => {
    const said = eventName(from, eventType, published);
    expect(said).toBe(words);
    expect(wrong(said)).toEqual([]);
  });

  test("a stored row's identifier is put in words; words it already holds stay", () => {
    expect(eventWords("github", "issue_comment.created")).toBe(
      "Someone comments on GitHub",
    );
    expect(eventWords("Gmail", "GMAIL_NEW_GMAIL_MESSAGE")).toBe(
      "A new email arrives in Gmail",
    );
    expect(eventWords("Gmail", "A new email arrives in Gmail")).toBe(
      "A new email arrives in Gmail",
    );
  });

  test("after “when”, a brand keeps its capital and anything else doesn't", () => {
    expect(whenEvent("A new email arrives in Gmail")).toBe(
      "When a new email arrives in Gmail",
    );
    expect(whenEvent("Sentry finds a new issue")).toBe(
      "When Sentry finds a new issue",
    );
    expect(whenEvent("GitHub checks finish")).toBe("When GitHub checks finish");
    expect(whenEvent("Someone comments on GitHub")).toBe(
      "When someone comments on GitHub",
    );
  });
});
