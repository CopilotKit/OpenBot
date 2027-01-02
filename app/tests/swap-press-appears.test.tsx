import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  jest,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { DriverBar } from "@/components/main-chat/driver-bar";
import { Button } from "@/components/ui/button";
import { PANEL_SPOT, SEND_SPOT, useSwapPress } from "@/lib/swap-press";

/*
 * WHAT APPEARS UNDER A PRESS WAITS OUT THE REST OF THE DOUBLE CLICK (lib/swap-press.ts). Seen in
 * real use: a double click on Send in a new subthread opened the subthread's own screen, whose box was
 * drawn afresh, and its Stop the Bot appeared under the pointer half a second after the click, taking
 * a press at once: the second click stopped the Bot it had just started. And in WebKit, a press
 * 999 ms after Take control showed on screen still took control, the second having been counted from
 * the render some 40 ms before the frame that showed it.
 *
 * A frame clock of our own: the clock is what the control reads, and a frame runs only when the test
 * says the screen painted, so "999 ms after it showed" is exact.
 */

let clock = 0;
let frames = new Map<number, FrameRequestCallback>();
let handles = 0;

beforeAll(() => GlobalRegistrator.register());
beforeEach(() => {
  spyOn(Date, "now").mockImplementation(() => clock);
  frames = new Map();
  globalThis.requestAnimationFrame = (callback: FrameRequestCallback) => {
    handles += 1;
    frames.set(handles, callback);
    return handles;
  };
  globalThis.cancelAnimationFrame = (handle: number) => {
    frames.delete(handle);
  };
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});
afterAll(() => GlobalRegistrator.unregister());

/** The screen paints at `at`: the frame the change is drawn in, then the next, whose callbacks follow that paint. */
function paint(at: number) {
  clock = at;
  for (let frame = 0; frame < 2; frame++) {
    const due = [...frames.values()];
    frames.clear();
    act(() => {
      for (const callback of due) callback(at);
    });
  }
}

/** Send, as the box draws it (composer.tsx): a click of it is a press of the send spot (`pressed`). */
function SendBox({ onSend }: { onSend: () => void }) {
  const gate = useSwapPress("send", { place: SEND_SPOT });
  return (
    <Button
      aria-label="Send message"
      onClick={() => {
        gate.pressed();
        onSend();
      }}
      type="button"
    >
      Send
    </Button>
  );
}

/** Stop, in a box drawn afresh in the send spot: its own gate, never the one Send was pressed in. */
function StopBox({ onStop }: { onStop: () => void }) {
  return <Swap label="Stop the Bot" onPress={onStop} place={SEND_SPOT} />;
}

/** A control on the rule, in `place` or (absent) a place of its own. */
function Swap({
  label,
  onPress,
  place,
}: {
  label: string;
  onPress: () => void;
  place?: string;
}) {
  const gate = useSwapPress(label, { place });
  return (
    <Button
      aria-label={label}
      {...gate.button}
      onClick={() => gate.press(onPress)}
      type="button"
    >
      {label}
    </Button>
  );
}

/**
 * A new subthread's screen: once what was sent reaches the server, the subthread's own screen opens,
 * with a box of its own drawn afresh (`sent`, when the test says it arrived).
 */
function NewSubthread({
  sent,
  opened,
}: {
  sent: boolean;
  opened: () => ReactNode;
}) {
  return sent ? (
    <div key="subthread">{opened()}</div>
  ) : (
    <div key="new">
      <SendBox onSend={() => {}} />
    </div>
  );
}

function stopOf(container: HTMLElement, name = "Stop the Bot") {
  const stop = container.querySelector<HTMLElement>(`[aria-label="${name}"]`);
  if (!stop) throw new Error(`${name} isn't drawn`);
  return stop;
}

