/**
 * Two turns of staging parity runs (2026-12-05) in which a step didn't work and the Bot got past it,
 * in the history store's own dialect, with the tools and answers they stored. Shared by
 * recovered-step-issues.test.tsx and recovered-step-issues-browser.fixture.tsx.
 *
 * The follow-up email: the Bot looked a Gmail draft up by an id Gmail no longer knew, listed the
 * drafts as the error told it to, and wrote the email. The outreach drafts: the Bot wrote its drafts
 * to /tmp, asked to read them back from there and was told to use a path in its workspace, and put
 * them straight into the Google Doc it then made. Both ended under a line that said "1 issue".
 */

// Each turn's ids start with its message's, so two turns in one conversation never share one.
let turn = "u1";
let made = 0;
function startTurn(id: string) {
  turn = id;
  made = 0;
}
function step(name: string, args: unknown, answer?: unknown): unknown[] {
  made += 1;
  const id = `${turn}_call_${made}`;
  return [
    {
      id: `${turn}_a_${made}`,
      role: "assistant",
      content: null,
      toolCalls: [{ id, name, args: JSON.stringify(args) }],
    },
    ...(answer === undefined
      ? []
      : [
          {
            id: `${turn}_r_${made}`,
            role: "tool",
            toolCallId: id,
            content:
              typeof answer === "string" ? answer : JSON.stringify(answer),
          },
        ]),
  ];
}

const READ_ONLY = (count: number) =>
  `Ran: read only, nothing was changed. ${count} ${count === 1 ? "item" : "items"} came back.`;

export const DRAFT_NOT_FOUND =
  "The vendor reported an error: Gmail could not find what this call named, or this account cannot see it, so nothing was done. Trying the same call again will not help. Look the id up again with a search or list action and call with the id that returns.";

export const EMAIL_DONE =
  "Your Friday morning Deutsche Telekom follow-up is written below.";
export const EMAIL_GAVE_UP = "I couldn't find that draft in Gmail.";

/**
 * The follow-up email. `gotPast: false` is the same turn with the Bot stopping at the miss: the
 * draft it looked for was the last thing it tried.
 */
export function followUpTurn({
  gotPast = true,
  id = "u1",
}: {
  gotPast?: boolean;
  id?: string;
} = {}): unknown[] {
  startTurn(id);
  return [
    {
      id,
      role: "user",
      content:
        "Write the follow-up email for my most recent customer call. Use the call transcript in Fireflies.",
    },
    ...step(
      "mcp__fireflies-mcp__fireflies_get_transcripts",
      { limit: 5 },
      READ_ONLY(3),
    ),
    ...step(
      "mcp__composio-gmail__GMAIL_FETCH_EMAILS",
      { query: "telekom newer_than:30d", max_results: 10 },
      READ_ONLY(7),
    ),
    ...step(
      "mcp__composio-gmail__GMAIL_GET_DRAFT",
      { draft_id: "1a2483e4c64d7b70" },
      DRAFT_NOT_FOUND,
    ),
    ...(gotPast
      ? step(
          "mcp__composio-gmail__GMAIL_LIST_DRAFTS",
          { max_results: 20, verbose: true },
          READ_ONLY(1),
        )
      : []),
    {
      id: `${id}-done`,
      role: "assistant",
      content: gotPast ? EMAIL_DONE : EMAIL_GAVE_UP,
    },
  ];
}

export const ABSOLUTE_PATH =
  "Use a path relative to your workspace, not an absolute one.";
export const DRAFTS_DONE = "I've built both files, and nothing was sent.";

/** The outreach drafts: the miss is the last step of its line, made good by the doc after the Bot's words. */
export function outreachTurn(): unknown[] {
  startTurn("u1");
  return [
    {
      id: "u1",
      role: "user",
      content:
        "Score the attached lead list against our fit rules. Put the ranked result in a Google Sheet called 'Prospects V30b' and write the outreach drafts in a Google Doc called 'Outreach drafts V30b'. Don't send anything.",
    },
    ...step(
      "mcp__composio-googlesheets__GOOGLESHEETS_VALUES_UPDATE",
      { range: "Ranked!A1", values: [["Rank", "Company", "Tier", "Reason"]] },
      "Ran: the app made this change. It answered: updatedRange Ranked!A1:D11.",
    ),
    ...step(
      "computer_run_command",
      { command: "cat > /tmp/d.md <<'EOF'\n# Outreach drafts V30b\nEOF" },
      { ok: true, exitCode: 0, stdout: "", stderr: "" },
    ),
    ...step(
      "computer_read_file",
      { path: "/tmp/d.md" },
      { ok: false, error: ABSOLUTE_PATH },
    ),
    {
      id: "said",
      role: "assistant",
      content:
        "The sheet is filled in. Now I'm creating the outreach drafts doc.",
    },
    ...step(
      "mcp__composio-googledocs__GOOGLEDOCS_CREATE_DOCUMENT_MARKDOWN",
      {
        title: "Outreach drafts V30b",
        markdown_text: "# Outreach drafts V30b\n\nDrafts only, not sent.",
      },
      'Ran: the app made this change. It answered: documentId 1doc, title "Outreach drafts V30b".',
    ),
    { id: "done", role: "assistant", content: DRAFTS_DONE },
  ];
}

export const MISSING_FILE_DONE =
  "The file didn't exist yet, so I created notes/e2e-missing-file.txt and read it back. It holds one line: hello from e2e";

/**
 * Staging, 16 Dec: the Bot read a file that wasn't there, saved it and read it back. Its line said
 * "Read 2 files and saved a file", though only one read worked.
 */
export function missingFileTurn(): unknown[] {
  startTurn("u1");
  const path = "notes/e2e-missing-file.txt";
  return [
    {
      id: "u1",
      role: "user",
      content: `On your computer, read the file ${path}. It probably doesn't exist yet: if it doesn't, create it with the single line 'hello from e2e', then read it and tell me what it says.`,
    },
    ...step(
      "computer_read_file",
      { path },
      { ok: false, error: `There's no file at ${path}.` },
    ),
    ...step(
      "computer_write_file",
      { path, content: "hello from e2e" },
      { ok: true, path },
    ),
    ...step(
      "computer_read_file",
      { path },
      { ok: true, content: "hello from e2e" },
    ),
    { id: "done", role: "assistant", content: MISSING_FILE_DONE },
  ];
}
