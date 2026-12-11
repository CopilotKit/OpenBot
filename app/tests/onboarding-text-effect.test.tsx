import { afterAll, afterEach, beforeAll, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render, within } from "@testing-library/react";
import { MotionConfig } from "motion/react";
import { useSequence } from "@/components/onboarding/stage";
import { TextEffect } from "@/components/onboarding/text-effect";
import { settleReactWork } from "./settle-react-work";

/**
 * Onboarding's words come in one by one, and each part of a step after the one before. A screen
 * reader reads each sentence whole, and "reduce motion" shows everything on the first frame.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterEach(cleanup);
/** The page, read when asked: `screen` binds to a document before this file registers one. */
const page = () => within(document.body);

/** The element a screen reader reads as `sentence`: a heading by its label, a paragraph by its text. */
const readAs = (sentence: string): HTMLElement =>
  page().queryByLabelText(sentence) ??
  (page().getByText(sentence).parentElement as HTMLElement);

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("splits the sentence into words and reads it whole", () => {
  render(
    <TextEffect text="Bring your own AI, we won't restrict your usage." />,
  );
  const line = readAs("Bring your own AI, we won't restrict your usage.");
  expect(line.querySelectorAll("[data-word]").length).toBe(9);
  for (const word of line.querySelectorAll("[data-word]")) {
    expect(word.getAttribute("aria-hidden")).toBe("true");
  }
});

test("a sentence that isn't a heading is read from text inside it, since a paragraph can't carry a label", () => {
  render(<TextEffect text="Your data stays on this computer." />);
  const line = document.querySelector("p");
  expect(line?.hasAttribute("aria-label")).toBe(false);
  const read = page().getByText("Your data stays on this computer.");
  expect(read.className).toContain("sr-only");
  expect(line?.contains(read)).toBe(true);
});

test("draws icon tokens inline and leaves them out of the label", () => {
  render(
    <TextEffect
      text="create [routines] routines"
      icons={{ routines: <svg data-testid="i" /> }}
    />,
  );
  expect(readAs("create routines")).toBeTruthy();
  expect(page().getByTestId("i")).toBeTruthy();
});

test("calls onDone once the last word has settled, at the prototype's pace", () => {
  jest.useFakeTimers();
  try {
    let done = 0;
    render(<TextEffect text="one two three" onDone={() => done++} />);
    // Three words: the last starts 2 × 100 ms in and takes 1200 ms to settle.
    act(() => jest.advanceTimersByTime(1399));
    expect(done).toBe(0);
    act(() => jest.advanceTimersByTime(1));
    expect(done).toBe(1);
  } finally {
    jest.useRealTimers();
  }
});

test("calls onStarted once the last word is on its way, so the next part overlaps it", () => {
  jest.useFakeTimers();
  try {
    let started = 0;
    render(<TextEffect text="one two three" onStarted={() => started++} />);
    // The last word starts 200 ms in; the next part comes 500 ms after that.
    act(() => jest.advanceTimersByTime(699));
    expect(started).toBe(0);
    act(() => jest.advanceTimersByTime(1));
    expect(started).toBe(1);
  } finally {
    jest.useRealTimers();
  }
});

function Parts() {
  const { shown, next } = useSequence(3);
  return (
    <div>
      {[0, 1, 2].map((index) =>
        shown(index) ? (
          <button key={index} type="button" onClick={next}>
            Part {index}
          </button>
        ) : null,
      )}
    </div>
  );
}

test("each part of a sequence comes in after the one before calls next", () => {
  render(<Parts />);
  expect(page().queryByText("Part 0")).toBeTruthy();
  expect(page().queryByText("Part 1")).toBeNull();
  act(() => page().getByText("Part 0").click());
  expect(page().queryByText("Part 1")).toBeTruthy();
  expect(page().queryByText("Part 2")).toBeNull();
});

test("with reduce motion every part of a sequence is shown at once", () => {
  render(
    <MotionConfig reducedMotion="always">
      <Parts />
    </MotionConfig>,
  );
  expect(page().queryByText("Part 2")).toBeTruthy();
});

test("with reduce motion onDone comes at once", () => {
  let done = 0;
  render(
    <MotionConfig reducedMotion="always">
      <TextEffect text="one two three" onDone={() => done++} />
    </MotionConfig>,
  );
  expect(done).toBe(1);
});

test("an icon token may carry the sentence's last stop", () => {
  render(
    <TextEffect
      text="work on your behalf [proactive]."
      icons={{ proactive: <svg data-testid="p" /> }}
    />,
  );
  expect(readAs("work on your behalf.")).toBeTruthy();
  expect(page().getByTestId("p")).toBeTruthy();
});