test("a control drawn with no press in the second before takes a press at once", async () => {
  clock = 1_000;
  const onStop = jest.fn();
  const { container } = render(<StopBox onStop={onStop} />);
  paint(1_016);
  const stop = stopOf(container);
  expect(stop.getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(stop);
  await act(async () => {});
  expect(onStop).toHaveBeenCalledTimes(1);
});

test("Stop the Bot drawn afresh under a press of Send waits out the second from the frame that shows it", async () => {
  clock = 100_000;
  const onStop = jest.fn();
  const box = () => <StopBox onStop={onStop} />;
  const view = render(<NewSubthread opened={box} sent={false} />);
  fireEvent.click(stopOf(view.container, "Send message"));
  // 450 ms on, the subthread's screen opens with Stop where Send was, under the second click.
  clock = 100_450;
  view.rerender(<NewSubthread opened={box} sent />);
  const painted = 100_480;
  paint(painted);

  const stop = stopOf(view.container);
  // at once: what a screen reader and Playwright read the moment it shows.
  expect({
    ariaDisabled: stop.getAttribute("aria-disabled"),
    nativeDisabled: stop.hasAttribute("disabled"),
  }).toEqual({ ariaDisabled: "true", nativeDisabled: false });
  fireEvent.click(stop);

  clock = painted + 999;
  view.rerender(<NewSubthread opened={box} sent />);
  fireEvent.click(stopOf(view.container));
  await act(async () => {});
  expect(onStop).not.toHaveBeenCalled();

  clock = painted + 1_001;
  view.rerender(<NewSubthread opened={box} sent />);
  const ready = stopOf(view.container);
  expect(ready.getAttribute("aria-disabled")).toBeNull();
  fireEvent.click(ready);
  await act(async () => {});
  expect(onStop).toHaveBeenCalledTimes(1);
});

test("a control that turns in place counts its second from the frame that shows it, not the render before", async () => {
  clock = 200_000;
  const onRelease = jest.fn();
  function Wheel() {
    const [holding, setHolding] = useState(false);
    const gate = useSwapPress(holding ? "release" : "take");
    return (
      <Button
        aria-label={holding ? "Hand back" : "Take control"}
        {...gate.button}
        onClick={() => gate.press(holding ? onRelease : () => setHolding(true))}
        type="button"
      >
        {holding ? "Hand back" : "Take control"}
      </Button>
    );
  }
  const view = render(<Wheel />);
  paint(200_016);
  fireEvent.click(stopOf(view.container, "Take control"));
  // The answer: Hand back is drawn at once, and the frame that shows it paints 40 ms later.
  await act(async () => {});
  const painted = clock + 40;
  paint(painted);

  clock = painted + 999;
  view.rerender(<Wheel />);
  fireEvent.click(stopOf(view.container, "Hand back"));
  await act(async () => {});
  expect(onRelease).not.toHaveBeenCalled();

  clock = painted + 1_001;
  view.rerender(<Wheel />);
  fireEvent.click(stopOf(view.container, "Hand back"));
  await act(async () => {});
  expect(onRelease).toHaveBeenCalledTimes(1);
});

test("the driver bar in the box's place after Send: Take over and Stop wait out the second", async () => {
  clock = 300_000;
  const onStop = jest.fn();
  const onTakeOver = jest.fn();
  const bar = () => (
    <DriverBar
      bot={{ name: "Sam", seed: null, finish: null }}
      onTakeOver={onTakeOver}
      stop={{ name: "Sam", pending: false, onStop }}
      waiting={{ kind: "none" }}
    />
  );
  const view = render(<NewSubthread opened={bar} sent={false} />);
  fireEvent.click(stopOf(view.container, "Send message"));
  clock = 300_450;
  view.rerender(<NewSubthread opened={bar} sent />);
  const painted = 300_470;
  paint(painted);

  const takeOver = view.container.querySelector<HTMLElement>(
    '[data-slot="driver-take-over"]',
  );
  const stop = stopOf(view.container, "Stop Sam");
  // at once: both read as not ready the moment they show.
  expect([
    takeOver?.getAttribute("aria-disabled"),
    stop.getAttribute("aria-disabled"),
  ]).toEqual(["true", "true"]);

  clock = painted + 999;
  view.rerender(<NewSubthread opened={bar} sent />);
  if (takeOver) fireEvent.click(takeOver);
  fireEvent.click(stopOf(view.container, "Stop Sam"));
  await act(async () => {});
  expect([onTakeOver.mock.calls.length, onStop.mock.calls.length]).toEqual([
    0, 0,
  ]);

  clock = painted + 1_001;
  view.rerender(<NewSubthread opened={bar} sent />);
  fireEvent.click(stopOf(view.container, "Stop Sam"));
  await act(async () => {});
  expect(onStop).toHaveBeenCalledTimes(1);
});

test("the Computer panel's spot: after Hand back, Take control and the Stop drawn beside it wait out the second", async () => {
  clock = 500_000;
  const onTake = jest.fn();
  const onStop = jest.fn();
  function Panel() {
    const [holding, setHolding] = useState(true);
    const primary = useSwapPress(holding ? "release" : "take", {
      place: PANEL_SPOT,
    });
    return (
      <>
        <Button
          aria-label={holding ? "Hand back" : "Take control"}
          {...primary.button}
          onClick={() =>
            primary.press(holding ? () => setHolding(false) : onTake)
          }
          type="button"
        >
          {holding ? "Hand back" : "Take control"}
        </Button>
        {holding ? null : (
          <Swap label="Stop the Bot" onPress={onStop} place={PANEL_SPOT} />
        )}
      </>
    );
  }
  const view = render(<Panel />);
  paint(500_016);
  fireEvent.click(stopOf(view.container, "Hand back"));
  // The answer: Take control, and Stop beside it, drawn at once; the frame that shows them paints 40 ms later.
  await act(async () => {});
  const painted = clock + 40;
  paint(painted);

  // at once: both read as not ready the moment they show.
  expect(
    ["Take control", "Stop the Bot"].map((name) =>
      stopOf(view.container, name).getAttribute("aria-disabled"),
    ),
  ).toEqual(["true", "true"]);
  clock = painted + 999;
  view.rerender(<Panel />);
  fireEvent.click(stopOf(view.container, "Take control"));
  fireEvent.click(stopOf(view.container, "Stop the Bot"));
  await act(async () => {});
  expect([onTake.mock.calls.length, onStop.mock.calls.length]).toEqual([0, 0]);

  clock = painted + 1_001;
  view.rerender(<Panel />);
  fireEvent.click(stopOf(view.container, "Take control"));
  await act(async () => {});
  expect(onTake).toHaveBeenCalledTimes(1);
});

test("a control elsewhere, drawn or turned right after Send, takes a press at once: only the send spot waits", async () => {
  clock = 400_000;
  const onPause = jest.fn();
  const onHandBack = jest.fn();
  // The side panel's Pause, drawn with the subthread's screen; the computer's wheel, in its own place, turning as well.
  const elsewhere = (wheel: string) => (
    <>
      <Swap label="Pause computer" onPress={onPause} />
      <Swap label={wheel} onPress={onHandBack} place="computer-wheel" />
    </>
  );
  const view = render(
    <>
      <NewSubthread opened={() => <StopBox onStop={() => {}} />} sent={false} />
      {elsewhere("Take control")}
    </>,
  );
  paint(400_016);
  fireEvent.click(stopOf(view.container, "Send message"));
  clock = 400_450;
  view.rerender(
    <>
      <NewSubthread opened={() => <StopBox onStop={() => {}} />} sent />
      {elsewhere("Hand back")}
      <Swap label="Open the menu" onPress={onPause} place="side-panel" />
    </>,
  );
  paint(400_470);

  // at once: the send spot's Stop waits; nothing outside it does.
  expect(
    ["Stop the Bot", "Pause computer", "Hand back", "Open the menu"].map(
      (name) => stopOf(view.container, name).getAttribute("aria-disabled"),
    ),
  ).toEqual(["true", null, null, null]);
  fireEvent.click(stopOf(view.container, "Pause computer"));
  fireEvent.click(stopOf(view.container, "Hand back"));
  await act(async () => {});
  expect([onPause.mock.calls.length, onHandBack.mock.calls.length]).toEqual([
    1, 1,
  ]);
});
