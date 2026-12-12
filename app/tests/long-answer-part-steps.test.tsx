import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { toVisibleChatItems } from "../src/components/channels/chat-messages";
import {
  groupToolSteps,
  ToolActivity,
  type ToolGroup,
} from "../src/components/channels/tool-activity";
import { forgetOpenedLines } from "../src/components/channels/tool-line";

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  // A line a test opened is remembered for the page: the next test's starts folded.
  forgetOpenedLines();
});
afterAll(() => GlobalRegistrator.unregister());

/*
 * FOUND ON OPENBOT CLOUD'S FIREFLIES TASK, RUN END TO END. An app's long answer comes to a Bot a part
 * at a time, each part followed by OpenBot's note to the Bot saying how to read the next. The note
 * is stored with the part, so opening the step in the conversation showed the person the note, with
 * the tool's name and the next call in JSON, and the step that read the next part listed its raw
 * arguments. These are the messages that turn left, with the notes exactly as the server wrote them.
 */

const nothingDrawn = () => false;
const MEETING = "01KBM5H3W2ZE8QJ6B9X4RS7NUK";

function assistantCall(id: string, name: string, args: object): Message {
  return {
    id: `assistant-${id}`,
    role: "assistant",
    toolCalls: [
      {
        id,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
      },
    ],
  };
}

function toolResult(id: string, content: string): Message {
  return {
    id: `result-${id}`,
    role: "tool",
    toolCallId: id,
    content: JSON.stringify(content),
  };
}

/** The note after a part, as `partNote` in the backend writes it, for a Bot offered `tool`. */
function noteAfter(part: number, tool: string): string {
  const ranges = ["1 to 17,998", "17,999 to 35,896", "35,897 to 48,310"];
  if (part === 3)
    return `[OpenBot: this answer is 48,310 characters long, in 3 parts. This is part 3 of 3: characters ${ranges[2]}. It is the last part: there is no more.]`;
  return `[OpenBot: this answer is 48,310 characters long, more than one result shows, so it comes in 3 parts. This is part ${part} of 3: characters ${ranges[part - 1]}. To read part ${part + 1}, call read_result_part with {"tool":"${tool}","arguments":{"transcriptId":"${MEETING}"},"part":${part + 1}}. Read every part you need before you answer: what you have not read, you do not know. Earlier results can be cleared from the conversation as new ones arrive, so note what you need from each part as you go.]`;
}

const SAID = [
  "[26:02 - 26:11] Theo Brandt: Hmm, let's make sure the runbook gets a section for that, whatever we decide.",
  "[53:08 - 53:15] Nina Kowalski: There's a clear step change on a few of the nodes, but not all of them.",
  "[71:17 - 71:22] Grace Liu: Thanks everyone. Review closed.",
];

/** A transcript read whole in three parts, the way a Bot offered `tool` named it to read on. */
function readInParts(tool: string): Message[] {
  return [
    assistantCall("get", "mcp__fireflies__fireflies_get_transcript", {
      transcriptId: MEETING,
    }),
    toolResult(
      "get",
      `Title: Platform Incident Review\n${SAID[0]}${noteAfter(1, tool)}`,
    ),
    assistantCall("part-2", "read_result_part", {
      tool,
      arguments: { transcriptId: MEETING },
      part: 2,
    }),
    toolResult("part-2", `${SAID[1]}${noteAfter(2, tool)}`),
    assistantCall("part-3", "read_result_part", {
      tool,
      arguments: { transcriptId: MEETING },
      part: 3,
    }),
    toolResult("part-3", `${SAID[2]}\n\n${noteAfter(3, tool)}`),
  ];
}

function drawRow(messages: Message[]) {
  const items = toVisibleChatItems([
    { id: "ask", role: "user", content: "Sum up the incident review" },
    ...messages,
  ]);
  const rows = groupToolSteps(items, nothingDrawn);
  // Every step in one line's list, as a turn's folded line opens to them: a subtask is a run of its
  // own (`SubtaskRows`), and opened among a turn's steps it is one more row.
  const group: ToolGroup = {
    kind: "tools",
    id: "steps",
    steps: rows.flatMap((row) => (row.kind === "tools" ? row.steps : [])),
  };
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <ToolActivity active={false} group={group} />
    </QueryClientProvider>,
  );
  // The turn's line opened, as a person does to see its steps: they are drawn once it is.
  fireEvent.click(view.container.querySelector("summary") as HTMLElement);
  return view;
}

/** Every step opened too, for what each one got back. */
function openSteps(view: ReturnType<typeof drawRow>) {
  for (const summary of view.container.querySelectorAll(
    "ol > li > details:not([open]) > summary",
  ))
    fireEvent.click(summary);
}

/** Each step's own line, as it reads with nothing opened. */
function lines(view: ReturnType<typeof drawRow>): (string | null)[] {
  return [...view.container.querySelectorAll("ol > li")].map((row) => {
    const line = (row.querySelector("summary") ?? row).cloneNode(
      true,
    ) as Element;
    for (const decoration of line.querySelectorAll("[aria-hidden]"))
      decoration.remove();
    return line.textContent;
  });
}

