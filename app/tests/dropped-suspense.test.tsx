import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { lazyRouteComponent } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { Suspense, useState } from "react";
import { takeDroppedSuspense } from "./dropped-suspense";
import { settleReactWork } from "./settle-react-work";

/**
 * The guard against React dropping a render that suspended inside `act` (./dropped-suspense.ts),
 * asserted rather than assumed: the pattern that made the computer panel's test flaky is planted, and
 * must be noted with this file's line; the two ways of waiting that keep the render must note nothing.
 *
 * The view is loaded as the side panel's are (TanStack Router's `lazyRouteComponent`, lazy-view.ts),
 * behind a gate the test opens, so whether it is still loading at the press is the test's choice and
 * never the machine's speed.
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

/** A button that opens a view loaded on demand, and the gate that lets the view's code arrive. */
function openerOfALoadingView() {
  let arrive: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    arrive = resolve;
  });
  const View = lazyRouteComponent(
    () => gate.then(() => ({ View: () => <p>The view's body</p> })),
    "View",
  );
  function Opener() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)} type="button">
          Open the view
        </button>
        {open ? (
          <Suspense fallback={null}>
            <View />
          </Suspense>
        ) : null}
      </>
    );
  }
  return { arrive, View, Opener };
}

test("a press that opens a view still loading, in act, is noted as dropped work, at the test's line", async () => {
  const { arrive, Opener } = openerOfALoadingView();
  const view = render(<Opener />);
  fireEvent.click(view.getByRole("button", { name: "Open the view" }));
  arrive();
  await settleReactWork();

  const dropped = takeDroppedSuspense();
  expect(
    dropped.some((line) => line.includes("dropped-suspense.test.tsx")),
  ).toBe(true);
});

test("the view loaded before the press: nothing is dropped, and its body draws", async () => {
  const { arrive, View, Opener } = openerOfALoadingView();
  const view = render(<Opener />);
  arrive();
  await act(async () => {
    await View.preload?.();
  });
  fireEvent.click(view.getByRole("button", { name: "Open the view" }));

  await view.findByText("The view's body");
  expect(takeDroppedSuspense()).toEqual([]);
});

test("the press made an awaited async act, the view arriving after it: nothing is dropped, and its body draws", async () => {
  const { arrive, Opener } = openerOfALoadingView();
  const view = render(<Opener />);
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: "Open the view" }));
  });
  arrive();

  await view.findByText("The view's body");
  expect(takeDroppedSuspense()).toEqual([]);
});
