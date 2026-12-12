import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { OWN_TOOL_NAMES } from "@openbot/shared/tool-name";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import { ServerToolLine } from "@/components/channels/chat-transcript";
import { stepDetails } from "@/components/channels/tool-activity";
import { settleReactWork } from "./settle-react-work";

/**
 * NO OPENBOT TOOL EVER READS AS RAW JSON.
 *
 * Found in dogfooding (11 Dec 2026): the Chief of Staff's morning brief, said by OpenBot as a call in
 * its conversation, reached a window with no card for it and was drawn as a step, "Openbot morning
 * brief", that opened to a JSON block of the brief's id, summary and counts. A step with no card of
 * its own is drawn as its line, alone (`ServerToolLine`) or in a folded run (`stepDetails`), and that
 * line opened to whatever the tool answered, JSON included.
 *
 * Every tool OpenBot can put in a conversation is held here, from the shared declaration
 * (`OWN_TOOL_NAMES`, the table every surface names a step from), plus a tool in OpenBot's namespace
 * that this app has never heard of (what a newer OpenBot says to an older window) and a tool of each
 * app OpenBot runs itself. Each, answering with JSON the way OpenBot's tools answer, is a named line
 * whose answer opens in words or not at all: never a code block, never the answer's keys in quotes,
 * never an id, never "Openbot" in its name. A tool with a card of its own draws the card first
 * (`drawn-cards.test.ts` holds those to the renderers the app registers); this is what any of them
 * falls back to.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const ID = "fc4432df-64b9-4a66-a2fa-d8506f1b71f6";
const SUMMARY = "Nothing new needs you this morning.";

/** An answer shaped as OpenBot's own tools answer: an id, some words and some counts. */
const ANSWER = JSON.stringify({
  brief: ID,
  summary: SUMMARY,
  counts: { needsYou: 0, beingHandled: 0, done: 0, now: 0 },
});

const STEPS = [
  ...OWN_TOOL_NAMES,
  // A tool in OpenBot's namespace that a newer OpenBot says to a window built before it.
  "openbot_weekly_review",
  // The apps OpenBot runs itself.
  "mcp__routines__run_routine",
  "mcp__openbot-settings__list_bots",
];

/** Whatever a person can read of a drawn line, open or closed. */
function readJson(text: string, html: HTMLElement): string[] {
  const found: string[] = [];
  if (text.includes('"summary"') || text.includes('"counts"'))
    found.push("the answer's keys in quotes");
  if (text.includes(ID)) found.push("the answer's id");
  for (const block of html.querySelectorAll("pre, code"))
    if ((block.textContent ?? "").includes("{")) found.push("a code block");
  return found;
}

test.each(STEPS)("%s draws as a named step, never as JSON", (name) => {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ServerToolLine args="{}" name={name} result={ANSWER} />
    </QueryClientProvider>,
  );
  // Opened, as a person opens it to see what it did.
  for (const line of view.container.querySelectorAll("details"))
    line.open = true;
  const text = view.container.textContent ?? "";
  expect(readJson(text, view.container)).toEqual([]);
  expect(text).not.toMatch(/Openbot/);
  expect(text.trim().length).toBeGreaterThan(0);
  view.unmount();

  // And in a folded run of steps, opened to what it answered.
  const details = stepDetails({
    kind: "tool",
    id: "call-1",
    toolCall: {
      id: "call-1",
      type: "function",
      function: { name, arguments: "{}" },
    },
    result: ANSWER,
  });
  expect(details.label).not.toMatch(/Openbot/);
  const output = details.output ?? "";
  expect(output.trim().startsWith("{")).toBe(false);
  expect(output).not.toContain('"summary"');
  expect(output).not.toContain(ID);
});

test("an OpenBot step's answer opens in words: its summary and counts, its id left out", () => {
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ServerToolLine args="{}" name="openbot_weekly_review" result={ANSWER} />
    </QueryClientProvider>,
  );
  for (const line of view.container.querySelectorAll("details"))
    line.open = true;
  const text = view.container.textContent ?? "";
  expect(text).toContain("Weekly review");
  expect(text).toContain(`Summary: ${SUMMARY}`);
  expect(text).not.toContain(ID);
});

test("an app's own answer is still shown as the app gave it", () => {
  // Not OpenBot's: a Gmail search's answer is the person's mail, and stays as it came.
  const details = stepDetails({
    kind: "tool",
    id: "call-2",
    toolCall: {
      id: "call-2",
      type: "function",
      function: {
        name: "mcp__composio-gmail__GMAIL_FETCH_EMAILS",
        arguments: "{}",
      },
    },
    result: JSON.stringify({ messages: [{ subject: "Lunch on Friday?" }] }),
  });
  expect(details.output).toContain("Lunch on Friday?");
});
