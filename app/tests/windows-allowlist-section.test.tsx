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
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WindowsAllowlistSection } from "@/components/admin/controls/computer-sections";
import { getGetWindowsComputerResponseMock } from "@/lib/api/generated/windows-computer/windows-computer.msw";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { overviewResponse, SETTINGS_PATH } from "./admin-settings-api";
import { settleReactWork } from "./settle-react-work";

/*
 * Admin, Computers: the programs Bots may use on Windows computers.
 *
 * Off, OpenBot sends no list and each Windows computer keeps the one it was installed with. On, the
 * list here replaces every computer's own, even when empty. Where Windows computers aren't on (the
 * person's Windows computer answers 404) the section isn't drawn. The server is faked at the fetch
 * boundary with the API's own answers.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const WINDOWS_COMPUTER_PATH = "/api/v2/organizations/default/windows-computer";

let allowlist: { enabled: boolean; apps: string[] };
let windowsOn: boolean;
const writes: unknown[] = [];

function serving() {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split("?")[0];
    if ((init?.method ?? "GET") === "PATCH" && path === SETTINGS_PATH) {
      const body = JSON.parse(String(init?.body)) as {
        windowsAllowlist: typeof allowlist;
      };
      writes.push(body);
      allowlist = body.windowsAllowlist;
      return Response.json({});
    }
    if (path === WINDOWS_COMPUTER_PATH)
      return windowsOn
        ? Response.json(getGetWindowsComputerResponseMock())
        : Response.json({ error: "not found" }, { status: 404 });
    const overview = overviewResponse(path, {
      settings: { windowsAllowlist: allowlist },
    });
    if (overview) return overview;
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  allowlist = { enabled: false, apps: [] };
  windowsOn = true;
  queryClient.clear();
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  serving();
});

async function draw() {
  const router = createRouter({
    routeTree: createRootRoute({ component: WindowsAllowlistSection }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const HEADING = "Programs Bots may use on Windows computers";

test("hidden where Windows computers are off", async () => {
  windowsOn = false;
  const view = await draw();
  await waitFor(() =>
    expect(
      queryClient.getQueryState(["windows-computer", "current"])?.status,
    ).toBe("success"),
  );
  await settleReactWork();
  expect(view.queryByRole("heading", { name: HEADING })).toBeNull();
  expect(view.queryByRole("switch")).toBeNull();
});

test("off, says each computer keeps its own list", async () => {
  const view = await draw();
  expect(await view.findByRole("heading", { name: HEADING })).toBeTruthy();
  const toggle = view.getByRole("switch", { name: HEADING });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(
    view.getByText(
      "Off: each Windows computer keeps the programs it was installed with.",
    ),
  ).toBeTruthy();
});

test("turning it on saves an empty list", async () => {
  const view = await draw();
  fireEvent.click(await view.findByRole("switch", { name: HEADING }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    windowsAllowlist: { enabled: true, apps: [] },
  });
  expect(
    await view.findByText("Bots can't use any program until you add one."),
  ).toBeTruthy();
});

test("adding a program lower-cases it and refuses a path", async () => {
  allowlist = { enabled: true, apps: [] };
  serving();
  const view = await draw();
  const user = userEvent.setup({ document });
  const field = await view.findByLabelText("Program");

  await user.type(field, "C:\\x\\a.exe");
  await user.click(view.getByRole("button", { name: "Add" }));
  expect(
    await view.findByText(
      "Enter the program's file name, like notepad.exe, without a folder.",
    ),
  ).toBeTruthy();
  expect(writes).toHaveLength(0);

  await user.clear(field);
  await user.type(field, "Notepad.EXE");
  await user.click(view.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    windowsAllowlist: { enabled: true, apps: ["notepad.exe"] },
  });
  expect(await view.findByText("notepad.exe")).toBeTruthy();
});

test("a program whose name has characters beyond letters and digits can be added", async () => {
  allowlist = { enabled: true, apps: [] };
  serving();
  const view = await draw();
  const user = userEvent.setup({ document });
  await user.type(await view.findByLabelText("Program"), "Notepad++.EXE");
  await user.click(view.getByRole("button", { name: "Add" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    windowsAllowlist: { enabled: true, apps: ["notepad++.exe"] },
  });
});
