import { expect, test } from "bun:test";
import { approvalPhrase } from "../tool-name";

/**
 * A Bot's own pause is titled in the Bot's words wherever it is listed: its title, else what it
 * asked, else "<Bot> paused to ask you". Never its `interrupt/<reason>` or an id. The server titles
 * it by the same rule, so the card, Needs you and a notification all read the same.
 */

/** An approval as the server holds a Bot's pause: its action, and the pause itself. */
const pauseOf = (
  reason: string,
  interrupt: Record<string, unknown>,
  value?: unknown,
) => ({
  action: {
    toolRef: `interrupt/${reason}`,
    scope: "finance-agent",
    ...(value === undefined ? {} : { args: { value } }),
  },
  interrupt: { id: `int_${reason}`, reason, ...interrupt },
});

const title = (approval: ReturnType<typeof pauseOf>) =>
  approvalPhrase(approval.action, "Ledger", undefined, approval.interrupt);

test("a pause with a title is called by it", () => {
  expect(
    title(
      pauseOf("input_required", {
        title: "Which report?",
        message: "Which quarter should I report on?",
      }),
    ),
  ).toBe("Which report?");
});

test("a pause with only a message is called by what it asked", () => {
  expect(
    title(
      pauseOf("confirmation", { message: "Archive last quarter's drafts?" }),
    ),
  ).toBe("Archive last quarter's drafts?");
});

test("a pause of the Bot's own reason, with only a value, says the Bot paused to ask", () => {
  expect(
    title(
      pauseOf(
        "approve_plan",
        {},
        {
          steps: [{ description: "Pick a date", status: "enabled" }],
        },
      ),
    ),
  ).toBe("Ledger paused to ask you");
});

test("an older LangGraph pause, its value read from JSON, says the Bot paused to ask", () => {
  // A LangGraph `interrupt(value)` with no message: the server keeps the value, and the reason only.
  const legacy = pauseOf(
    "input_required",
    {},
    {
      steps: [
        { description: "Pick a date", status: "enabled" },
        { description: "Book the room", status: "disabled" },
      ],
    },
  );
  expect(title(legacy)).toBe("Ledger paused to ask you");
  // Titled without its pause (a caller that doesn't pass it), it still never reads as its toolRef.
  expect(approvalPhrase(legacy.action, "Ledger")).toBe(
    "Ledger paused to ask you",
  );
  expect(approvalPhrase(legacy.action)).toBe("The Bot paused to ask you");
});

test("a pause about a tool call with no title is called by its tool, as any approval is", () => {
  const action = {
    toolRef: "composio-gmail/GMAIL_SEND_EMAIL",
    scope: "composio-gmail",
  };
  const pause = {
    message: 'Approve "GMAIL_SEND_EMAIL"? Input: {"to":"board@example.com"}',
  };
  expect(approvalPhrase(action, "Ledger", undefined, pause)).toBe(
    approvalPhrase(action, "Ledger"),
  );
  expect(
    approvalPhrase(action, "Ledger", undefined, {
      ...pause,
      title: "Send the report?",
    }),
  ).toBe("Send the report?");
});
