import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { Streamdown } from "streamdown";
import { artifactOfLink } from "@/lib/artifacts/artifact-links";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { markdownComponents } from "@/lib/markdown";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";
import { desktopPageScripts } from "../../desktop/src/windowPageScripts";
import { TAURI_OPENER_VERSION } from "../../desktop/src/tauriOpenerScript";

/**
 * A Bot's link to the person's own artifact opens the artifact in the app, where they are signed
 * in, and never goes to the system browser, where they are not (Heidi, OpenBot Desktop 1.2.12: the
 * link opened Chrome on the sharing wall, and its Sign in on a raw error).
 *
 * The window is OpenBot Desktop's: the app at 127.0.0.1:3010, its artifacts host at 127.0.0.1:3011,
 * and the Tauri opener plugin's own script listening for clicks, as it does on every page there.
 */

const APP = "http://127.0.0.1:3010";
const ARTIFACTS = "http://127.0.0.1:3011";
/** The artifact in Heidi's report, by the id its link named. */
const HEIDIS_ARTIFACT = "9ZcusAQXh1O5TAE11sM24w";

/**
 * What left the window for the system browser: asked of the opener (`plugin:opener|open_url`), or
 * handed to the window's guard as a navigation, which opens a site outside OpenBot there.
 */
const opened: string[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: `${APP}/` });
  const page = window as unknown as {
    __TAURI_INTERNALS__: unknown;
    __openbotNavigate: (to: string) => void;
  };
  page.__TAURI_INTERNALS__ = {
    invoke: (command: string, args: { url?: URL }) => {
      if (command === "plugin:opener|open_url") opened.push(String(args.url));
      return Promise.resolve();
    },
  };
  page.__openbotNavigate = (to) => opened.push(to);
  // The window's own scripts, as it runs them on the page (desktop/src/windowPageScripts.ts).
  for (const script of desktopPageScripts({ connected: false }))
    new Function(script)();
});
// Before each test, since every file starts with the app's query client empty (tests/preload.ts).
beforeEach(() => {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    artifactsOrigin: ARTIFACTS,
  } as DeploymentCapabilities);
});
afterEach(() => {
  cleanup();
  opened.length = 0;
});
afterAll(async () => {
  queryClient.removeQueries({ queryKey: deploymentKeys.capabilities() });
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function Where() {
  const where = useRouterState({
    select: (state) => `${state.location.pathname}${state.location.searchStr}`,
  });
  return <output aria-label="where">{where}</output>;
}

/** The app's screens by their own route ids: a conversation (with the panel) and the Bots page. */
function draw(markdown: string, at: string) {
  const message = () => (
    <Streamdown components={markdownComponents}>{markdown}</Streamdown>
  );
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <Outlet />
        <Where />
      </>
    ),
  });
  const authed = createRoute({
    getParentRoute: () => rootRoute,
    id: "_authed",
  });
  const app = createRoute({ getParentRoute: () => authed, id: "_app" });
  const routeTree = rootRoute.addChildren([
    authed.addChildren([
      app.addChildren([
        createRoute({
          getParentRoute: () => app,
          path: "channel/$channelId",
          validateSearch: (search: Record<string, unknown>) => search,
          component: message,
        }),
        createRoute({
          getParentRoute: () => app,
          path: "bots",
          component: message,
        }),
        createRoute({
          getParentRoute: () => app,
          path: "artifacts/$artifactId",
          validateSearch: (search: Record<string, unknown>) => search,
          component: () => <p>the artifact's page</p>,
        }),
      ]),
    ]),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the vendored opener script is the one OpenBot Desktop pins", () => {
  const lock = readFileSync(
    join(import.meta.dir, "../../desktop/src-tauri/Cargo.lock"),
    "utf8",
  );
  const pinned = /name = "tauri-plugin-opener"\nversion = "([^"]+)"/.exec(
    lock,
  )?.[1];
  // A new version: copy its src/init-iife.js into desktop/src/tauriOpenerScript.ts and say so here.
  expect(pinned).toBe(TAURI_OPENER_VERSION);
});

