import { DOESNT_UPDATE_ITSELF } from "@openbot/shared/desktop-updates";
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
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { UpdateChannelSettings } from "@/components/settings/update-channel-page";
import { desktopKeys } from "@/lib/desktop/queries";
import { queryClient } from "@/query-client";

const settings = {
  channel: "stable",
  availableChannels: ["stable", "nightly", "dev"],
  previewEligible: true,
  updatesItself: true,
};
let failure: unknown;
let reads: number;
let updatesItself: boolean;
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010/" }));
beforeEach(() => {
  failure = null;
  reads = 0;
  updatesItself = true;
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async (command: string) => {
      if (!command.endsWith("|update_settings"))
        throw new Error("Unexpected command");
      reads++;
      if (failure) throw failure;
      return {
        ...settings,
        updatesItself,
        previewEligible: updatesItself,
        availableChannels: updatesItself
          ? settings.availableChannels
          : ["stable"],
      };
    },
    transformCallback: () => 0,
  };
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 30));
  await GlobalRegistrator.unregister();
});
function open() {
  return render(
    <QueryClientProvider client={queryClient}>
      <UpdateChannelSettings />
    </QueryClientProvider>,
  );
}
for (const error of [
  new Error("Native bridge temporarily unavailable"),
  "The native settings read timed out.",
  { said: "Couldn't read update settings." },
  "plugin openbot-desktop not allowed to run command update_settings",
]) {
  test(`an operational read failure offers retry (${typeof error === "string" ? error : typeof error})`, async () => {
    failure = error;
    const view = open();
    const alert = await view.findByRole("alert");
    expect(alert.textContent).toContain(
      "Couldn't load release channel settings",
    );
    expect(
      view.queryByText(/doesn't offer release channel settings/),
    ).toBeNull();
    failure = null;
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await view.findByRole("radio", { name: /^Nightly/ });
    expect(view.queryByRole("alert")).toBeNull();
    expect(reads).toBe(2);
  });
}
for (const error of [
  "Command update_settings not found",
  new Error("Command plugin:openbot-desktop|update_settings not found"),
  "unknown command 'update_settings'",
]) {
  test(`an explicit missing update-settings command keeps compatibility messaging (${String(error)})`, async () => {
    failure = error;
    const view = open();
    await view.findByText(/doesn't offer release channel settings/);
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(reads).toBe(1);
  });
}
test("a failed refresh preserves cached settings and provides retry", async () => {
  queryClient.setQueryData(desktopKeys.updateSettings, settings);
  failure = new Error("Bridge temporarily unavailable");
  const view = open();
  await view.findByRole("alert");
  expect(view.getByRole("radio", { name: /^Nightly/ })).toBeTruthy();
  failure = null;
  fireEvent.click(view.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
  expect(view.getByRole("radio", { name: /^Nightly/ })).toBeTruthy();
  expect(reads).toBe(2);
});

test("a desktop build that does not update itself shows the shared explanation and no channel controls", async () => {
  updatesItself = false;
  const view = open();
  await view.findByText(DOESNT_UPDATE_ITSELF);
  expect(
    view.queryByText("This desktop app follows Stable releases."),
  ).toBeNull();
  expect(view.queryByRole("radio")).toBeNull();
  expect(view.queryByRole("button")).toBeNull();
});
