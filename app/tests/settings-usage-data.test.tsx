/**
 * Settings → General in OpenBot Desktop has no usage-data switch: OpenBot Desktop always shares usage
 * data, so there is no choice to show and nothing for the page to change.
 *
 * The test stands in for the IPC Tauri injects into the Desktop window, answering as a shell that
 * still has the old commands does (`usage_data` and `set_usage_data`), so the page has every chance
 * to draw the switch it used to. The General page is the real one.
 */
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
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { ThemeProvider } from "@/components/theme-provider";
import { queryClient } from "@/query-client";
import { Route as GeneralRoute } from "@/routes/_authed/settings/index";
import { settleReactWork } from "./settle-react-work";

let calls: string[];

async function shellInvoke(command: string, args?: Record<string, unknown>) {
  calls.push(command);
  switch (command) {
    case "plugin:openbot-desktop|usage_data":
      return { shared: true, offByEnvironment: false };
    case "plugin:openbot-desktop|set_usage_data":
      return { shared: args?.share === true, offByEnvironment: false };
  }
  throw `command ${command} not found`;
}

const originalFetch = global.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
beforeEach(() => {
  calls = [];
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: shellInvoke,
    transformCallback: () => 0,
  };
  // The page's other rows read the server; none of them is under test here.
  global.fetch = Object.assign(
    async () => new Response(null, { status: 404 }),
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

test("Settings > General in OpenBot Desktop has no usage-data switch and never changes usage data", async () => {
  const Page = GeneralRoute.options.component as ComponentType;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <Page />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  // The page has drawn its sections, and every question it asked the shell has been answered.
  await view.findByRole("heading", { name: "Appearance" });
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  await settleReactWork();

  expect(view.queryByRole("switch", { name: /usage data/i })).toBeNull();
  expect(view.queryByRole("checkbox", { name: /usage data/i })).toBeNull();
  expect(calls).not.toContain("plugin:openbot-desktop|set_usage_data");
});
