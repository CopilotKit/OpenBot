import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { MakeArtifactToolbar } from "@/components/channels/telemetry-assistant-message";
import { redesignQueryOptions } from "@/lib/deployment/queries";

/**
 * NO LONE ICON UNDER A DRAWN ANSWER, IN THE NEW DESIGN.
 *
 * Under a table, a chart or a card a Bot drew, the new design draws its action with its words
 * (`.replyTools.drawn .act`): the canvas mark and "Make this an artifact". It was drawn as an icon
 * alone, a grid mark under the table with nothing saying what it does (seen under a table card in
 * the end-to-end run). Every control there carries its words on screen, not only in a tooltip, and
 * still does what it says.
 *
 * Rendered through the real toolbar into happy-dom, with the server offering the new design.
 */

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => cleanup());

function drawnActions(onPress: () => void, opens = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } },
  });
  client.setQueryData(redesignQueryOptions().queryKey, true);
  return render(
    <QueryClientProvider client={client}>
      <MakeArtifactToolbar onPress={onPress} opens={opens} />
    </QueryClientProvider>,
  );
}

describe("the actions under a drawn answer", () => {
  test("draw no icon without its words, and each still does what it says", () => {
    let pressed = 0;
    const { container, getByRole } = drawnActions(() => {
      pressed += 1;
    });
    const buttons = [...container.querySelectorAll("button")];
    expect(buttons.length).toBeGreaterThan(0);
    // Every control with a mark in it says what it does in words on screen, as its name.
    const unlabelled = buttons
      .filter((button) => button.querySelector("svg"))
      .filter((button) => (button.textContent ?? "").trim() === "");
    expect(unlabelled).toEqual([]);
    const make = getByRole("button", { name: "Make this an artifact" });
    expect(make.textContent?.trim()).toBe("Make this an artifact");
    fireEvent.click(make);
    expect(pressed).toBe(1);
  });

  test("once the drawing was made into an artifact, Open artifact carries its words too", () => {
    let pressed = 0;
    const { container, getByRole } = drawnActions(() => {
      pressed += 1;
    }, true);
    const unlabelled = [...container.querySelectorAll("button")]
      .filter((button) => button.querySelector("svg"))
      .filter((button) => (button.textContent ?? "").trim() === "");
    expect(unlabelled).toEqual([]);
    const open = getByRole("button", { name: "Open artifact" });
    expect(open.textContent?.trim()).toBe("Open artifact");
    fireEvent.click(open);
    expect(pressed).toBe(1);
  });
});
