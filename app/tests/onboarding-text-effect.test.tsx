import { afterAll, afterEach, beforeAll, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  act,
  type screen as boundScreen,
  cleanup,
  render,
  within,
} from "@testing-library/react";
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
const screen = new Proxy({} as typeof boundScreen, {
  get: (_, key) =>
    within(document.body)[key as keyof ReturnType<typeof within>],
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("splits the sentence into words and reads it whole", () => {
  render(
    <TextEffect text="Bring your own AI, we won't restrict your usage." />,
  );
  const line = screen.getByLabelText(
    "Bring your own AI, we won't restrict your usage.",
  );
  expect(line.querySelectorAll("[data-word]").length).toBe(9);
  for (const word of line.querySelectorAll("[data-word]")) {
    expect(word.getAttribute("aria-hidden")).toBe("true");
  }
});

test("draws icon tokens inline and leaves them out of the label", () => {
  render(
    <TextEffect
      text="create [routines] routines"
      icons={{ routines: <svg data-testid="i" /> }}
    />,
  );
  expect(screen.getByLabelText("create routines")).toBeTruthy();
  expect(screen.getByTestId("i")).toBeTruthy();
});

test("calls onDone after the last word", () => {
  jest.useFakeTimers();
  try {
    let done = 0;
    render(<TextEffect text="one two three" onDone={() => done++} />);
    // Three words at full speed: the last starts 2 × 50 ms in and takes 600 ms.
    act(() => jest.advanceTimersByTime(699));
    expect(done).toBe(0);
    act(() => jest.advanceTimersByTime(1));
    expect(done).toBe(1);
  } finally {
    jest.useRealTimers();
  }
});

test("at half speed the words take twice as long", () => {
  jest.useFakeTimers();
  try {
    let done = 0;
    render(
      <TextEffect text="one two three" speed={0.5} onDone={() => done++} />,
    );
    act(() => jest.advanceTimersByTime(1399));
    expect(done).toBe(0);
    act(() => jest.advanceTimersByTime(1));
    expect(done).toBe(1);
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
  expect(screen.queryByText("Part 0")).toBeTruthy();
  expect(screen.queryByText("Part 1")).toBeNull();
  act(() => screen.getByText("Part 0").click());
  expect(screen.queryByText("Part 1")).toBeTruthy();
  expect(screen.queryByText("Part 2")).toBeNull();
});

test("with reduce motion every part of a sequence is shown at once", () => {
  render(
    <MotionConfig reducedMotion="always">
      <Parts />
    </MotionConfig>,
  );
  expect(screen.queryByText("Part 2")).toBeTruthy();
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
