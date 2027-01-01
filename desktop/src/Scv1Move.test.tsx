/**
 * The move's own screen (`Scv1Move.tsx`). The shell's commands are the stand-in, answered as
 * `desktop_scv1_move` answers them; the screens are the real ones.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockModuleForThisFile } from "./moduleMock";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

type Invoke = (command: string, args?: unknown) => Promise<unknown>;
let invokeHandler: Invoke = async () => null;
const invokeCalls: string[] = [];
await mockModuleForThisFile("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push(command);
    return invokeHandler(command, args);
  },
}));
// Events the shell sends, delivered to the screens that listen, as Tauri delivers them.
const listeners = new Map<string, (event: { payload: unknown }) => void>();
await mockModuleForThisFile("@tauri-apps/api/event", () => ({
  listen: async (
    name: string,
    handler: (event: { payload: unknown }) => void,
  ) => {
    listeners.set(name, handler);
    return () => listeners.delete(name);
  },
}));

// The real marks need Vite's glob (`marks.ts`), which a bun test has not.
await mockModuleForThisFile("./Mark", () => ({
  Mark: ({ name }: { name: string }) => <span>{name}</span>,
  ButtonMark: () => null,
  MarkImage: ({ name }: { name: string }) => <span>{name}</span>,
}));

// A native build: the move runs only there.
process.env.VITE_OPENBOT_NATIVE = "true";
const { Scv1Blocked, Scv1MoveRun } = await import("./Scv1Move");

afterEach(() => {
  cleanup();
  invokeCalls.length = 0;
});

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** The shell's sentence for parts from before still running (`EARLIER_PARTS_RUNNING`), as Rust reads it. */
function earlierPartsRunning(): string {
  const source = readFileSync(
    join(import.meta.dir, "..", "src-tauri", "src", "desktop_scv1_move.rs"),
    "utf8",
  );
  const found = source.match(
    /pub\(crate\) const EARLIER_PARTS_RUNNING: &str =\s*"((?:[^"\\]|\\[\s\S])*)";/,
  );
  if (!found)
    throw new Error("desktop_scv1_move.rs has no EARLIER_PARTS_RUNNING");
  return found[1].replace(/\\\n\s*/g, "");
}

test("parts from before still running say the shell's sentence and offer Retry alone", async () => {
  const said = earlierPartsRunning();
  expect(said).toBe(
    "Parts of OpenBot from before are still running and couldn't be stopped. Restart your computer, then open OpenBot again. Nothing was removed.",
  );
  let retried = 0;
  const view = render(
    <Scv1Blocked
      said={said}
      onRetry={() => {
        retried += 1;
      }}
    />,
  );
  await view.findByText(said);
  expect(
    view.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Retry"]);
  await userEvent.click(view.getByRole("button", { name: "Retry" }));
  expect(retried).toBe(1);
});

test("a move that isn't verified says one sentence and offers Retry alone", async () => {
  const said =
    "Some things couldn't be moved yet: files on your Bots' own computers. Nothing was deleted. Select Retry to try again.";
  invokeHandler = async (command) => {
    if (command === "scv1_move_run") throw { said };
    return null;
  };
  const view = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {}}
    />,
  );
  await view.findByText(said);
  expect(
    view.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Retry"]);
  await userEvent.click(view.getByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect(invokeCalls.filter((call) => call === "scv1_move_run")).toHaveLength(
      2,
    ),
  );
});

test("going on without what can't be moved is offered only when the shell says so, and only that press asks for it", async () => {
  const said =
    "Some things couldn't be moved yet: files on your Bots' computers. Nothing was deleted. Select Retry to try again.";
  const runs: unknown[] = [];
  invokeHandler = async (command, args) => {
    if (command !== "scv1_move_run") return null;
    runs.push(args);
    // The first try stops; the Retry stops at the same, as does the one after it.
    throw runs.length === 1 ? { said } : { said, kind: "earlier-can-stay" };
  };
  const root = "/Users/someone/OpenBot";
  const view = render(
    <Scv1MoveRun root={root} starting={[]} onDone={() => {}} />,
  );
  await view.findByText(said);
  expect(view.queryByRole("button", { name: "Go on without them" })).toBeNull();
  await userEvent.click(view.getByRole("button", { name: "Retry" }));
  await userEvent.click(
    await view.findByRole("button", { name: "Go on without them" }),
  );
  await waitFor(() => expect(runs).toHaveLength(3));
  await userEvent.click(await view.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(runs).toHaveLength(4));
  expect(runs).toEqual([{ root }, { root }, { root, goOn: true }, { root }]);
});

