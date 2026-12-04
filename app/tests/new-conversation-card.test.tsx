import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { NewConversationCard } from "@/components/channels/new-conversation-card";
import type { AgentProfile } from "@/lib/agents/queries";
import type { Suggestion } from "@/lib/channels/new-conversation-suggestions";
import { settleReactWork } from "./settle-react-work";

/**
 * The card in the middle of a new conversation: who to start with, each a click or Option and a
 * digit away, while the caret stays in the message box.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const bot = (id: string, name: string, title: string): Suggestion => ({
  kind: "bot",
  bot: { id, name, title, avatarSeed: id } as unknown as AgentProfile,
});
const person = (name: string): Suggestion => ({
  kind: "person",
  person: {
    userId: name.toLowerCase(),
    name,
    email: `${name.toLowerCase()}@example.test`,
  },
});
const ROWS: Suggestion[] = [
  bot("ada", "Ada", "Research"),
  bot("grace", "Grace", "Scheduling"),
  bot("hopper", "Hopper", "Code"),
  person("Marcus"),
  person("Sam"),
];

function draw(
  rows: Suggestion[] = ROWS,
  picked: ReadonlySet<string> = new Set(),
  keys = true,
) {
  const toggled: Suggestion[] = [];
  const view = render(
    <>
      <NewConversationCard
        keys={keys}
        onToggle={(row) => toggled.push(row)}
        picked={picked}
        rows={rows}
      />
      <textarea aria-label="Message" />
    </>,
  );
  return { view, toggled };
}

/** Option and a digit, pressed while the message box has the caret. */
function press(
  view: ReturnType<typeof render>,
  init: Partial<KeyboardEventInit>,
) {
  const box = view.getByRole("textbox", { name: "Message" });
  box.focus();
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  box.dispatchEvent(event);
  return event;
}

test("it says what it is for and lists Bots, then people", () => {
  const { view } = draw();
  expect(view.getByText("New conversation with")).not.toBeNull();
  expect(
    view.getByText(
      "Pick Bots and people, or just write. OpenBot picks the right Bot.",
    ),
  ).not.toBeNull();
  expect(view.getByText("Bots")).not.toBeNull();
  expect(view.getByText("People")).not.toBeNull();
  const names = view
    .getAllByRole("button")
    .map((button) => button.getAttribute("data-name"));
  expect(names).toEqual(["Ada", "Grace", "Hopper", "Marcus", "Sam"]);
  expect(view.getByText("Research")).not.toBeNull();
  expect(view.getByText("marcus@example.test")).not.toBeNull();
});

test("a click picks a row", () => {
  const { view, toggled } = draw();
  fireEvent.click(view.getByRole("button", { name: /Marcus/ }));
  expect(toggled).toEqual([ROWS[3] as Suggestion]);
});

test("Option and a digit picks that row and writes nothing in the message box", () => {
  const { view, toggled } = draw();
  const event = press(view, { key: "2", code: "Digit2", altKey: true });
  expect(toggled).toEqual([ROWS[1] as Suggestion]);
  expect(event.defaultPrevented).toBe(true);
});

test("the character Option writes on a Mac still reads as its digit", () => {
  const { view, toggled } = draw();
  press(view, { key: "¡", code: "Digit1", altKey: true });
  expect(toggled).toEqual([ROWS[0] as Suggestion]);
});

test("a digit past the last row does nothing", () => {
  const { view, toggled } = draw(ROWS.slice(0, 2));
  const event = press(view, { key: "5", code: "Digit5", altKey: true });
  expect(toggled).toEqual([]);
  expect(event.defaultPrevented).toBe(false);
});

test("Option with Control, Command or Shift is not the card's", () => {
  const { view, toggled } = draw();
  press(view, { key: "1", code: "Digit1", altKey: true, ctrlKey: true });
  press(view, { key: "1", code: "Digit1", altKey: true, metaKey: true });
  press(view, { key: "1", code: "Digit1", altKey: true, shiftKey: true });
  press(view, { key: "1", code: "Digit1" });
  expect(toggled).toEqual([]);
});

test("a picked row says so", () => {
  const { view } = draw(ROWS, new Set(["bot:grace"]));
  expect(
    view.getByRole("button", { name: /Grace/ }).getAttribute("aria-pressed"),
  ).toBe("true");
  expect(
    view.getByRole("button", { name: /Ada/ }).getAttribute("aria-pressed"),
  ).toBe("false");
});

test("each row names its shortcut", () => {
  const { view } = draw();
  expect(
    view
      .getByRole("button", { name: /Hopper/ })
      .getAttribute("aria-keyshortcuts"),
  ).toBe("Alt+3");
});

test("with no rows it draws nothing", () => {
  const { view } = draw([]);
  expect(view.queryByText("New conversation with")).toBeNull();
});

test("with keys off the digits do nothing", () => {
  const { view, toggled } = draw(ROWS, new Set(), false);
  press(view, { key: "1", code: "Digit1", altKey: true });
  expect(toggled).toEqual([]);
});
