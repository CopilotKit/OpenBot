/**
 * The way back to the earlier OpenBot (`EarlierVersion.tsx`), on each screen that offers it. The
 * shell's commands are the stand-in; the screens are the real ones.
 */
import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

type Invoke = (command: string) => unknown;
let answer: Invoke = () => null;
const calls: string[] = [];
mock.module("@tauri-apps/api/core", () => ({
  invoke: async (command: string) => {
    calls.push(command);
    return answer(command);
  },
}));
mock.module("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
// The real marks need Vite's glob (`marks.ts`), which a bun test has not.
mock.module("./Mark", () => ({
  Mark: ({ name }: { name: string }) => <span>{name}</span>,
  ButtonMark: () => null,
  MarkImage: ({ name }: { name: string }) => <span>{name}</span>,
}));

process.env.VITE_OPENBOT_NATIVE = "true";
const { Scv1Carry, Scv1MoveRun } = await import("./Scv1Move");
const { WindowsBlocker } = await import("./WindowsBlocker");
const { NativeEvaluationAccount } = await import("./NativeEvaluationAccount");

afterEach(() => {
  cleanup();
  calls.length = 0;
});

const USE_EARLIER = { name: "Use the earlier version" };
const STILL_HERE =
  "Your earlier OpenBot is still on this computer. You can go back to it and update later.";

const blocked = (
  blocker: Parameters<typeof WindowsBlocker>[0]["blocker"],
  regular = false,
) => (
  <WindowsBlocker
    blocker={blocker}
    instruction="Turn it on."
    onRestartNeeded={() => {}}
    beforePromptMs={5}
    regular={regular}
  />
);

/** Each screen that offers the way back, and what of it says the screen is up. */
const SCREENS = {
  "a move that failed": {
    screen: <Scv1MoveRun root="/o" starting={[]} onDone={() => {}} />,
    up: "Retry",
  },
  "a license or AI sign-in that couldn't be brought over": {
    screen: <Scv1Carry root="/o" onDone={() => {}} />,
    up: "Retry",
  },
  "Windows' prompt said no to": {
    screen: blocked("hypervisor-platform-disabled"),
    up: "Try again",
  },
  "virtualization off": {
    screen: blocked("virtualization-disabled"),
    up: "Turn on virtualization",
  },
  "a macOS too old": {
    screen: blocked("macos-too-old"),
    up: "OpenBot needs macOS 15",
  },
  "this computer couldn't be prepared": {
    screen: (
      <NativeEvaluationAccount
        root="/o"
        preparation="failed"
        failure={{ said: "There isn't enough room." }}
        onRetry={() => {}}
        onContinue={() => {}}
        legacy={null}
      />
    ),
    up: "Try again",
  },
};

const shell =
  (canGoBack: boolean, use: () => unknown = () => null): Invoke =>
  (command) => {
    if (command === "scv1_can_go_back") return canGoBack;
    if (command === "scv1_use_earlier") return use();
    if (command === "scv1_move_run" || command === "scv1_move_carry")
      throw { said: "The move failed." };
    if (command === "windows_fix") return "declined";
    if (command === "native_operator_license_status")
      throw { said: "OpenBot isn't prepared yet." };
    return null;
  };

for (const [name, { screen, up }] of Object.entries(SCREENS)) {
  test(`${name}: the earlier version is offered when it can be used, and only then`, async () => {
    answer = shell(false);
    const without = render(screen);
    await without.findByText(up);
    await waitFor(() => expect(calls).toContain("scv1_can_go_back"));
    expect(without.queryByRole("button", USE_EARLIER)).toBeNull();
    expect(without.queryByText(STILL_HERE)).toBeNull();
    cleanup();

    // The download fails: said, and everything is there as before, to try again.
    const said = "OpenBot couldn't download the earlier version.";
    answer = shell(true, () => {
      throw { said };
    });
    const view = render(screen);
    await userEvent.click(await view.findByRole("button", USE_EARLIER));
    await view.findByText(said);
    expect(calls.filter((call) => call === "scv1_use_earlier")).toHaveLength(1);
    expect(view.getByText(STILL_HERE)).toBeTruthy();
    expect(view.getByText(up)).toBeTruthy();
    expect(view.getByRole("button", USE_EARLIER)).toBeTruthy();
  });
}

test("while the earlier version is fetched, neither it nor Retry can be pressed", async () => {
  answer = shell(true, () => new Promise(() => {}));
  const view = render(SCREENS["a move that failed"].screen);
  await userEvent.click(await view.findByRole("button", USE_EARLIER));
  await view.findByText("Getting the earlier version…");
  expect(view.queryAllByRole("button")).toEqual([]);
});

test("Windows' prompt not answered yet, and the regular app, offer no way back", async () => {
  answer = (command) =>
    command === "windows_fix" ? new Promise(() => {}) : shell(true)(command);
  const asking = render(blocked("hypervisor-platform-disabled"));
  await waitFor(() => expect(calls).toContain("windows_fix"));
  expect(asking.queryByRole("button", USE_EARLIER)).toBeNull();
  cleanup();
  render(blocked("virtualization-disabled", true));
  expect(calls).not.toContain("scv1_can_go_back");
});

test("a license that couldn't be read on a computer that is ready offers no way back", async () => {
  answer = shell(true);
  const view = render(
    <NativeEvaluationAccount
      root="/o"
      preparation="complete"
      failure={null}
      onRetry={() => {}}
      onContinue={() => {}}
      legacy={null}
    />,
  );
  await view.findByRole("button", { name: "Try again" });
  await waitFor(() => expect(calls).toContain("scv1_can_go_back"));
  expect(view.queryByRole("button", USE_EARLIER)).toBeNull();
});
