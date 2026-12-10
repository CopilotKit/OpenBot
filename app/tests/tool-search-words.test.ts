import { describe, expect, test } from "bun:test";
import {
  byToolMatch,
  toolInWords,
  toolMatches,
} from "@/lib/plugins/tool-words";
import catalogues from "./fixtures/composio-action-names.json";

/**
 * The rule every list of an app's actions names and searches them by (`toolInWords`,
 * `toolMatches`), against Composio's own catalogues as recorded (fixtures/composio-action-names.json).
 *
 * FOUND IN DOGFOODING (9 Dec 2026): pickers listed hundreds of raw action names nobody could search.
 * readable-app-actions.test.tsx holds the screens to it.
 */

type Recorded = { slug: string; name: string };
const APPS = catalogues.apps as Record<string, Recorded[]>;

/** A stored name as an app lists it: `GMAIL_SEND_EMAIL`, `mcp__x__y`, `snake_case`. */
const STORED_NAME = /[A-Za-z\d]_[A-Za-z\d]|\b[A-Z]{2,}_/;

describe("an app's action in words, against Composio's own catalogues", () => {
  test("every action reads in words without its app's prefix, and is found by its words, its stored name, or that name in words", () => {
    let count = 0;
    for (const [app, actions] of Object.entries(APPS)) {
      const vendor = app.replace("composio-", "");
      for (const action of actions) {
        const tool = { name: action.slug, description: "" };
        const { label } = toolInWords(app, tool);
        expect({ slug: action.slug, label }).not.toEqual({
          slug: action.slug,
          label: expect.stringMatching(STORED_NAME),
        });
        expect(label.toLowerCase().startsWith(`${vendor} `)).toBe(false);
        // What it reads as, its stored name, and that name as words, in any order, all find it.
        expect(toolMatches(app, tool, label)).toBe(true);
        expect(toolMatches(app, tool, action.slug)).toBe(true);
        const words = action.slug.toLowerCase().split("_").slice(1).reverse();
        expect(toolMatches(app, tool, words.join(" "))).toBe(true);
        count++;
      }
    }
    expect(count).toBeGreaterThan(350);
  });

  test("a search is word by word in any order, and finds a whole phrase in what the vendor wrote", () => {
    const imap = { name: "GMAIL_SETTINGS_GET_IMAP", description: "" };
    expect(toolInWords("composio-gmail", imap).label).toBe("Get IMAP settings");
    expect(toolMatches("composio-gmail", imap, "imap settings")).toBe(true);
    expect(toolMatches("composio-gmail", imap, "settings get imap")).toBe(true);
    expect(toolMatches("composio-gmail", imap, "pop settings")).toBe(false);
    // Past the sentence a row shows, the vendor's text is searched only for the phrase as typed.
    const digest = {
      name: "crm_action_077",
      description: "Sends a digest. Covers the weekly pipeline for each owner.",
    };
    expect(toolMatches("acme-crm", digest, "weekly pipeline")).toBe(true);
    expect(toolMatches("acme-crm", digest, "pipeline weekly")).toBe(false);
    expect(toolMatches("acme-crm", digest, "digest")).toBe(true);
  });

  /*
   * FOUND IN THE END-TO-END TEST: "issues" over GitHub's tools put "Check if user can be assigned"
   * and "List assignees" first, by the alphabet, and the issues lists seventh.
   */
  test("what a search finds by a tool's name comes before what it finds anywhere else", () => {
    // GitHub's own actions and the first words of their own descriptions, as Composio lists them.
    const tools = [
      {
        name: "GITHUB_CHECK_IF_A_USER_CAN_BE_ASSIGNED",
        description: "Checks if a user can be assigned issues in a repository.",
      },
      {
        name: "GITHUB_LIST_ASSIGNEES",
        description:
          "Lists users who can be assigned to issues in a repository.",
      },
      {
        name: "GITHUB_LIST_ISSUES_ASSIGNED_TO_THE_AUTHENTICATED_USER",
        description: "Lists GitHub issues for the authenticated user.",
      },
      {
        name: "GITHUB_LIST_REPOSITORY_ISSUES",
        description: "Lists issues from a GitHub repository.",
      },
    ];
    const found = byToolMatch(
      "composio-github",
      tools
        .filter((tool) => toolMatches("composio-github", tool, "issues"))
        .sort((a, b) =>
          toolInWords("composio-github", a).label.localeCompare(
            toolInWords("composio-github", b).label,
          ),
        ),
      "issues",
    );
    const labels = found.map(
      (tool) => toolInWords("composio-github", tool).label,
    );
    const firstElsewhere = labels.findIndex(
      (label) => !label.toLowerCase().includes("issues"),
    );
    expect(firstElsewhere).toBeGreaterThan(0);
    expect(
      labels
        .slice(firstElsewhere)
        .some((label) => label.toLowerCase().includes("issues")),
    ).toBe(false);
  });
});
