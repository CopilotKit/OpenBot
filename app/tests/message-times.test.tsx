import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { formatTime } from "@openbot/shared/time-text";
import { cleanup, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { toVisibleChatItems } from "../src/components/channels/chat-messages";
import { messageTime, messageTimeInFull } from "../src/lib/message-time";
import { settleReactWork } from "./settle-react-work";

/*
 * A MESSAGE'S TIME, ON HOVER. The history store gives each stored message the time it first appeared
 * (`createdAt`, Intelligence b839ef043, 16 Dec 2026), and the transcript shows it under the message
 * while the pointer is over it, as T3 Code does. A store from before that gives none, and then a
 * message read back shows no time rather than a guess.
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

describe("how a message's time reads", () => {
  const now = new Date(2026, 11, 22, 18, 0);

  test("today, only the clock", () => {
    expect(messageTime(new Date(2026, 11, 22, 14, 34), now)).toBe(
      formatTime(new Date(2026, 11, 22, 14, 34), {
        hour: "numeric",
        minute: "2-digit",
      }),
    );
  });

  test("earlier this year, the day and the clock, no year", () => {
    const said = messageTime(new Date(2026, 11, 12, 14, 34), now);
    expect(said).toContain("12");
    expect(said).not.toContain("2026");
  });

  test("before this year, the year too", () => {
    expect(messageTime(new Date(2025, 11, 12, 14, 34), now)).toContain("2025");
  });

  test("in full, for the tooltip, the weekday and the year", () => {
    const said = messageTimeInFull(new Date(2026, 11, 14, 14, 34));
    expect(said).toContain("2026");
    expect(said).toContain(
      new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(
        new Date(2026, 11, 14),
      ),
    );
  });
});

describe("a stored message's time on its chat item", () => {
  test("a person's and a Bot's words keep the time the store gave them", () => {
    const items = toVisibleChatItems([
      {
        id: "u1",
        role: "user",
        content: "When is the review?",
        createdAt: "2026-12-22T14:34:00.000Z",
      } as Message,
      {
        id: "a1",
        role: "assistant",
        content: "Thursday at 10.",
        createdAt: "2026-12-22T14:35:00.000Z",
      } as Message,
    ]);
    expect(
      items.map((item) =>
        item.kind === "text" ? [item.id, item.createdAt] : [item.id],
      ),
    ).toEqual([
      ["u1", "2026-12-22T14:34:00.000Z"],
      ["a1", "2026-12-22T14:35:00.000Z"],
    ]);
  });

  test("a time that doesn't read as a date, or none, gives the item none", () => {
    const items = toVisibleChatItems([
      { id: "u1", role: "user", content: "Hi", createdAt: "soon" } as Message,
      { id: "u2", role: "user", content: "Hello" },
    ]);
    expect(
      items.map((item) => (item.kind === "text" ? item.createdAt : "other")),
    ).toEqual([undefined, undefined]);
  });
});

describe("the transcript", () => {
  test("puts a stored message's time under it, the whole date in its tooltip", async () => {
    const at = "2026-12-22T14:34:00.000Z";
    const view = render(
      <ChatTranscript
        messages={[
          {
            id: "u1",
            role: "user",
            content: "When is the review?",
            createdAt: at,
          } as Message,
        ]}
      />,
    );
    await view.findByText("When is the review?");
    const time = view.container.querySelector("time");
    expect(time?.getAttribute("dateTime")).toBe(at);
    expect(time?.getAttribute("title")).toBe(messageTimeInFull(new Date(at)));
    expect(time?.textContent).toBe(messageTime(new Date(at)));
  });

  test("puts a Bot's finished reply's time beside its Copy", async () => {
    const at = "2026-12-22T14:35:00.000Z";
    const view = render(
      <ChatTranscript
        messages={[
          { id: "u1", role: "user", content: "When is the review?" },
          {
            id: "a1",
            role: "assistant",
            content: "Thursday at 10.",
            createdAt: at,
          } as Message,
        ]}
      />,
    );
    await view.findByText("Thursday at 10.");
    const actions = view.container.querySelector("[data-reply-actions]");
    expect(actions?.querySelector("time")?.getAttribute("dateTime")).toBe(at);
  });

  test("shows no time for a message read back from a store that gave none", async () => {
    const view = render(
      <ChatTranscript
        messages={[{ id: "u1", role: "user", content: "When is the review?" }]}
      />,
    );
    await view.findByText("When is the review?");
    expect(view.container.querySelector("time")).toBeNull();
  });
});