test("the move's screen says what to connect again after the move, and keeps moving", async () => {
  const moving = deferred<unknown>();
  invokeHandler = async (command) =>
    command === "scv1_move_run" ? moving.promise : null;
  const view = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {}}
    />,
  );
  const said =
    "After the move, connect these again: the phones you registered, the browsers you turned notifications on in.";
  await waitFor(() => expect(listeners.has("scv1:reconnect")).toBe(true));
  await act(async () => listeners.get("scv1:reconnect")?.({ payload: said }));
  await view.findByText(said);
  // The move goes on, with nothing to press meanwhile.
  expect(view.queryAllByRole("button")).toHaveLength(0);
  await act(async () =>
    moving.resolve({ notes: [], leftBehind: [], removedBytes: null }),
  );
});

test("the screen that asks for the removal says what of Learning isn't moved, before Remove", async () => {
  invokeHandler = async (command) =>
    command === "scv1_move_run"
      ? {
          notes: [],
          leftBehind: [],
          removedBytes: null,
          toConfirm: { notes: [], key: "move-1" },
        }
      : command === "scv1_move_status"
        ? { putBack: null, settings: null, quarantine: "nothing" }
        : null;
  const view = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {}}
    />,
  );
  await view.findByRole("heading", {
    name: "Before your earlier OpenBot is removed",
  });
  expect(
    view.getByText((text) =>
      text.includes(
        "The learned skills that move come without the record, including recordings, of what each one was learned from. That record is deleted when your earlier OpenBot is removed. Your conversations themselves move.",
      ),
    ),
  ).toBeTruthy();
  // Said while the removal waits: nothing is confirmed yet.
  expect(
    view.getByRole("button", { name: "Remove earlier OpenBot" }),
  ).toBeTruthy();
  expect(invokeCalls).not.toContain("move_confirm");
});

/**
 * The move's answer that asks for the removal, with its status saying `quarantine`, or the status
 * read answering `status` instead.
 */
function askingRemoval(
  quarantine: "nothing" | "some" | "unknown" | null,
  status: () => Promise<unknown> = async () => ({
    putBack: null,
    settings: null,
    quarantine,
  }),
) {
  invokeHandler = async (command) => {
    if (command === "scv1_move_run")
      return {
        notes: [],
        leftBehind: [],
        removedBytes: null,
        toConfirm: { notes: [], key: "move-1" },
      };
    if (command === "scv1_move_status") return status();
    return null;
  };
  return render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {}}
    />,
  );
}

const NEVER_REACHED =
  "Parts of your recent conversations or recordings never reached your earlier OpenBot's database, so they won't move and can't be shown here. Removing your earlier OpenBot deletes them.";

test("the screen that asks for the removal says nothing of parts never in the database when there are none", async () => {
  const view = askingRemoval("nothing");
  await view.findByRole("button", { name: "Remove earlier OpenBot" });
  expect(view.queryByText(NEVER_REACHED)).toBeNull();
});

test("the screen that asks for the removal says parts never reached the database, before Remove", async () => {
  const view = askingRemoval("some");
  const line = await view.findByText(NEVER_REACHED);
  const remove = view.getByRole("button", { name: "Remove earlier OpenBot" });
  expect(
    line.compareDocumentPosition(remove) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // Its own line, not part of what the move doesn't carry.
  expect(line.textContent).toBe(NEVER_REACHED);
  expect(invokeCalls).not.toContain("move_confirm");
});

test("the removal is never asked for while parts never in the database couldn't be counted", async () => {
  const view = askingRemoval("unknown");
  await view.findByRole("button", { name: "Retry" });
  expect(
    view.queryByRole("heading", {
      name: "Before your earlier OpenBot is removed",
    }),
  ).toBeNull();
  expect(
    view.queryByRole("button", { name: "Remove earlier OpenBot" }),
  ).toBeNull();
  expect(invokeCalls).not.toContain("move_confirm");
});

test("the removal is never asked for while the move's status can't be read or says nothing of it", async () => {
  for (const [name, status] of [
    [
      "refused",
      async () => {
        throw new Error("no status");
      },
    ],
    ["none", async () => null],
    ["no value", async () => ({ putBack: null, settings: null })],
  ] as const) {
    const view = askingRemoval(null, status);
    await view.findByRole("button", { name: "Retry" });
    expect(
      view.queryByRole("button", { name: "Remove earlier OpenBot" }),
      name,
    ).toBeNull();
    expect(invokeCalls, name).not.toContain("move_confirm");
    cleanup();
    invokeCalls.length = 0;
  }
});

test("the move's screen says what isn't moved before anything is removed", async () => {
  const moving = deferred<unknown>();
  invokeHandler = async (command) =>
    command === "scv1_move_run" ? moving.promise : null;
  const view = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {}}
    />,
  );
  // Said from the first moment of the move, while nothing has been removed.
  await view.findByText(
    "Your earlier OpenBot's activity log, usage history and recorded Bot actions aren't moved. They're deleted when your earlier OpenBot is removed. The learned skills that move come without the record, including recordings, of what each one was learned from. That record is deleted when your earlier OpenBot is removed. Your conversations themselves move. Bots ask again for anything you had allowed for one conversation only.",
  );
  // Only the move ran: its status is read beside it, and changes nothing.
  expect(invokeCalls.filter((call) => call !== "scv1_move_status")).toEqual([
    "scv1_move_run",
  ]);
  await act(async () =>
    moving.resolve({ notes: [], leftBehind: [], removedBytes: null }),
  );
});

