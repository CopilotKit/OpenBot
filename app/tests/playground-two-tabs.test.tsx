import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { componentKeys } from "@/lib/components/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { Route as PlaygroundRoute } from "@/routes/_authed/admin/components/new";
import {
  COMPONENTS_PATH,
  componentBody,
  componentPath,
} from "./components-api";
import { real, routeTreeWith } from "./real-route-ids";
import { settleReactWork } from "./settle-react-work";

/*
 * Admin, Playground: a component open in two tabs. The other tab saves new HTML; this tab reads the
 * list again, as it does when the admin comes back to it, and only renames the component. The
 * editor used to copy the component once when it was opened, and Save sent the whole draft, so the
 * rename put the old HTML back with no warning. Untouched, the HTML follows what is stored, and the
 * save sends the title alone.
 *
 * The server is faked at the fetch boundary, and applies a change as the real one does
 * (component-operations.ts, `updateDraft`): only the parts sent change.
 */

/** The Response a real `fetch` returns, read before happy-dom is registered. */
const NativeResponse = globalThis.Response;

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const NAME = "custom_weather";
const DRAFT_PATH = `${componentPath(NAME)}/draft`;

type Source = {
  html: string;
  css: string;
  jsFunctions: string;
  argumentSchema: Record<string, unknown>;
  sampleArguments: Record<string, unknown>;
};
type Stored = { title: string; description: string; source: Source };

let stored: Stored;
let writes: { method: string; body: Record<string, unknown> }[];
const originalFetch = global.fetch;

beforeEach(() => {
  writes = [];
  stored = {
    title: "Weather",
    description: "Shows the weather.",
    source: {
      html: "<p>old</p>",
      css: "",
      jsFunctions: "",
      argumentSchema: { type: "object" },
      sampleArguments: {},
    },
  };
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1");
      const method = init?.method ?? "GET";
      if (url.pathname === DRAFT_PATH && method !== "GET") {
        const body = JSON.parse(String(init?.body)) as Partial<Stored>;
        writes.push({ method, body });
        // PUT replaces the whole draft; PATCH changes only the parts it names.
        stored =
          method === "PUT"
            ? (body as Stored)
            : {
                title: body.title ?? stored.title,
                description: body.description ?? stored.description,
                source: body.source ?? stored.source,
              };
        return NativeResponse.json(body);
      }
      if (url.pathname === COMPONENTS_PATH && method === "GET")
        return NativeResponse.json({
          components: [
            componentBody({
              name: NAME,
              title: stored.title,
              kind: "playground",
              published: false,
              draftDescription: stored.description,
              draftSource: stored.source,
            }),
          ],
          nextCursor: null,
        });
      return NativeResponse.json({ detail: "Not here." }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
  queryClient.clear();
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    partialComponentDraftChanges: true,
  });
});

afterEach(() => {
  global.fetch = originalFetch;
});

async function draw() {
  const routeTree = routeTreeWith(createRootRoute(), [real(PlaygroundRoute)]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({
      initialEntries: [PlaygroundRoute.fullPath],
    }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("renaming in a second tab keeps the HTML another tab saved since", async () => {
  const view = await draw();
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("button", { name: "Open" }));
  const html = view.getByLabelText("HTML") as HTMLTextAreaElement;
  await waitFor(() => expect(html.value).toBe("<p>old</p>"));

  // The other tab saves new HTML, through the same server.
  await fetch(DRAFT_PATH, {
    method: "PATCH",
    body: JSON.stringify({ source: { ...stored.source, html: "<p>new</p>" } }),
  });
  // This tab reads the list again.
  await act(() =>
    queryClient.invalidateQueries({ queryKey: componentKeys.all }),
  );
  await waitFor(() => expect(html.value).toBe("<p>new</p>"));

  const title = view.getByLabelText("Title") as HTMLInputElement;
  await user.clear(title);
  await user.type(title, "Weather today");
  await user.click(view.getByRole("button", { name: "Save draft" }));
  await view.findByRole("status");

  // This tab sent the title alone, so the HTML stays the one the other tab saved.
  expect(writes.map(({ method, body }) => ({ method, body }))).toEqual([
    {
      method: "PATCH",
      body: { source: { ...stored.source, html: "<p>new</p>" } },
    },
    { method: "PATCH", body: { title: "Weather today" } },
  ]);
  expect(stored.title).toBe("Weather today");
  expect(stored.source.html).toBe("<p>new</p>");
});

test("a new component is saved whole, then changed in part", async () => {
  const view = await draw();
  const user = userEvent.setup({ document });
  await user.type(await view.findByLabelText("Name"), "weather");
  await user.type(view.getByLabelText("Title"), "Weather");
  await user.click(view.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.method).toBe("PUT");

  await user.type(
    view.getByLabelText("What the model is told about it"),
    "Shows the weather.",
  );
  await user.click(view.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]).toEqual({
    method: "PATCH",
    body: { description: "Shows the weather." },
  });
});
