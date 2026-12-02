import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { Composer } from "@/components/channels/composer/composer";
import { settleReactWork } from "./settle-react-work";

/**
 * The message box in a conversation (the compact composer) is one row: Attach, the words, then the
 * model, the microphone and Send. Empty, it is one line tall. It was two rows, the words over the
 * controls, about 114px tall before anything was typed.
 *
 * The harness is this repository's: see composer-attachments-ui.test.tsx.
 */
const originalFetch = global.fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // Nothing here reads the server: whatever the box asks for is not found.
  global.fetch = (async () =>
    new Response("{}", { status: 404 })) as unknown as typeof fetch;
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  global.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

test("a conversation's box is one row: Attach, the words and Send side by side", () => {
  const view = render(
    <Composer
      channelId="channel-1"
      compact
      modelPicker={<button type="button">Model</button>}
      onSubmit={() => {}}
    />,
  );
  const input = view.container.querySelector("[data-slot=composer-input]");
  const row = input?.parentElement;
  expect(row?.className).toContain("flex");
  // Every control keeps its name, in the same row as the words.
  const attach = view.getByRole("button", { name: "Attach a file" });
  const send = view.getByRole("button", { name: "Send message" });
  const model = view.getByRole("button", { name: "Model" });
  for (const control of [attach, send, model])
    expect(row?.contains(control)).toBe(true);
  expect(view.getByRole("textbox", { name: "Message" })).toBeTruthy();
  // Attach first, the words, then the model before Send.
  const order = [attach, input, model, send].map((element) =>
    [...(row?.querySelectorAll("*") ?? [])].indexOf(element as Element),
  );
  expect(order).toEqual([...order].sort((a, b) => a - b));
});

test("empty, the words take one 24px line, not two", () => {
  const view = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );
  const editor = view.container.querySelector(
    "[data-slot=composer-input] [style*=min-height]",
  ) as HTMLElement | null;
  expect(editor?.style.minHeight).toBe("24px");
});
