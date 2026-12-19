import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import {
  fillFromOnePasswordMutationOptions,
  onePasswordAvailableQueryOptions,
} from "@/lib/desktop/onepassword";
import { desktopShell } from "@/lib/desktop/shell";
import { passwordKeys } from "@/lib/passwords/queries";
import {
  type DesktopShellOptions,
  installDesktopShell,
  notFound,
  removeDesktopShell,
} from "./desktop-shell.fixture";

/**
 * Filling a sign-in from 1Password, as the page asks OpenBot Desktop for it. The page only asks whether the desktop
 * can, and hands it a sign-in request's id; the desktop reads the site, asks the person and 1Password, and submits
 * the login itself (desktop/src-tauri/src/onepassword/fill.rs). Nothing about the login comes back to the page.
 */

// happy-dom supplies `window`, where `desktopShell()` looks for the Desktop window.
beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

const clients: QueryClient[] = [];
let warned: ReturnType<typeof spyOn<Console, "warn">>;
// Each test's own spy, restored after it (tests/support/each-test-starts-clean.ts).
beforeEach(() => {
  warned = spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  removeDesktopShell();
  for (const client of clients.splice(0)) client.clear();
});

function client() {
  const queryClient = new QueryClient();
  clients.push(queryClient);
  return queryClient;
}

function available(options: DesktopShellOptions) {
  const { calls } = installDesktopShell(options);
  const queryClient = client();
  return {
    calls,
    queryClient,
    answer: queryClient.fetchQuery(onePasswordAvailableQueryOptions()),
  };
}

function fill(options: DesktopShellOptions, id: string) {
  const { calls } = installDesktopShell(options);
  const queryClient = client();
  queryClient.setQueryData(passwordKeys.signIn(id), { id });
  queryClient.setQueryData(passwordKeys.pending(), []);
  const observer = new MutationObserver(
    queryClient,
    fillFromOnePasswordMutationOptions(queryClient),
  );
  return { calls, queryClient, answer: observer.mutate(id) };
}

const AVAILABLE = "plugin:openbot-desktop|onepassword_available";

describe("whether this window can fill from 1Password", () => {
  test("a plain browser cannot, and asks nobody", async () => {
    // Something on `window` that answers commands, but is not a Desktop window: the page must not reach for it.
    const asked: string[] = [];
    (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
      invoke: async (command: string) => {
        asked.push(command);
        return { available: true };
      },
    };
    expect(desktopShell()).toBeNull();
    expect(await client().fetchQuery(onePasswordAvailableQueryOptions())).toBe(
      false,
    );
    expect(asked).toEqual([]);
  });

  test("a desktop app from before 1Password fills cannot, and that is no fault", async () => {
    const { answer, calls } = available({ onepassword: null });
    expect(await answer).toBe(false);
    expect(calls.map((call) => call.command)).toEqual([AVAILABLE]);
    expect(warned).not.toHaveBeenCalled();
  });

  test("a desktop that says it cannot, cannot", async () => {
    const { answer, calls } = available({ onepassword: { available: false } });
    expect(await answer).toBe(false);
    expect(calls.map((call) => call.command)).toEqual([AVAILABLE]);
  });

  test("an answer that doesn't say it can, cannot", async () => {
    const { answer, calls } = available({ onepassword: {} });
    expect(await answer).toBe(false);
    expect(calls.map((call) => call.command)).toEqual([AVAILABLE]);
  });

  test("a desktop that says it can, can", async () => {
    const { answer, calls } = available({ onepassword: { available: true } });
    expect(await answer).toBe(true);
    expect(calls).toEqual([{ command: AVAILABLE, args: undefined }]);
  });

  test("the answer is kept for the page's life: the desktop is asked once", async () => {
    const { answer, calls, queryClient } = available({
      onepassword: { available: true },
    });
    expect(await answer).toBe(true);
    expect(
      await queryClient.fetchQuery(onePasswordAvailableQueryOptions()),
    ).toBe(true);
    expect(calls).toHaveLength(1);
  });

  test("any other refusal is logged, is not kept as a no, and is asked again", async () => {
    const denied =
      "openbot-desktop.onepassword_available not allowed. Permissions associated with this command: openbot-desktop:allow-onepassword-available";
    let refuse = true;
    const { answer, calls, queryClient } = available({
      onepassword: () =>
        refuse ? Promise.reject(denied) : Promise.resolve({ available: true }),
    });
    expect(await answer.catch((caught: unknown) => caught)).toBeInstanceOf(
      Error,
    );
    expect(warned).toHaveBeenCalledTimes(1);
    expect(String(warned.mock.calls[0]?.[0])).toStartWith("[1password]");
    expect(warned.mock.calls[0]).toContain(denied);

    refuse = false;
    expect(
      await queryClient.fetchQuery(onePasswordAvailableQueryOptions()),
    ).toBe(true);
    expect(calls).toHaveLength(2);
  });
});