test("the move's screen shows what is left out while it runs, then tells the shell which numbers it showed", async () => {
  const moving = deferred<unknown>();
  const leftOut = [
    { kind: "skillsRejected", count: 4 },
    { kind: "skillVersions", count: 5 },
    { kind: "platformRecordings", count: 1 },
  ];
  const reported: unknown[] = [];
  const onPage: boolean[] = [];
  const line =
    "Removing your earlier OpenBot also deletes 4 rejected skill suggestions and 5 old versions of learned skills, including skills that were removed. They don't move here, and this can't be undone.";
  let page: ReturnType<typeof render> | null = null;
  invokeHandler = async (command, args) => {
    if (command === "scv1_move_run") return moving.promise;
    if (command === "scv1_move_status")
      return { putBack: null, settings: null, quarantine: "nothing", leftOut };
    if (command === "scv1_move_left_out_shown") {
      reported.push(args);
      onPage.push(page?.queryByText(line) != null);
    }
    return null;
  };
  page = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {}}
    />,
  );
  await page.findByText(line);
  await page.findByText(
    "Recordings in Platform don't move. They're deleted when your earlier OpenBot is removed.",
  );
  await waitFor(() => expect(reported).toEqual([{ shown: leftOut }]));
  expect(onPage).toEqual([true]);
  await act(async () =>
    moving.resolve({ notes: [], leftBehind: [], removedBytes: null }),
  );
});

test("the move's screen says OpenBot can't be used while it runs, and not once it stopped", async () => {
  const { SCV1_IN_USE_BY_MOVE } = await import("./Scv1Move");
  const moving = deferred<unknown>();
  invokeHandler = async (command) =>
    command === "scv1_move_run" ? moving.promise : null;
  const view = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {}}
    />,
  );
  await view.findByText(SCV1_IN_USE_BY_MOVE);
  // Stopped with a failure: the earlier OpenBot is given back, so the line goes.
  await act(async () => {
    moving.resolve(Promise.reject({ said: "The move stopped." }));
  });
  await view.findByText("The move stopped.");
  expect(view.queryByText(SCV1_IN_USE_BY_MOVE)).toBeNull();
});

test("the move's result says what to sign in to and set again before Start, and retries a failed restart", async () => {
  const signIn =
    "Sign in to these again: your saved login for https://mail.example.test.";
  const setAgain = "Set these again: TWILIO_AUTH_TOKEN.";
  const restartSaid = "OpenBot could not restart.";
  let restarts = 0;
  invokeHandler = async (command) => {
    if (command === "scv1_move_run")
      return {
        notes: [signIn, setAgain],
        leftBehind: [],
        removedBytes: null,
        restartFailed: restartSaid,
      };
    if (command === "scv1_restart_for_delivery") {
      restarts += 1;
      return null;
    }
    return null;
  };
  let done = 0;
  const view = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {
        done += 1;
      }}
    />,
  );
  await view.findByText(signIn);
  view.getByText(setAgain);
  view.getByText(restartSaid);
  expect(done).toBe(0);
  await userEvent.click(view.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(view.queryByText(restartSaid)).toBeNull());
  expect(restarts).toBe(1);
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  expect(done).toBe(1);
  cleanup();

  // Nothing to say: the move goes straight on.
  invokeHandler = async (command) =>
    command === "scv1_move_run"
      ? { notes: [], leftBehind: [], removedBytes: null, restartFailed: null }
      : null;
  render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {
        done += 1;
      }}
    />,
  );
  await waitFor(() => expect(done).toBe(2));
});