/*
 * ONE CHEVRON FOR EVERY LINE THAT OPENS. Seen in the same run's screenshots: the turn's folded line
 * and its first steps wore the chevron icon, while a subtask's line and every step inside a group
 * still wore the old "▸" glyph, two shapes for one control in one view.
 */
test("every line that opens wears the same chevron: the turn's line, a step, and a subtask", () => {
  const view = drawRow([
    ...readInParts("mcp__fireflies__fireflies_get_transcript"),
    assistantCall("sub", "run_subagent", {
      task: "Read the Northwind renewal transcript to its end.",
    }),
    toolResult(
      "sub",
      JSON.stringify({ answer: "Done.", threadId: "thread-sub", steps: 3 }),
    ),
  ]);
  const chevrons = [...view.container.querySelectorAll(".tool-line-chevron")];
  // The turn's line, its three reads and the subtask.
  expect(chevrons.length).toBeGreaterThanOrEqual(5);
  for (const chevron of chevrons)
    expect(chevron.querySelector("svg")).not.toBeNull();
  expect(view.container.textContent).not.toContain("▸");
});

for (const [who, tool] of [
  ["a built-in Bot", "mcp__fireflies__fireflies_get_transcript"],
  ["a Bot at an address", "fireflies__fireflies_get_transcript"],
] as const)
  test(`${who}: each part shows the app's own words, never OpenBot's note to the Bot, and says which part it read`, () => {
    const view = drawRow(readInParts(tool));
    openSteps(view);
    const shown = view.container.textContent ?? "";
    // What the app said, every part of it.
    for (const said of SAID) expect(shown).toContain(said);
    // Nothing written for the Bot: not the note, not the tool's name, not the next call.
    expect(shown).not.toContain("[OpenBot:");
    expect(shown).not.toContain("read_result_part");
    expect(shown).not.toContain("Read every part you need");
    expect(shown).not.toContain("fireflies__fireflies_get_transcript");
    // The folded line counts the reads as the app's, and as reading more of one long answer.
    expect(
      view.getByText("Used Fireflies and read more of a long answer"),
    ).toBeDefined();
    // Each read says, in words, which answer it read on in and which part.
    expect(lines(view)).toEqual([
      "Get transcript",
      "Read more of a long answerGet transcript, part 2 of 3",
      "Read more of a long answerGet transcript, part 3 of 3",
    ]);
    // Each row draws its app's logo, as every step's row does, and the logo names it.
    expect(
      within(view.getByRole("list", { name: "Tool steps" })).queryAllByRole(
        "img",
        { name: "Fireflies" },
      ),
    ).toHaveLength(3);
  });

/*
 * A LONG ANSWER KEPT WHOLE UNDER A HANDLE, READ ON THROUGH `recall_earlier_results`. Every other
 * part is asked for in one step, by the handle its note gives (the one result budget). The person
 * reads it as the same step as a part read: the app's words, the app's logo, "Read the next part of
 * an answer". Never "Reread an earlier result": the Bot had not read it before.
 */
const HANDLE = "res_0123456789abcdef01234567";

/** The note after a part of a kept answer, as the server writes it (`keptNote`). */
function keptNoteAfter(part: number, tool: string): string {
  return `[OpenBot: this answer is 48,310 characters long (612 lines), more than one result shows, so it is kept whole under handle "${HANDLE}" and comes in 3 parts. This is part ${part} of 3: characters 1 to 29,000. To find something in it instead, call recall_earlier_results with {"handle":"${HANDLE}","tool":"${tool}","search":"words to find"}.]`;
}

test("a kept answer's other parts, read by its handle, show as the app's answer read on, never as a reread", () => {
  const tool = "mcp__fireflies__fireflies_get_transcript";
  const view = drawRow([
    assistantCall("get", tool, { transcriptId: MEETING }),
    toolResult(
      "get",
      `Title: Platform Incident Review\n${SAID[0]}\n${keptNoteAfter(1, tool)}`,
    ),
    assistantCall("part-2", "recall_earlier_results", {
      handle: HANDLE,
      tool,
      part: 2,
    }),
    toolResult("part-2", `${SAID[1]}\n${keptNoteAfter(2, tool)}`),
    assistantCall("part-3", "recall_earlier_results", {
      handle: HANDLE,
      tool,
      part: 3,
    }),
    toolResult("part-3", `${SAID[2]}\n${keptNoteAfter(3, tool)}`),
  ]);
  openSteps(view);
  const shown = view.container.textContent ?? "";
  for (const said of SAID) expect(shown).toContain(said);
  expect(shown).not.toContain("[OpenBot:");
  expect(shown).not.toContain(HANDLE);
  expect(shown).not.toContain("Reread an earlier result");
  expect(lines(view)).toEqual([
    "Get transcript",
    "Read more of a long answerGet transcript, part 2 of 3",
    "Read more of a long answerGet transcript, part 3 of 3",
  ]);
  expect(
    within(view.getByRole("list", { name: "Tool steps" })).queryAllByRole(
      "img",
      { name: "Fireflies" },
    ),
  ).toHaveLength(3);
});