describe("filling a sign-in from 1Password", () => {
  test("the page sends only the request's id, and hands back the desktop's answer as it came", async () => {
    const { answer, calls } = fill(
      {
        fill: async () => ({
          status: "signed_in",
          outcome: "Signed in to https://login.github.com.",
        }),
      },
      "r1",
    );
    expect(await answer).toEqual({
      status: "signed_in",
      outcome: "Signed in to https://login.github.com.",
    });
    expect(calls).toEqual([
      {
        command: "plugin:openbot-desktop|onepassword_fill",
        args: { signInRequestId: "r1" },
      },
    ]);
  });

  test("the desktop's refusal reaches the form as an Error with its sentence, and keeps what came", async () => {
    const { answer } = fill(
      {
        fill: () =>
          Promise.reject("1Password is locked. Unlock it, then try again."),
      },
      "r1",
    );
    const error = await answer.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "1Password is locked. Unlock it, then try again.",
    );
    expect((error as Error).cause).toBe(
      "1Password is locked. Unlock it, then try again.",
    );
  });

  test("a refusal with no words of its own says nothing was filled, and keeps what came", async () => {
    for (const refusal of [{ code: 500 }, "", "  "]) {
      removeDesktopShell();
      const { answer } = fill({ fill: () => Promise.reject(refusal) }, "r1");
      const error = await answer.catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe(
        "Nothing was filled from 1Password.",
      );
      expect((error as Error).cause).toBe(refusal);
    }
  });

  test("an Error from the shell reaches the form as it is", async () => {
    const thrown = new Error("The desktop window is closing.");
    const { answer } = fill({ fill: () => Promise.reject(thrown) }, "r1");
    expect(await answer.catch((caught: unknown) => caught)).toBe(thrown);
  });

  test("a desktop app without the fill refuses it with Tauri's sentence", async () => {
    const { answer } = fill({}, "r1");
    const error = await answer.catch((caught: unknown) => caught);
    expect((error as Error).message).toBe(notFound("onepassword_fill"));
  });

  test("the sign-in request and the open requests are read again, whether the fill went or not", async () => {
    const went = fill(
      { fill: async () => ({ status: "signed_in", outcome: null }) },
      "r1",
    );
    await went.answer;
    expect(
      went.queryClient.getQueryState(passwordKeys.signIn("r1"))?.isInvalidated,
    ).toBe(true);
    expect(
      went.queryClient.getQueryState(passwordKeys.pending())?.isInvalidated,
    ).toBe(true);

    removeDesktopShell();
    const refused = fill(
      { fill: () => Promise.reject("Nothing was filled from 1Password.") },
      "r2",
    );
    await refused.answer.catch(() => undefined);
    expect(
      refused.queryClient.getQueryState(passwordKeys.signIn("r2"))
        ?.isInvalidated,
    ).toBe(true);
    expect(
      refused.queryClient.getQueryState(passwordKeys.pending())?.isInvalidated,
    ).toBe(true);
  });
});