/**
 * Seen on a test Mac (runtime 5, Dec 28): the removal left Regular's images, volumes, app and
 * `~/OpenBot`, the move's record said so, and the window said only "Your earlier OpenBot moved
 * here", with nothing about it. What is still here is named, with how it is finished, and the
 * person goes on with Continue.
 */
test("the move's result names what of the earlier OpenBot is still here, and how it is finished", async () => {
  const stillHere =
    "Still on this computer: OpenBot's software ghcr.io/copilotkit/openbot:sha256-3f4c.";
  const kept =
    "Kept: the folder /Users/someone/OpenBot, because it holds files OpenBot didn't make.";
  const nextStart =
    "OpenBot removes what is still here the next time it starts.";
  invokeHandler = async (command) =>
    command === "scv1_move_run"
      ? {
          notes: [],
          leftBehind: [stillHere, kept, nextStart],
          removedBytes: null,
          restartFailed: null,
        }
      : null;
  let done = 0;
  const view = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {
        done += 1;
      }}
    />,
  );
  const region = await view.findByRole("region", {
    name: "Still on this computer",
  });
  for (const line of [stillHere, kept, nextStart])
    expect(region.textContent).toContain(line);
  expect(done).toBe(0);
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  expect(done).toBe(1);
});

/**
 * Seen on a test Mac (Dec 28): Regular 1.4.2 had downloaded the next release, 3 GB, and kept no
 * record of it, so the move leaves it. The window says so plainly, with Remove it beside it, and
 * nothing goes until the person presses it. While another app uses it, it stays and the line says
 * why; pressed again once nothing does, it goes, and so does its line.
 */
test("an update the earlier OpenBot downloaded goes only when the person presses Remove it", async () => {
  const update =
    "Kept: an OpenBot update the earlier OpenBot downloaded (about 3 GB).";
  const busy =
    "Kept: an OpenBot update the earlier OpenBot downloaded (about 3 GB), because another app on this computer is using it.";
  const answers: (string | null)[] = [busy, null];
  invokeHandler = async (command) => {
    if (command === "scv1_move_run")
      return {
        notes: [],
        leftBehind: [update],
        removedBytes: null,
        restartFailed: null,
      };
    if (command === "scv1_downloaded_update") return update;
    if (command === "scv1_remove_downloaded_update")
      return answers.shift() ?? null;
    return null;
  };
  const view = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={() => {}}
    />,
  );
  const region = await view.findByRole("region", {
    name: "Still on this computer",
  });
  const remove = await view.findByRole("button", { name: "Remove it" });
  expect(region.textContent).toContain(update);
  expect(invokeCalls).not.toContain("scv1_remove_downloaded_update");

  await userEvent.click(remove);
  await waitFor(() => expect(region.textContent).toContain(busy));
  expect(
    invokeCalls.filter((call) => call === "scv1_remove_downloaded_update"),
  ).toHaveLength(1);

  await userEvent.click(view.getByRole("button", { name: "Remove it" }));
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Remove it" })).toBeNull(),
  );
  expect(
    view.queryByRole("region", { name: "Still on this computer" }),
  ).toBeNull();
  expect(
    invokeCalls.filter((call) => call === "scv1_remove_downloaded_update"),
  ).toHaveLength(2);
});

/**
 * The move answered in turn by `answers` (the last one again after that), with the setup window's
 * own agreement and sign-in commands. What each `scv1_move_run` was given.
 */
function movesAnswering(
  answers: (() => unknown)[],
  signIns: Promise<unknown>[] = [],
) {
  const runs: unknown[] = [];
  const signedIn = [...signIns];
  invokeHandler = async (command, args) => {
    if (command === "scv1_move_run") {
      runs.push(args);
      return answers[Math.min(runs.length, answers.length) - 1]();
    }
    if (command === "local_eval_terms")
      return {
        status: "required",
        accepted: true,
        version: "developer-edition-2026-10-01-web",
        url: "https://copilotkit.ai/legal/developer-edition",
        organizationName: "Acme",
      };
    if (command === "sign_in_to_copilotkit")
      return signedIn.shift() ?? { signedIn: true };
    return null;
  };
  return runs;
}

const LICENCE_ENDED_UNTOUCHED =
  "Your earlier OpenBot's license has ended, so the move hasn't started. Nothing was changed.";
const MOVED = { notes: [], leftBehind: [], removedBytes: null };
const licenceEnded = (reason: string, more: object = {}) => ({
  ...MOVED,
  licenceEnded: { said: LICENCE_ENDED_UNTOUCHED, reason, ...more },
});