test("an artifact's link is read as that artifact, and nothing else is", () => {
  const places = { artifactsOrigin: ARTIFACTS, appOrigin: APP };
  expect(artifactOfLink(`${ARTIFACTS}/${HEIDIS_ARTIFACT}`, places)).toEqual({
    id: HEIDIS_ARTIFACT,
  });
  expect(artifactOfLink(`${ARTIFACTS}/${HEIDIS_ARTIFACT}/v/3`, places)).toEqual(
    { id: HEIDIS_ARTIFACT, version: 3 },
  );
  expect(
    artifactOfLink(`https://artifacts.open.bot/${HEIDIS_ARTIFACT}`, {
      artifactsOrigin: "https://artifacts.open.bot",
      appOrigin: "https://my.open.bot",
    }),
  ).toEqual({ id: HEIDIS_ARTIFACT });
  // The app's own form, where there is no artifacts host.
  expect(
    artifactOfLink(`${APP}/?artifact=${HEIDIS_ARTIFACT}`, {
      appOrigin: APP,
    }),
  ).toEqual({ id: HEIDIS_ARTIFACT });
  for (const other of [
    `${ARTIFACTS}/${HEIDIS_ARTIFACT}/content`,
    `${ARTIFACTS}/${HEIDIS_ARTIFACT}/v/0`,
    `${ARTIFACTS}/api/auth/artifacts-host/start?to=/${HEIDIS_ARTIFACT}`,
    `${ARTIFACTS}/short`,
    `http://127.0.0.1:3012/${HEIDIS_ARTIFACT}`,
    `https://example.com/${HEIDIS_ARTIFACT}`,
    `${APP}/channel/${HEIDIS_ARTIFACT}`,
    "mailto:someone@example.com",
  ])
    expect(artifactOfLink(other, places)).toBeNull();
});

test("in OpenBot Desktop, a Bot's link to its artifact opens it beside the conversation, not in the browser", async () => {
  const view = draw(
    `I've updated the [triage proposal](${ARTIFACTS}/${HEIDIS_ARTIFACT}).`,
    "/channel/c-1",
  );
  const link = await view.findByRole("link", { name: "triage proposal" });
  // Still the artifact's own address, so Copy link and a pasted link go where they always went.
  expect(link.getAttribute("href")).toBe(`${ARTIFACTS}/${HEIDIS_ARTIFACT}`);
  fireEvent.click(link);
  await view.findByText(`/channel/c-1?artifact=${HEIDIS_ARTIFACT}`);
  expect(opened).toEqual([]);
});

test("the app's own link to an artifact, where there is no artifacts host, opens it beside the conversation too", async () => {
  const view = draw(
    `It's [here](/?artifact=${HEIDIS_ARTIFACT}&artifactVersion=2).`,
    "/channel/c-1",
  );
  fireEvent.click(await view.findByRole("link", { name: "here" }));
  await view.findByText(
    `/channel/c-1?artifact=${HEIDIS_ARTIFACT}&artifactVersion=2`,
  );
  expect(opened).toEqual([]);
});

test("on a screen with no panel, the artifact opens on its own page", async () => {
  const view = draw(`See [v3](${ARTIFACTS}/${HEIDIS_ARTIFACT}/v/3).`, "/bots");
  fireEvent.click(await view.findByRole("link", { name: "v3" }));
  await view.findByText("the artifact's page");
  expect(view.getByLabelText("where").textContent).toBe(
    `/artifacts/${HEIDIS_ARTIFACT}?version=3`,
  );
  expect(opened).toEqual([]);
});

test("a ctrl-click on it, and a link to anywhere else, still go to the browser", async () => {
  const view = draw(
    `The [proposal](${ARTIFACTS}/${HEIDIS_ARTIFACT}) and [the docs](https://example.com/docs).`,
    "/channel/c-1",
  );
  fireEvent.click(await view.findByRole("link", { name: "proposal" }), {
    ctrlKey: true,
  });
  fireEvent.click(view.getByRole("link", { name: "the docs" }));
  expect(opened).toEqual([
    `${ARTIFACTS}/${HEIDIS_ARTIFACT}`,
    "https://example.com/docs",
  ]);
  expect(view.getByLabelText("where").textContent).toBe("/channel/c-1");
});