/*
 * THE FOLDED LINE COUNTS READING MORE APART FROM REREADS. FOUND ON THE SPEED CANDIDATE: a turn's
 * folded line said "reread 8 earlier results" where the Bot had read parts of long answers and
 * searched them, none of which it had read before. Parts, a search and a range of lines, by handle
 * or by call id, are reading more of a long answer, each answer counted once; only a result read
 * back whole is a reread.
 */
test("the folded line says how many long answers the Bot read more of, apart from what it reread", () => {
  const tool = "mcp__fireflies__fireflies_get_transcript";
  const view = drawRow([
    assistantCall("get", tool, { transcriptId: MEETING }),
    toolResult("get", `${SAID[0]}\n${keptNoteAfter(1, tool)}`),
    // Two parts and a search of the kept transcript: one long answer.
    assistantCall("part-2", "recall_earlier_results", {
      handle: HANDLE,
      tool,
      part: 2,
    }),
    toolResult("part-2", `${SAID[1]}\n${keptNoteAfter(2, tool)}`),
    assistantCall("search", "recall_earlier_results", {
      handle: HANDLE,
      tool,
      search: "Review closed",
    }),
    toolResult("search", SAID[2] ?? ""),
    // A search in an earlier answer by its call id: a second long answer.
    assistantCall("look", "recall_earlier_results", {
      call_id: "call-notes",
      search: "renewal",
    }),
    toolResult(
      "look",
      '[OpenBot: 2 of the 400 lines of the earlier result of call_id "call-notes" (notion-fetch) match "renewal".]',
    ),
    // A result read back whole: the one reread.
    assistantCall("back", "recall_earlier_results", { call_id: "call-page" }),
    toolResult(
      "back",
      'Result of notion-fetch (call_id "call-page"):\nThe page.',
    ),
  ]);
  const line =
    view.container.querySelector("summary")?.textContent?.toLowerCase() ?? "";
  expect(line).toContain("read more of 2 long answers");
  expect(line).toContain("reread an earlier result");
  expect(line).not.toContain("reread 4");
  expect(line).not.toContain("earlier results");
});

/*
 * EVERY READ-MORE ROW LOOKS LIKE THE STEP IT CONTINUES, AND SAYS WHAT IT READ. FOUND ON THE SPEED
 * CANDIDATE (Chrome): reads on in a web page's answer drew a bare "E" (the research app's letter)
 * where the page read drew its page icon, and only some said which part. A part, a range and a
 * search, by handle or by call id, each take the icon of the step that gave the answer.
 */
test("a read-more row takes the icon of the step it continues and says which part, range or search it read", () => {
  const fetch = "mcp__exa__web_fetch_exa";
  const pageHandle = "res_aaaaaaaaaaaaaaaaaaaaaaaa";
  const view = drawRow([
    assistantCall("page", fetch, { urls: ["https://example.com/q3"] }),
    toolResult(
      "page",
      `Q3 revenue rose.\n[OpenBot: this answer is 61,000 characters long (900 lines), more than one result shows, so it is kept whole under handle "${pageHandle}" and comes in 3 parts. This is part 1 of 3: characters 1 to 8,000 of it are shown here, as a preview.]`,
    ),
    assistantCall("page-2", "recall_earlier_results", {
      handle: pageHandle,
      tool: fetch,
      part: 2,
    }),
    toolResult(
      "page-2",
      `Data center grew.\n[OpenBot: this answer is 61,000 characters long (900 lines), more than one result shows, so it is kept whole under handle "${pageHandle}" and comes in 3 parts. This is part 2 of 3: characters 29,001 to 58,000.]`,
    ),
    assistantCall("page-lines", "recall_earlier_results", {
      handle: pageHandle,
      tool: fetch,
      lines: "120-260",
    }),
    toolResult(
      "page-lines",
      `[OpenBot: lines 120 to 260 of the 900 of the answer kept under "${pageHandle}" (${fetch}), numbered.]\n120: Margins held.`,
    ),
    assistantCall("page-search", "recall_earlier_results", {
      call_id: "page",
      search: "guidance",
    }),
    toolResult(
      "page-search",
      `[OpenBot: 1 of the 900 lines of the earlier result of call_id "page" (${fetch}) match "guidance".]\n412: Guidance raised.`,
    ),
  ]);
  expect(lines(view)).toEqual([
    "Read web pagesexample.com",
    "Read more of a long answerRead web pages, part 2 of 3",
    "Read more of a long answerRead web pages, lines 120 to 260",
    'Read more of a long answerRead web pages, search "guidance"',
  ]);
  // Every row draws the page read's own icon, never an app's letter.
  // The step's own icon, not the chevron that opens it.
  const icons = [...view.container.querySelectorAll("ol > li")].map(
    (row) =>
      [...row.querySelectorAll("svg")]
        .map((svg) => svg.getAttribute("class") ?? "")
        .find((name) => !name.includes("chevron")) ?? "",
  );
  expect(icons).toHaveLength(4);
  for (const icon of icons) expect(icon).toBe(icons[0] as string);
  expect(icons[0]).toContain("file-text");
  expect(view.container.textContent).not.toContain("[OpenBot:");
});
