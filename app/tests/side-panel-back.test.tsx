import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  within,
} from "@testing-library/react";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * The side panel's own Back, through the real provider: a panel opened from inside another shows
 * Back (named "Back", its tooltip naming where it goes), and Back draws the panel it came from again
 * with its scroll and the control that had focus as they were left. Closing forgets the way back and
 * puts focus on the control that opened the first panel.
 */

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

// Bot settings, and a page of it (`view`).
const place = (screen: string | null) => ({
  name: "bot-settings" as const,
  view: screen ? { screen } : null,
  chat: null,
  bot: null,
});

function Settings() {
  const panel = useSidePanel();
  return (
    <div>
      {Array.from({ length: 30 }, (_, index) => `Line ${index}`).map((line) => (
        <p key={line}>{line}</p>
      ))}
      <button
        id="open-skills"
        onClick={() => panel.open(place("skills"), "Skills", <Skills />)}
        type="button"
      >
        Skills
      </button>
    </div>
  );
}

function Skills() {
  return <p>Every skill</p>;
}

function Opener() {
  const panel = useSidePanel();
  return (
    <button
      onClick={() =>
        panel.open(place(null), "Bot settings", <Settings />, {
          actions: (
            <button aria-pressed="false" type="button">
              Pin
            </button>
          ),
        })
      }
      type="button"
    >
      Open settings
    </button>
  );
}

function draw() {
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <Opener />
          <SidePanelHost />
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("Back reopens the panel it came from where it was left; closing returns focus to the opener", async () => {
  const view = draw();
  const opener = await view.findByRole("button", { name: "Open settings" });
  opener.focus();
  fireEvent.click(opener);

  const panel = await view.findByRole("complementary", {
    name: "Bot settings",
  });
  // The first panel has nowhere to go back to.
  expect(within(panel).queryByRole("button", { name: "Back" })).toBeNull();
  // Its own action sits in the head, just before Close.
  const pin = within(panel).getByRole("button", { name: "Pin" });
  expect(pin.nextElementSibling?.getAttribute("aria-label")).toBe(
    "Close panel",
  );
  const body = panel.querySelector<HTMLElement>("#side-panel-body");
  if (!body) throw new Error("no body");
  body.scrollTop = 240;
  const skills = within(panel).getByRole("button", { name: "Skills" });
  skills.focus();
  fireEvent.click(skills);

  const next = await view.findByRole("complementary", { name: "Skills" });
  // A panel without actions has none of the last one's.
  expect(within(next).queryByRole("button", { name: "Pin" })).toBeNull();
  const back = within(next).getByRole("button", { name: "Back" });
  expect(back.hasAttribute("data-panel-back")).toBe(true);
  fireEvent.click(back);

  const again = await view.findByRole("complementary", {
    name: "Bot settings",
  });
  expect(again.querySelector<HTMLElement>("#side-panel-body")?.scrollTop).toBe(
    240,
  );
  expect(document.activeElement?.id).toBe("open-skills");
  // Its action comes back with it.
  expect(within(again).getByRole("button", { name: "Pin" })).toBeTruthy();
  // Back to the first panel: nowhere further to go.
  expect(within(again).queryByRole("button", { name: "Back" })).toBeNull();

  fireEvent.click(within(again).getByRole("button", { name: "Close panel" }));
  expect(view.queryByRole("complementary")).toBeNull();
  await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
  expect(document.activeElement).toBe(opener);
});
