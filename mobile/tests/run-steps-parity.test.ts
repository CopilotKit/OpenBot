/**
 * What a Bot's steps say on the phone, held to the web app's transcript (app/src/components/channels/tool-activity.tsx):
 * each call sorted into the same kind of step, and a run of steps folded into the same one phrase ("Searched the web
 * and read 2 pages"). The same calls, with the same arguments and answers, are read both ways.
 *
 * Where the phone differs from the web app today, the case is `test.failing`: the web app is the reference, and the
 * difference is reported to be fixed on the phone.
 */
import { describe, expect, test } from "bun:test";
import {
  stepDetails,
  summarise as webSummarise,
} from "../../app/src/components/channels/tool-activity";
import { kindOf, stepLine, summarise } from "../src/run-steps";

type Call = { name: string; args: Record<string, unknown>; answer?: string };

const DONE = "Done.";

let made = 0;
function webSteps(calls: readonly Call[]) {
  return calls.map((call) => {
    made += 1;
    return stepDetails({
      kind: "tool",
      id: `step-${made}`,
      toolCall: {
        id: `call-${made}`,
        type: "function",
        function: { name: call.name, arguments: JSON.stringify(call.args) },
      },
      result: call.answer ?? DONE,
    });
  });
}
const phoneLines = (calls: readonly Call[]) =>
  calls.map((call) =>
    stepLine({
      name: call.name,
      args: JSON.stringify(call.args),
      answer: call.answer ?? DONE,
    }),
  );

const SEARCH: Call = {
  name: "mcp__exa__web_search_exa",
  args: { query: "cheap flights to Lisbon" },
};
const READ_TWO: Call = {
  name: "mcp__exa__web_fetch_exa",
  args: { urls: ["https://www.example.com/a", "https://example.com/b"] },
};
const READ_ONE: Call = {
  name: "mcp__firecrawl__firecrawl_scrape",
  args: { url: "https://news.example.org/story" },
};
const COMMAND: Call = {
  name: "computer_run_command",
  args: { command: "ls -la\n/tmp" },
};
const READ_FILE: Call = {
  name: "computer_read_file",
  args: { path: "/work/notes.md" },
};
const SAVE_FILE: Call = {
  name: "computer_write_file",
  args: { path: "/work/out.md", content: "hello" },
};
const LIST: Call = { name: "computer_list_files", args: { path: "/work" } };
const CLICK: Call = { name: "computer_click", args: { ref: "e12" } };
const GMAIL: Call = {
  name: "mcp__gmail__send_email",
  args: { to: "ada@example.com", subject: "Hi" },
};
const SLACK: Call = {
  name: "mcp__slack__post_message",
  args: { channel: "general", text: "Hi" },
};
const TOOL: Call = { name: "openbot_current_time", args: {} };

describe("a Bot's steps", () => {
  test("each call is sorted into the same kind of step", () => {
    for (const call of [
      SEARCH,
      READ_TWO,
      READ_ONE,
      COMMAND,
      READ_FILE,
      SAVE_FILE,
      LIST,
      CLICK,
      GMAIL,
      TOOL,
    ])
      expect({ name: call.name, kind: kindOf(call.name) }).toEqual({
        name: call.name,
        kind: webSteps([call])[0]?.kind as never,
      });
  });

  const SAME: Record<string, Call[]> = {
    "one search": [SEARCH],
    "a search and pages read": [SEARCH, READ_TWO, READ_ONE],
    "files read, a folder listed and a file saved": [
      READ_FILE,
      LIST,
      READ_FILE,
      SAVE_FILE,
    ],
    "commands run": [COMMAND, COMMAND, COMMAND],
    "one app": [GMAIL, GMAIL],
    "two apps": [GMAIL, SLACK],
    "the browser, with no page opened": [CLICK],
    "one tool": [TOOL],
    "a search and a command": [SEARCH, COMMAND],
  };
  for (const [name, calls] of Object.entries(SAME))
    test(`${name}: folded into the web app's phrase`, () => {
      expect(summarise(phoneLines(calls))).toBe(webSummarise(webSteps(calls)));
    });

  // Known difference: the web is the reference; see the phonecopies report
  test.failing('an app and a tool say "used" once, as the web app does', () => {
    const calls = [GMAIL, TOOL];
    expect(summarise(phoneLines(calls))).toBe(webSummarise(webSteps(calls)));
  });

  test("the browser sent to pages: folded into the web app's phrase", () => {
    const calls: Call[] = [
      { name: "computer_navigate", args: { url: "https://www.gov.uk/tax" } },
      { name: "computer_navigate", args: { url: "https://www.gov.uk/vat" } },
    ];
    expect(summarise(phoneLines(calls))).toBe(webSummarise(webSteps(calls)));
  });

  // Known difference: the web is the reference; see the phonecopies report
  test.failing('two apps and a tool say "used" once, as the web app does', () => {
    const calls = [GMAIL, SLACK, TOOL];
    expect(summarise(phoneLines(calls))).toBe(webSummarise(webSteps(calls)));
  });
});
