import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { PHONE } from "@openbot/tokens/redesign";
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { useReadingHeader } from "@/lib/phone/reading-header";

/*
 * The conversation's header steps aside while the person reads down on a phone, and comes back the
 * moment they go to type, wherever the message box sits in the conversation's layer: on the
 * conversation screen it is not inside the transcript's own parent.
 */

beforeAll(() => {
  GlobalRegistrator.register({ width: 390, height: 844 });
  // happy-dom doesn't read the phone query's two conditions; a 390px window meets the first, as a
  // browser reads it.
  const native = window.matchMedia.bind(window);
  window.matchMedia = (query: string) =>
    query === PHONE
      ? ({
          ...native("all"),
          matches: window.innerWidth <= 820,
        } as MediaQueryList)
      : native(query);
});
afterEach(() => cleanup());
afterAll(() => GlobalRegistrator.unregister());

function Conversation() {
  const scroller = useRef<HTMLDivElement | null>(null);
  const { layerProps, headerProps } = useReadingHeader(scroller);
  return (
    <main data-testid="layer" {...layerProps}>
      <header {...headerProps}>
        <button type="button">Back</button>
      </header>
      <section>
        <div data-phone-transcript="" data-testid="transcript" ref={scroller}>
          <div data-phone-transcript-content="">Messages</div>
        </div>
      </section>
      <form onSubmit={(event) => event.preventDefault()}>
        <textarea aria-label="Message" />
        <button type="submit">Send message</button>
      </form>
    </main>
  );
}

function readDown(transcript: HTMLElement) {
  Object.defineProperty(transcript, "scrollHeight", { value: 4000 });
  Object.defineProperty(transcript, "clientHeight", { value: 790 });
  act(() => {
    transcript.dispatchEvent(new Event("touchmove"));
    transcript.scrollTop = 300;
    transcript.dispatchEvent(new Event("scroll"));
  });
}

test("the test's window is a phone's", () => {
  expect(window.innerWidth).toBe(390);
  expect(window.matchMedia(PHONE).matches).toBe(true);
});

test("reading down hides the header; the message box taking the focus brings it back", () => {
  const view = render(<Conversation />);
  const layer = view.getByTestId("layer");
  readDown(view.getByTestId("transcript"));
  expect(layer.hasAttribute("data-reading")).toBe(true);

  act(() => view.getByRole("textbox", { name: "Message" }).focus());
  expect(layer.hasAttribute("data-reading")).toBe(false);
});

test("a message sent brings the header back", () => {
  const view = render(<Conversation />);
  const layer = view.getByTestId("layer");
  readDown(view.getByTestId("transcript"));
  expect(layer.hasAttribute("data-reading")).toBe(true);

  act(() => view.getByRole("button", { name: "Send message" }).click());
  expect(layer.hasAttribute("data-reading")).toBe(false);
});
