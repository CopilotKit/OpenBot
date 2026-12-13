import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { settleReactWork } from "./settle-react-work";

/**
 * A turn OpenBot's run guard stopped ends with OpenBot's own note, stored after the Bot's last words
 * under an id of its own (`openbot-run-guard:<run>`, the backend's `RUN_GUARD_ID_PREFIX`). FOUND
 * LOOKING AT IT IN THE PRODUCT (2026-12-09): it was drawn as one more paragraph of the Bot's reply,
 * under the Bot's Copy, so nothing showed that OpenBot had stopped the turn. It is the app's notice,
 * under the Bot's answer and its actions. Harness as in `transcript-skill-badge.test.tsx`.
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

const ANSWER =
  "I counted shelves 1 to 100: 601 boxes. Shelves 101 to 250 are not counted.";
const NOTE =
  "OpenBot stopped this run after 100 steps, the most a run takes when nobody is watching. What the Bot got done is above. To finish the rest, reply here and it carries on where it stopped.";

const stopped: Message[] = [
  { id: "u1", role: "user", content: "Do the stock take." },
  { id: "a1", role: "assistant", content: ANSWER },
  { id: "openbot-run-guard:run-1", role: "assistant", content: NOTE },
];

test("OpenBot's note on a stopped turn is its own notice under the Bot's answer", () => {
  const view = render(<ChatTranscript messages={stopped} restoring={false} />);
  const note = view.getByRole("note", { name: "Note from OpenBot" });
  expect(note.textContent).toContain("OpenBot stopped this run");
  // The Bot's answer is not in the note, and the note is not part of the Bot's reply.
  expect(note.textContent).not.toContain("601 boxes");
  expect(view.getByText(ANSWER).closest('[role="note"]')).toBeNull();
  // One set of reply actions, the Bot's, above the note: Copy copies the answer, not OpenBot's words.
  const actions = view.container.querySelectorAll("[data-reply-actions]");
  expect(actions.length).toBe(1);
  expect(
    (actions[0] as Element).compareDocumentPosition(note) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

test("an ordinary finished turn has no note", () => {
  const view = render(
    <ChatTranscript messages={stopped.slice(0, 2)} restoring={false} />,
  );
  expect(view.queryByRole("note")).toBeNull();
  expect(view.getByText(ANSWER)).toBeTruthy();
});
