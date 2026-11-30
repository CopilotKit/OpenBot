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
import { UpdateChannelForm } from "@/components/settings/update-channel-page";
import type { DesktopUpdateSettings } from "@openbot/shared/desktop-updates";
import { queryClient } from "@/query-client";

let calls: { command: string; args?: Record<string, unknown> }[];
const settings: DesktopUpdateSettings = {
  channel: "stable",
  availableChannels: ["stable", "nightly", "dev"],
  previewEligible: true,
  updatesItself: true,
};
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010/" }));
beforeEach(() => {
  calls = [];
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async (command: string, args?: Record<string, unknown>) => {
      calls.push({ command, args });
      return { ...settings, channel: args?.channel ?? "stable" };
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
  await new Promise((r) => setTimeout(r, 30));
  await GlobalRegistrator.unregister();
});
function form(value = settings) {
  return render(
    <QueryClientProvider client={queryClient}>
      <UpdateChannelForm settings={value} />
    </QueryClientProvider>,
  );
}
for (const channel of ["Dev", "Nightly"]) {
  test(`${channel} requires a second explicit confirmation before native mutation`, async () => {
    const view = form();
    fireEvent.click(
      view.getByRole("radio", { name: new RegExp(`^${channel}`) }),
    );
    fireEvent.click(
      view.getByRole("button", { name: `Enable ${channel} updates` }),
    );
    const dialog = await view.findByRole("alertdialog");
    expect(dialog.textContent).toContain("extremely unstable");
    expect(dialog.textContent).toContain("may never ship");
    expect(dialog.textContent).toContain("prevent OpenBot from starting");
    expect(calls).toHaveLength(0);
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("Stay on Stable"),
    );
    fireEvent.click(
      view.getByRole("button", { name: `I understand, enable ${channel}` }),
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toEqual({
      command: "plugin:openbot-desktop|set_update_channel",
      args: { channel: channel.toLowerCase(), acknowledgedPreviewRisk: true },
    });
  });
  test(`${channel} cancel does not change the native channel`, async () => {
    const view = form();
    fireEvent.click(
      view.getByRole("radio", { name: new RegExp(`^${channel}`) }),
    );
    fireEvent.click(
      view.getByRole("button", { name: `Enable ${channel} updates` }),
    );
    await view.findByRole("alertdialog");
    fireEvent.click(view.getByRole("button", { name: "Stay on Stable" }));
    await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
    expect(calls).toHaveLength(0);
  });
}
test("a page cannot expose preview channels without native eligibility", () => {
  const view = form({ ...settings, previewEligible: false });
  expect(view.queryByRole("radio")).toBeNull();
  expect(view.queryByRole("button", { name: /Enable/ })).toBeNull();
  expect(calls).toHaveLength(0);
});
test("only channels allowed by native policy are selectable", () => {
  const view = form({ ...settings, availableChannels: ["stable", "nightly"] });
  expect(view.getByRole("radio", { name: /^Nightly/ })).toBeTruthy();
  expect(view.queryByRole("radio", { name: /^Dev/ })).toBeNull();
});

test("Escape cancels preview confirmation without a native write", async () => {
  const view = form();
  fireEvent.click(view.getByRole("radio", { name: /^Dev/ }));
  fireEvent.click(view.getByRole("button", { name: "Enable Dev updates" }));
  await view.findByRole("alertdialog");
  fireEvent.keyDown(document.activeElement ?? document.body, {
    key: "Escape",
    code: "Escape",
  });
  await waitFor(() => expect(view.queryByRole("alertdialog")).toBeNull());
  expect(calls).toHaveLength(0);
});
