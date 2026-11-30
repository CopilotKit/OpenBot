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
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { DesktopUpdateDialog } from "@/components/desktop/update-dialog";
import {
  type DesktopAppUpdate,
  type DesktopAppUpdateCheck,
  desktopKeys,
} from "@/lib/desktop/queries";
import {
  checkForDesktopUpdate,
  closeUpdateDialog,
  forgetCheckedUpdate,
} from "@/lib/desktop/update-dialog";
import { queryClient } from "@/query-client";

type NativeOffer = DesktopAppUpdate & { availableVersion?: string | null };
let offer: NativeOffer;
let checked: DesktopAppUpdateCheck;
beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010/" }));
beforeEach(() => {
  offer = {
    version: "1.3.0",
    current: "1.2.0",
    installing: null,
    updatesItself: true,
  };
  checked = { found: "available", version: "1.3.0", current: "1.2.0" };
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async (command: string) =>
      command.endsWith("|update_offer")
        ? offer
        : command.endsWith("|check_update")
          ? checked
          : null,
    transformCallback: () => 0,
  };
});
afterEach(async () => {
  cleanup();
  await act(async () => {
    closeUpdateDialog();
    forgetCheckedUpdate();
    queryClient.clear();
  });
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 40));
  await GlobalRegistrator.unregister();
});
async function open() {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <DesktopUpdateDialog />
    </QueryClientProvider>,
  );
  await act(async () => {
    await checkForDesktopUpdate();
  });
  return view;
}
async function refresh() {
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: desktopKeys.appUpdate });
  });
}

test("a fresh legacy null retires a previously displayed native release", async () => {
  const view = await open();
  await view.findByRole("button", { name: "Update now" });
  offer = { ...offer, version: null };
  await refresh();
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Update now" })).toBeNull(),
  );
  expect(view.getByRole("status").textContent).toContain("is up to date");
});
test("a dismissed explicit offer retires when native availability is withdrawn", async () => {
  offer = { ...offer, version: null, availableVersion: "1.3.0" };
  const view = await open();
  await view.findByRole("button", { name: "Update now" });
  offer = { ...offer, availableVersion: null };
  await refresh();
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Update now" })).toBeNull(),
  );
  expect(view.queryByText("OpenBot 1.3.0")).toBeNull();
});
test("a new release without notes never inherits a checked release's notes", async () => {
  offer = { ...offer, notes: "Release A only" };
  checked = { ...checked, notes: "Release A only" } as DesktopAppUpdateCheck;
  const view = await open();
  await view.findByText("Release A only");
  offer = { ...offer, version: "1.4.0", notes: undefined };
  await refresh();
  await view.findByText("OpenBot 1.4.0");
  expect(view.queryByText("Release A only")).toBeNull();
  expect(view.queryByText("Release notes")).toBeNull();
});
for (const legacy of [false, true]) {
  test(`a manually checked dismissed release keeps its readiness (${legacy ? "legacy" : "current"} shell)`, async () => {
    offer = {
      ...offer,
      version: null,
      ready: null,
      ...(legacy ? {} : { availableVersion: "1.3.0" }),
    };
    checked = {
      found: "available",
      version: "1.3.0",
      current: "1.2.0",
      ready: { state: "ready" },
    };
    const view = await open();
    expect((await view.findByRole("status")).textContent).toContain(
      "ready to install",
    );
    expect(view.getByRole("button", { name: "Update now" })).toBeTruthy();
  });
}