test("an ended licence asks for the agreement in the move, and Accept and renew goes on with it", async () => {
  const runs = movesAnswering([
    () => licenceEnded("eula-acceptance-required"),
    () => MOVED,
  ]);
  const moved = deferred<unknown>();
  const view = render(
    <Scv1MoveRun
      root="/Users/someone/OpenBot"
      starting={[]}
      onDone={moved.resolve}
    />,
  );
  await view.findByText(LICENCE_ENDED_UNTOUCHED);
  // Accepted for native before or not, renewing asks again: only this press accepts it.
  const accept = await view.findByRole("button", { name: "Accept and renew" });
  expect(runs).toEqual([{ root: "/Users/someone/OpenBot" }]);
  expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
  await userEvent.click(accept);
  expect(await moved.promise).toMatchObject(MOVED);
  expect(runs).toEqual([
    { root: "/Users/someone/OpenBot" },
    {
      root: "/Users/someone/OpenBot",
      acceptedEulaVersion: "developer-edition-2026-10-01-web",
    },
  ]);
});

test("a sign-in that ended too is asked for once, and the acceptance is kept over it", async () => {
  const runs = movesAnswering([
    () => licenceEnded("eula-acceptance-required"),
    () => licenceEnded("authentication-required"),
    () => MOVED,
  ]);
  const moved = deferred<unknown>();
  const view = render(
    <Scv1MoveRun root="/r" starting={[]} onDone={moved.resolve} />,
  );
  await userEvent.click(
    await view.findByRole("button", { name: "Accept and renew" }),
  );
  await moved.promise;
  // The press that accepted also starts the sign-in it turned out to need.
  expect(
    invokeCalls.filter((call) => call === "sign_in_to_copilotkit"),
  ).toHaveLength(1);
  const acceptedEulaVersion = "developer-edition-2026-10-01-web";
  expect(runs).toEqual([
    { root: "/r" },
    { root: "/r", acceptedEulaVersion },
    { root: "/r", acceptedEulaVersion },
  ]);
});

test("a renewal that needs the sign-in alone goes on once signed in", async () => {
  const runs = movesAnswering([
    () => licenceEnded("authentication-required"),
    () => MOVED,
  ]);
  const moved = deferred<unknown>();
  const view = render(
    <Scv1MoveRun root="/r" starting={[]} onDone={moved.resolve} />,
  );
  const signIn = await view.findByRole("button", {
    name: "Sign in to OpenBot",
  });
  // Nobody signed in or accepted: the move stays where it stopped.
  expect(invokeCalls).not.toContain("sign_in_to_copilotkit");
  expect(runs).toHaveLength(1);
  await userEvent.click(signIn);
  await moved.promise;
  expect(runs).toEqual([{ root: "/r" }, { root: "/r" }]);
});

test("a licence of another organization names both, and offers the switch", async () => {
  movesAnswering([
    () =>
      licenceEnded("other-organization", {
        licenceOrganization: "Acme",
        signedInOrganization: "Globex",
      }),
  ]);
  const view = render(
    <Scv1MoveRun root="/r" starting={[]} onDone={() => {}} />,
  );
  await view.findByRole("button", { name: "Sign in to Acme" });
  await view.findByText(/belongs to Acme, and you're signed in to Globex/);
});

test("a renewal with no internet says so with Retry, which asks again at once", async () => {
  const said =
    "Your earlier OpenBot's license has ended, and OpenBot couldn't renew it. Check your internet connection, then select Retry. Nothing was changed.";
  const runs = movesAnswering([
    () => {
      throw { said };
    },
    () => licenceEnded("eula-acceptance-required"),
  ]);
  const view = render(
    <Scv1MoveRun root="/r" starting={[]} onDone={() => {}} />,
  );
  await view.findByText(said);
  await userEvent.click(view.getByRole("button", { name: "Retry" }));
  await view.findByRole("button", { name: "Accept and renew" });
  expect(view.queryByText(said)).toBeNull();
  expect(runs).toEqual([{ root: "/r" }, { root: "/r" }]);
});

test("a resumed move shows how the earlier OpenBot is, never that nothing was changed", async () => {
  const said =
    "Your earlier OpenBot's license has ended, so the move can't go on yet. An earlier try didn't finish: your earlier OpenBot is stopped, with all its data, and anything already copied here stays.";
  movesAnswering([
    () => ({
      ...MOVED,
      licenceEnded: { said, reason: "eula-acceptance-required" },
    }),
  ]);
  const view = render(
    <Scv1MoveRun root="/r" starting={[]} onDone={() => {}} />,
  );
  await view.findByText(said);
  await view.findByRole("button", { name: "Accept and renew" });
  expect(view.container.textContent).not.toContain("Nothing was changed");
});
