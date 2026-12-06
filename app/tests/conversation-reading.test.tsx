import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import {
  FOLD_LINES,
  FOLD_SLACK_LINES,
  FoldedMessage,
} from "@/components/channels/folded-message";
import { settleReactWork } from "./settle-react-work";

/**
 * READING A CONVERSATION: a long message folds, and a table's buttons wait for the pointer.
 *
 * 1. A person's long message, a pasted prompt, was shown whole and pushed the Bot's answer below the
 *    screen. It now folds to its first eight lines, with a Show more / Show less button that says
 *    with `aria-expanded` which way it went. The whole text stays in the page while folded, so a
 *    screen reader, Copy and the browser's find still reach it.
 * 2. Copy, Download and Full screen sat above every table in a reply at rest. They now show while
 *    the pointer is on the table or focus is in it, and always where there is no hover.
 *
 * The test DOM draws nothing, so a message's height is set here (`scrollHeight`), as a browser would
 * measure it with no line height to read: 24px a line (`FALLBACK_LINE_HEIGHT`).
 */

const LINE = 24;
let height = 0;
let scrollHeight: PropertyDescriptor | undefined;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  scrollHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "scrollHeight",
  );
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get() {
      return (this as HTMLElement).dataset.slot === "folded-message"
        ? height
        : 0;
    },
  });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: async () => {}, write: async () => {} },
  });
});
beforeEach(() => {
  height = 0;
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  if (scrollHeight)
    Object.defineProperty(HTMLElement.prototype, "scrollHeight", scrollHeight);
  GlobalRegistrator.unregister();
});

function folded(view: ReturnType<typeof render>) {
  const body = view.container.querySelector('[data-slot="folded-message"]');
  if (!body) throw new Error("No folded-message body");
  return body as HTMLElement;
}

test("a long message folds to its first lines, and Show more and Show less unfold and fold it", () => {
  height = LINE * 40;
  const view = render(
    <FoldedMessage>Forty lines of a pasted prompt</FoldedMessage>,
  );
  const body = folded(view);
  const more = view.getByRole("button", { name: "Show more" });
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(more.getAttribute("aria-controls")).toBe(body.id);
  expect(body.hasAttribute("data-folded")).toBe(true);
  expect(body.className).toContain("max-h-[8lh]");
  expect(body.className).toContain("overflow-hidden");
  // Clipped, not removed: a screen reader and find still have every word.
  expect(body.textContent).toBe("Forty lines of a pasted prompt");

  fireEvent.click(more);
  const less = view.getByRole("button", { name: "Show less" });
  expect(less).toBe(more);
  expect(less.getAttribute("aria-expanded")).toBe("true");
  expect(body.hasAttribute("data-folded")).toBe(false);
  expect(body.className).not.toContain("max-h-[8lh]");

  fireEvent.click(less);
  expect(
    view
      .getByRole("button", { name: "Show more" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
  expect(body.hasAttribute("data-folded")).toBe(true);
});

test("a message only a line or two past the fold is shown whole, with no button", () => {
  height = LINE * (FOLD_LINES + FOLD_SLACK_LINES);
  const view = render(<FoldedMessage>Ten lines</FoldedMessage>);
  expect(view.queryByRole("button")).toBeNull();
  expect(folded(view).hasAttribute("data-folded")).toBe(false);
  cleanup();
  height = LINE * 3;
  const short = render(<FoldedMessage>Three lines</FoldedMessage>);
  expect(short.queryByRole("button")).toBeNull();
});

test("find scrolling the folded text to a match unfolds the message", () => {
  height = LINE * 40;
  const view = render(<FoldedMessage>Confluence is on line 30</FoldedMessage>);
  const body = folded(view);
  body.scrollTop = 200;
  fireEvent.scroll(body);
  expect(body.hasAttribute("data-folded")).toBe(false);
  expect(
    view
      .getByRole("button", { name: "Show less" })
      .getAttribute("aria-expanded"),
  ).toBe("true");
});

test("in a conversation, the person's long message folds and the Bot's reply does not", async () => {
  height = LINE * 40;
  const prompt = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}`).join(
    "\n",
  );
  const messages: Message[] = [
    { id: "u1", role: "user", content: prompt },
    { id: "a1", role: "assistant", content: "Here is the answer." },
  ];
  const view = render(<ChatTranscript messages={messages} restoring={false} />);
  await view.findByText("Here is the answer.");
  const bodies = view.container.querySelectorAll(
    '[data-slot="folded-message"]',
  );
  expect(bodies).toHaveLength(1);
  const mine = view.container.querySelector('[data-message-id="u1"]');
  expect(mine?.contains(bodies[0] as Node)).toBe(true);
  expect(
    within(mine as HTMLElement).getByRole("button", { name: "Show more" }),
  ).toBeTruthy();
  // Every line is still in the page, the folded ones included.
  expect(bodies[0]?.textContent).toContain("Line 40");
});

const TABLE_REPLY = [
  "Three options.",
  "",
  "| App | Price |",
  "| --- | --- |",
  "| Notion | $10/month |",
  "| Obsidian | Free |",
].join("\n");

test("a table's Copy, Download and Full screen show on hover or focus, and at rest where there is no hover", async () => {
  const messages: Message[] = [
    { id: "u1", role: "user", content: "Compare them." },
    { id: "a1", role: "assistant", content: TABLE_REPLY },
  ];
  const view = render(<ChatTranscript messages={messages} restoring={false} />);
  await waitFor(() =>
    expect(view.container.querySelectorAll("tbody tr")).toHaveLength(2),
  );
  const wrapper = view.container.querySelector(
    '[data-streamdown="table-wrapper"]',
  );
  const actions = view.container.querySelector(
    '[data-slot="markdown-table-actions"]',
  );
  if (!wrapper || !actions) throw new Error("No table or no table actions");
  expect(wrapper.classList.contains("group/table")).toBe(true);
  const names = actions.className.split(" ");
  // Hidden at rest only where the device can hover, and shown by hover on the table or focus in it.
  expect(names).toContain("[@media(hover:hover)]:opacity-0");
  expect(names).toContain(
    "[@media(hover:hover)]:group-hover/table:opacity-100",
  );
  expect(names).toContain("focus-within:opacity-100");
  // An open menu keeps them shown wherever the pointer goes.
  expect(names).toContain("has-[[data-slot=markdown-table-menu]]:opacity-100");
  fireEvent.click(within(actions as HTMLElement).getByTitle("Download table"));
  expect(
    actions.querySelector('[data-slot="markdown-table-menu"]'),
  ).not.toBeNull();
  // Faded, not removed: their row keeps its room and each stays a button with its name.
  expect(names).not.toContain("hidden");
  for (const title of ["Copy table", "Download table", "View fullscreen"]) {
    const button = within(actions as HTMLElement).getByTitle(title);
    expect(button.tagName).toBe("BUTTON");
  }
});
