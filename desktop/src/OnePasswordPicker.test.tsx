import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

type Invoke = (command: string, args?: unknown) => Promise<unknown>;
const NO_SHELL: Invoke = async () => null;
let invokeHandler: Invoke = NO_SHELL;
const invokeCalls: { command: string; args: unknown }[] = [];
/**
 * How a page could hear the native side: `listen` and `once` from the event API, or a `Channel`
 * from the core API. Each is counted here, so a page that started one would show in the count.
 */
let listensAsked = 0;
let channelsMade = 0;
mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push({ command, args });
    return invokeHandler(command, args);
  },
  Channel: class {
    constructor() {
      channelsMade += 1;
    }
  },
}));
mock.module("@tauri-apps/api/event", () => ({
  listen: async () => {
    listensAsked += 1;
    return () => {};
  },
  once: async () => {
    listensAsked += 1;
    return () => {};
  },
}));

const { isOnePasswordPickPage, ONEPASSWORD_PICK_HASH, OnePasswordPicker } =
  await import("./OnePasswordPicker");

afterEach(() => {
  cleanup();
  invokeHandler = NO_SHELL;
  invokeCalls.length = 0;
  listensAsked = 0;
  channelsMade = 0;
});

const SITE = "https://login.github.com";
const FILL = 7;

const begin = (
  account: string | null,
  requestedBy = "openbot.example.com",
) => ({
  fill: FILL,
  step: "begin",
  site: SITE,
  requestedBy,
  account,
});

type TestOffer = {
  key: string;
  title: string;
  host: string;
  remembered?: boolean;
};

const pick = (
  offers: TestOffer[],
  {
    fill = FILL,
    passwordManager = true,
    rememberedEntry = false,
    noneWithPassword = false,
  }: {
    fill?: number;
    passwordManager?: boolean;
    rememberedEntry?: boolean;
    noneWithPassword?: boolean;
  } = {},
) => ({
  fill,
  step: "pick",
  site: SITE,
  offers: offers.map((offer) => ({ remembered: false, ...offer })),
  passwordManager,
  rememberedEntry,
  noneWithPassword,
});

const CLOSED = { fill: FILL, step: "closed" };
const refused = (sentence: string) => ({
  fill: FILL,
  step: "refused",
  sentence,
});

const NOT_ENABLED =
  "1Password isn't set up for OpenBot Desktop. In 1Password, turn on Settings → Developer → Integrate with 1Password SDKs, then try again.";
const ENDED = "This fill from 1Password has ended.";

function shell(answers: Record<string, unknown>): Invoke {
  return async (command) => answers[command] ?? null;
}

/** A shell that answers from `answers` and refuses `refusals` with the desktop's plain string. */
function refusing(
  answers: Record<string, unknown>,
  refusals: Record<string, string>,
): Invoke {
  return async (command) => {
    const refusal = refusals[command];
    if (refusal !== undefined) throw refusal;
    return answers[command] ?? null;
  };
}

/** A command whose answer the test gives when it chooses. */
function held() {
  let give: (value: unknown) => void = () => {};
  let refuse: (reason: unknown) => void = () => {};
  const answer = new Promise((resolve, reject) => {
    give = resolve;
    refuse = reject;
  });
  return {
    answer,
    give: (value: unknown) => give(value),
    refuse: (reason: unknown) => refuse(reason),
  };
}

function sent(command: string) {
  return invokeCalls
    .filter((call) => call.command === command)
    .map((call) => call.args);
}

/** What the page sent the Desktop log (`page_error`), as `kind: message`. */
function reported() {
  return sent("page_error").map((args) => {
    const { kind, message } = args as { kind: string; message: string };
    return `${kind}: ${message}`;
  });
}

const choose = (title: string, host: string) => `Choose ${title} (${host})`;

/** A refused Continue: only the desktop refuses one, so the sentence does not name 1Password. */
const CONTINUE_FAILED = "Couldn't continue. Try again, or close this window.";

test("the window is the setup page at its own fragment", () => {
  expect(ONEPASSWORD_PICK_HASH).toBe("#onepassword-pick");
  expect(isOnePasswordPickPage("#onepassword-pick")).toBe(true);
  expect(isOnePasswordPickPage("#status")).toBe(false);
  expect(isOnePasswordPickPage("")).toBe(false);
});

test("begin names the site and the OpenBot, and Continue sends the fill and renders the pick session it returns", async () => {
  invokeHandler = shell({
    onepassword_session: begin("my.1password.com"),
    onepassword_begin_answer: pick([
      { key: "k1", title: "GitHub", host: "github.com" },
    ]),
  });
  const view = render(<OnePasswordPicker />);
  await view.findByText(SITE, { exact: false });
  expect(view.container.textContent).toContain(
    "Requested by the OpenBot on openbot.example.com",
  );
  expect(view.container.textContent).toContain("my.1password.com");
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await view.findByText("GitHub");
  expect(view.container.textContent).toContain("github.com");
  expect(sent("onepassword_begin_answer")).toEqual([
    { fill: FILL, account: "my.1password.com" },
  ]);
  expect(sent("onepassword_session")).toHaveLength(1);
});

test("a fill this computer's OpenBot asked for reads as asked on this computer", async () => {
  invokeHandler = shell({
    onepassword_session: begin("my.1password.com", "this computer"),
  });
  const view = render(<OnePasswordPicker />);
  await view.findByText(SITE, { exact: false });
  expect(view.container.textContent).toContain(
    "Requested by the OpenBot on this computer",
  );
});

test("Cancel at begin answers with no account", async () => {
  invokeHandler = shell({
    onepassword_session: begin("my.1password.com"),
    onepassword_begin_answer: CLOSED,
  });
  const view = render(<OnePasswordPicker />);
  await userEvent.click(await view.findByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(sent("onepassword_begin_answer")).toEqual([
      { fill: FILL, account: null },
    ]),
  );
});

test("with no account on record, the person types one before Continue is enabled", async () => {
  invokeHandler = shell({
    onepassword_session: begin(null),
    onepassword_begin_answer: pick([]),
  });
  const view = render(<OnePasswordPicker />);
  const field = (await view.findByLabelText(
    "Which 1Password account?",
  )) as HTMLInputElement;
  expect(field.value).toBe("");
  expect(document.activeElement).toBe(field);
  expect(
    view.queryByRole("button", { name: "Use a different account" }),
  ).toBeNull();
  expect(view.container.textContent).toContain(
    "The name at the top of 1Password's sidebar",
  );
  const next = view.getByRole("button", { name: "Continue" });
  expect((next as HTMLButtonElement).disabled).toBe(true);
  await userEvent.type(field, "Family");
  expect((next as HTMLButtonElement).disabled).toBe(false);
  await userEvent.click(next);
  await waitFor(() =>
    expect(sent("onepassword_begin_answer")).toEqual([
      { fill: FILL, account: "Family" },
    ]),
  );
});

// The desktop is the only judge of an account name: the page sends exactly what was typed, or
// the account on record exactly as the desktop gave it, and shows the desktop's own sentence
// when it refuses one.
const TOO_LONG =
  "That 1Password account name is too long. Use the name at the top of 1Password's sidebar.";

test("Continue sends the account exactly as typed, white space and all: the desktop decides what it means", async () => {
  for (const typed of [" Family ", "﻿Work", "\u0085", " \u0085 "]) {
    invokeHandler = shell({
      onepassword_session: begin(null),
      onepassword_begin_answer: pick([]),
    });
    const view = render(<OnePasswordPicker />);
    const field = (await view.findByLabelText(
      "Which 1Password account?",
    )) as HTMLInputElement;
    await userEvent.type(field, typed);
    expect(field.value).toBe(typed);
    const next = view.getByRole("button", {
      name: "Continue",
    }) as HTMLButtonElement;
    expect(next.disabled).toBe(false);
    await userEvent.click(next);
    await waitFor(() =>
      expect(sent("onepassword_begin_answer")).toEqual([
        { fill: FILL, account: typed },
      ]),
    );
    cleanup();
    invokeCalls.length = 0;
  }
});

test("the account on record is sent exactly as the desktop gave it", async () => {
  invokeHandler = shell({
    onepassword_session: begin("﻿Work"),
    onepassword_begin_answer: pick([]),
  });
  const view = render(<OnePasswordPicker />);
  await userEvent.click(await view.findByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(sent("onepassword_begin_answer")).toEqual([
      { fill: FILL, account: "﻿Work" },
    ]),
  );
});

test("the field holds no limit of its own: a long account goes to the desktop, which holds the limit", async () => {
  invokeHandler = shell({
    onepassword_session: begin(null),
    onepassword_begin_answer: pick([]),
  });
  const view = render(<OnePasswordPicker />);
  const field = (await view.findByLabelText(
    "Which 1Password account?",
  )) as HTMLInputElement;
  expect(field.hasAttribute("maxlength")).toBe(false);
  await userEvent.type(field, "a".repeat(300));
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(sent("onepassword_begin_answer")).toEqual([
      { fill: FILL, account: "a".repeat(300) },
    ]),
  );
});

test("a refused Continue shows the desktop's own sentence when it gives one, and Continue sends again", async () => {
  let answers = 0;
  invokeHandler = async (command) => {
    if (command === "page_error") return null;
    if (command === "onepassword_session") return begin(null);
    if (command === "onepassword_begin_answer") {
      answers += 1;
      if (answers === 1) throw { sentence: TOO_LONG };
      return pick([]);
    }
    return null;
  };
  const view = render(<OnePasswordPicker />);
  const field = await view.findByLabelText("Which 1Password account?");
  await userEvent.type(field, "a".repeat(300));
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  expect((await view.findByRole("alert")).textContent).toBe(TOO_LONG);
  expect(view.container.textContent).not.toContain(CONTINUE_FAILED);
  const again = view.getByLabelText("Which 1Password account?");
  expect((again as HTMLInputElement).value).toBe("a".repeat(300));
  await userEvent.type(again, "Work", {
    initialSelectionStart: 0,
    initialSelectionEnd: 300,
  });
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await view.findByText(
    "1Password has no login saved for https://login.github.com.",
  );
  expect(sent("onepassword_begin_answer")).toEqual([
    { fill: FILL, account: "a".repeat(300) },
    { fill: FILL, account: "Work" },
  ]);
});

test("with an account on record, Continue is focused so Enter continues with it, and the account is not a field to retype", async () => {
  invokeHandler = shell({
    onepassword_session: begin("Family"),
    onepassword_begin_answer: pick([
      { key: "k1", title: "GitHub", host: "github.com" },
    ]),
  });
  const view = render(<OnePasswordPicker />);
  const next = await view.findByRole("button", { name: "Continue" });
  expect(document.activeElement).toBe(next);
  expect(view.queryByLabelText("Which 1Password account?")).toBeNull();
  expect(view.container.textContent).toContain("Family");
  await userEvent.setup({ document }).keyboard("{Enter}");
  await waitFor(() =>
    expect(sent("onepassword_begin_answer")).toEqual([
      { fill: FILL, account: "Family" },
    ]),
  );
});

test("Use a different account clears the one on record and puts the cursor in the empty field", async () => {
  invokeHandler = shell({
    onepassword_session: begin("Family"),
    onepassword_begin_answer: pick([]),
  });
  const view = render(<OnePasswordPicker />);
  await userEvent.click(
    await view.findByRole("button", { name: "Use a different account" }),
  );
  const field = view.getByLabelText(
    "Which 1Password account?",
  ) as HTMLInputElement;
  expect(field.value).toBe("");
  expect(document.activeElement).toBe(field);
  const next = view.getByRole("button", { name: "Continue" });
  expect((next as HTMLButtonElement).disabled).toBe(true);
  expect(
    view.queryByRole("button", { name: "Use a different account" }),
  ).toBeNull();
  await userEvent.type(field, "Work");
  await userEvent.click(next);
  await waitFor(() =>
    expect(sent("onepassword_begin_answer")).toEqual([
      { fill: FILL, account: "Work" },
    ]),
  );
});

test("the window never skips itself: an account on record still waits for the person's Continue", async () => {
  invokeHandler = shell({ onepassword_session: begin("Family") });
  const view = render(<OnePasswordPicker />);
  await view.findByRole("button", { name: "Continue" });
  // Long enough for an effect, a microtask or a short timer to have sent an answer on its own.
  await new Promise((done) => setTimeout(done, 100));
  expect(sent("onepassword_begin_answer")).toEqual([]);
});

test("an empty account on record is no account: the field shows, empty and focused", async () => {
  for (const blank of [null, ""]) {
    invokeHandler = shell({
      onepassword_session: begin(blank),
      onepassword_begin_answer: pick([]),
    });
    const view = render(<OnePasswordPicker />);
    const field = (await view.findByLabelText(
      "Which 1Password account?",
    )) as HTMLInputElement;
    expect(field.value).toBe("");
    expect(document.activeElement).toBe(field);
    expect(
      view.queryByRole("button", { name: "Use a different account" }),
    ).toBeNull();
    await userEvent.type(field, "Family");
    await userEvent.click(view.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(sent("onepassword_begin_answer")).toEqual([
        { fill: FILL, account: "Family" },
      ]),
    );
    cleanup();
    invokeCalls.length = 0;
  }
});

test("an answer echoes the fill the window shows now, even when it changed", async () => {
  invokeHandler = shell({
    onepassword_session: begin("my.1password.com"),
    // The desktop moved on to fill 8: the answer for fill 7 was not taken.
    onepassword_begin_answer: pick(
      [{ key: "k1", title: "GitHub", host: "github.com" }],
      { fill: 8 },
    ),
    onepassword_pick_answer: { fill: 8, step: "closed" },
  });
  const view = render(<OnePasswordPicker />);
  await userEvent.click(await view.findByRole("button", { name: "Continue" }));
  await userEvent.click(
    await view.findByRole("button", { name: choose("GitHub", "github.com") }),
  );
  await waitFor(() =>
    expect(sent("onepassword_pick_answer")).toEqual([
      { fill: 8, key: "k1", remember: false },
    ]),
  );
});

test("the page starts no listener", async () => {
  invokeHandler = shell({
    onepassword_session: begin("my.1password.com"),
    onepassword_begin_answer: pick([
      { key: "k1", title: "GitHub", host: "github.com" },
    ]),
    onepassword_pick_answer: CLOSED,
  });
  const view = render(<OnePasswordPicker />);
  await userEvent.click(await view.findByRole("button", { name: "Continue" }));
  await userEvent.click(
    await view.findByRole("button", { name: choose("GitHub", "github.com") }),
  );
  await waitFor(() => expect(sent("onepassword_pick_answer")).toHaveLength(1));
  expect(listensAsked).toBe(0);
  expect(channelsMade).toBe(0);
  // A source check that the page does not import the event or window API, or make a Channel or a
  // plugin listener, directly. The window's lack of a capability is what stops it listening.
  const source = readFileSync(
    new URL("./OnePasswordPicker.tsx", import.meta.url),
    "utf8",
  );
  expect(source).not.toMatch(/@tauri-apps\/api\/(event|window|webviewWindow)/);
  expect(source).not.toMatch(
    /transformCallback|\blisten\(|\bonce\(|\bChannel\b|addPluginListener/,
  );
});

test("pick lists the offers in the desktop's order, each with its title and host; Choose sends its key and Cancel sends none", async () => {
  invokeHandler = shell({
    onepassword_session: pick([
      { key: "k1", title: "GitHub", host: "github.com" },
      { key: "k2", title: "GitHub (work)", host: "login.github.com" },
    ]),
    onepassword_pick_answer: CLOSED,
  });
  const view = render(<OnePasswordPicker />);
  const rows = await view.findAllByRole("listitem");
  expect(
    rows.map((row) => [
      row.querySelector(".onepassword-offer-title")?.textContent,
      row.querySelector(".onepassword-offer-host")?.textContent,
    ]),
  ).toEqual([
    ["GitHub", "github.com"],
    ["GitHub (work)", "login.github.com"],
  ]);
  await userEvent.click(
    view.getByRole("button", {
      name: choose("GitHub (work)", "login.github.com"),
    }),
  );
  await waitFor(() =>
    expect(sent("onepassword_pick_answer")).toEqual([
      { fill: FILL, key: "k2", remember: false },
    ]),
  );

  cleanup();
  invokeCalls.length = 0;
  const again = render(<OnePasswordPicker />);
  await userEvent.click(await again.findByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(sent("onepassword_pick_answer")).toEqual([
      { fill: FILL, key: null, remember: false },
    ]),
  );
});

test("two offers with the same title have Choose buttons of their own names", async () => {
  invokeHandler = shell({
    onepassword_session: pick([
      { key: "k1", title: "GitHub", host: "github.com" },
      { key: "k2", title: "GitHub", host: "gist.github.com" },
    ]),
    onepassword_pick_answer: CLOSED,
  });
  const view = render(<OnePasswordPicker />);
  await view.findAllByRole("listitem");
  expect(
    view
      .getAllByRole("button", { name: /^Choose / })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual([
    choose("GitHub", "github.com"),
    choose("GitHub", "gist.github.com"),
  ]);
  await userEvent.click(
    view.getByRole("button", { name: choose("GitHub", "gist.github.com") }),
  );
  await waitFor(() =>
    expect(sent("onepassword_pick_answer")).toEqual([
      { fill: FILL, key: "k2", remember: false },
    ]),
  );
});

test("with no offers it says so for the site and offers only Close", async () => {
  invokeHandler = shell({
    onepassword_session: pick([]),
    onepassword_pick_answer: CLOSED,
  });
  const view = render(<OnePasswordPicker />);
  await view.findByText(
    "1Password has no login saved for https://login.github.com.",
  );
  const buttons = view.getAllByRole("button");
  expect(buttons.map((button) => button.textContent)).toEqual(["Close"]);
  await userEvent.click(buttons[0] as HTMLElement);
  await waitFor(() =>
    expect(sent("onepassword_pick_answer")).toEqual([
      { fill: FILL, key: null, remember: false },
    ]),
  );
});

test("with no offers it points to Take over for a site that signs in another way", async () => {
  invokeHandler = shell({ onepassword_session: pick([]) });
  const view = render(<OnePasswordPicker />);
  await view.findByText(
    "1Password has no login saved for https://login.github.com.",
  );
  expect(view.container.textContent).toContain("Google");
  expect(view.container.textContent).toContain("Take over");
});

test("with logins but none with a password it says so, not that none is saved, and points to Take over", async () => {
  invokeHandler = shell({
    onepassword_session: pick([], { noneWithPassword: true }),
    onepassword_pick_answer: CLOSED,
  });
  const view = render(<OnePasswordPicker />);
  await view.findByText(
    "1Password has no login with a password for https://login.github.com.",
  );
  expect(view.container.textContent).not.toContain("no login saved");
  expect(view.container.textContent).toContain("Google");
  expect(view.container.textContent).toContain("Take over");
  const buttons = view.getAllByRole("button");
  expect(buttons.map((button) => button.textContent)).toEqual(["Close"]);
  await userEvent.click(buttons[0] as HTMLElement);
  await waitFor(() =>
    expect(sent("onepassword_pick_answer")).toEqual([
      { fill: FILL, key: null, remember: false },
    ]),
  );
});

test("an item's title is shown as text, never as markup", async () => {
  const title = "<img src=x onerror=alert(1)>";
  invokeHandler = shell({
    onepassword_session: pick([{ key: "k1", title, host: "github.com" }]),
  });
  const view = render(<OnePasswordPicker />);
  const shown = await view.findByText(title);
  expect(document.querySelector("img")).toBeNull();
  expect(shown.childNodes).toHaveLength(1);
  expect(shown.firstChild?.nodeType).toBe(Node.TEXT_NODE);
  expect(shown.firstChild?.nodeValue).toBe(title);
});

test("a refusal after Continue shows its sentence with the steps", async () => {
  invokeHandler = shell({
    onepassword_session: begin("my.1password.com"),
    onepassword_begin_answer: refused(NOT_ENABLED),
  });
  const view = render(<OnePasswordPicker />);
  await userEvent.click(await view.findByRole("button", { name: "Continue" }));
  await view.findByText(NOT_ENABLED);
  expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
});

test("a session that opens on a refusal shows it too", async () => {
  invokeHandler = shell({ onepassword_session: refused(NOT_ENABLED) });
  const view = render(<OnePasswordPicker />);
  await view.findByText(NOT_ENABLED);
});

test("buttons hold while the desktop waits on 1Password", async () => {
  const answer = held();
  invokeHandler = async (command) => {
    if (command === "onepassword_session") return begin("my.1password.com");
    if (command === "onepassword_begin_answer") return answer.answer;
    return null;
  };
  const view = render(<OnePasswordPicker />);
  await userEvent.click(await view.findByRole("button", { name: "Continue" }));
  expect((await view.findByRole("status")).textContent).toBe(
    "Waiting for 1Password…",
  );
  const buttons = view.queryAllByRole("button");
  expect(buttons.map((button) => button.textContent)).toContain(
    "Use a different account",
  );
  for (const button of buttons)
    expect((button as HTMLButtonElement).disabled).toBe(true);
  answer.give(pick([{ key: "k1", title: "GitHub", host: "github.com" }]));
  await view.findByText("GitHub");
  expect(sent("onepassword_begin_answer")).toHaveLength(1);
});

test("a second press before the window redraws sends nothing more", async () => {
  const answer = held();
  invokeHandler = async (command) => {
    if (command === "onepassword_session") return begin("my.1password.com");
    if (command === "onepassword_begin_answer") return answer.answer;
    return null;
  };
  const view = render(<OnePasswordPicker />);
  const next = await view.findByRole("button", { name: "Continue" });
  const form = next.closest("form") as HTMLFormElement;
  // A double click, or Enter right after Continue: both land before React draws `waiting`.
  next.click();
  form.requestSubmit();
  next.click();
  expect(sent("onepassword_begin_answer")).toEqual([
    { fill: FILL, account: "my.1password.com" },
  ]);
  answer.give(CLOSED);
  await view.findByText(ENDED, { exact: false });
});

test("buttons hold while the desktop takes the pick or the Forget", async () => {
  for (const command of ["onepassword_pick_answer", "onepassword_forget"]) {
    const answer = held();
    invokeHandler = async (asked) => {
      if (asked === "onepassword_session")
        return pick([{ key: "k1", title: "GitHub", host: "github.com" }], {
          rememberedEntry: true,
        });
      if (asked === command) return answer.answer;
      return null;
    };
    const view = render(<OnePasswordPicker />);
    await view.findByText("GitHub");
    await userEvent.click(
      view.getByRole("button", {
        name:
          command === "onepassword_forget"
            ? `Forget the login remembered for ${SITE}`
            : choose("GitHub", "github.com"),
      }),
    );
    await waitFor(() => expect(sent(command)).toHaveLength(1));
    for (const button of view.getAllByRole("button"))
      expect((button as HTMLButtonElement).disabled).toBe(true);
    expect((view.getByRole("checkbox") as HTMLInputElement).disabled).toBe(
      true,
    );
    await userEvent.click(view.getByRole("button", { name: "Cancel" }));
    expect(sent("onepassword_pick_answer")).toHaveLength(
      command === "onepassword_pick_answer" ? 1 : 0,
    );
    answer.give(CLOSED);
    await view.findByText(ENDED, { exact: false });
    cleanup();
    invokeCalls.length = 0;
  }
});

test("a closed session says the fill ended", async () => {
  invokeHandler = shell({ onepassword_session: CLOSED });
  const closed = render(<OnePasswordPicker />);
  await closed.findByText(ENDED, { exact: false });
  expect(closed.queryAllByRole("button")).toHaveLength(0);
});

test("a session the desktop refuses to show says the fill ended, and goes to the Desktop log", async () => {
  invokeHandler = async (command) => {
    if (command === "page_error") return null;
    throw "Only OpenBot Desktop's 1Password window may ask this.";
  };
  const refusedView = render(<OnePasswordPicker />);
  await refusedView.findByText(ENDED, { exact: false });
  expect(refusedView.container.textContent).not.toContain("Only OpenBot");
  await waitFor(() =>
    expect(reported()).toEqual([
      "failed command: 1Password window: onepassword_session was refused: Only OpenBot Desktop's 1Password window may ask this.",
    ]),
  );
});

test("a reply that is not a session says the fill ended, and goes to the Desktop log", async () => {
  const replies: [unknown, string][] = [
    [null, "not an object (null)"],
    [{ fill: FILL, step: "finished" }, "an unknown step"],
    [{ step: "closed" }, "closed step: fill is undefined"],
    [
      { fill: FILL, step: "pick", site: SITE },
      "pick step: offers is undefined, passwordManager is undefined, rememberedEntry is undefined, noneWithPassword is undefined",
    ],
  ];
  for (const [reply, said] of replies) {
    invokeHandler = shell({ onepassword_session: reply });
    const view = render(<OnePasswordPicker />);
    await view.findByText(ENDED, { exact: false });
    await waitFor(() =>
      expect(reported()).toContain(
        `failed command: 1Password window: onepassword_session answered with no session: ${said}`,
      ),
    );
    cleanup();
  }
});

test("a refused begin or pick answer shows the session the desktop shows now, and goes to the Desktop log", async () => {
  for (const command of [
    "onepassword_begin_answer",
    "onepassword_pick_answer",
  ]) {
    const first =
      command === "onepassword_begin_answer"
        ? begin("my.1password.com")
        : pick([{ key: "k1", title: "GitHub", host: "github.com" }]);
    let reads = 0;
    invokeHandler = async (asked) => {
      if (asked === "page_error") return null;
      if (asked === "onepassword_session") {
        reads += 1;
        return reads === 1 ? first : refused(`${command} ${NOT_ENABLED}`);
      }
      if (asked === command) throw `join error in ${command}`;
      return null;
    };
    const view = render(<OnePasswordPicker />);
    await userEvent.click(
      await view.findByRole("button", {
        name:
          command === "onepassword_begin_answer"
            ? "Continue"
            : choose("GitHub", "github.com"),
      }),
    );
    await view.findByText(`${command} ${NOT_ENABLED}`);
    expect(sent("onepassword_session")).toHaveLength(2);
    expect(reported()).toContain(
      `failed command: 1Password window: ${command} was refused: join error in ${command}`,
    );
    cleanup();
    invokeCalls.length = 0;
  }
});

test("a refused answer whose session cannot be read again says the fill ended", async () => {
  let reads = 0;
  invokeHandler = async (command) => {
    if (command === "page_error") return null;
    if (command === "onepassword_session") {
      reads += 1;
      if (reads === 1) return begin("my.1password.com");
      throw "the second read failed";
    }
    throw "the answer failed";
  };
  const view = render(<OnePasswordPicker />);
  await userEvent.click(await view.findByRole("button", { name: "Continue" }));
  await view.findByText(ENDED, { exact: false });
  expect(reported()).toEqual([
    "failed command: 1Password window: onepassword_begin_answer was refused: the answer failed",
    "failed command: 1Password window: onepassword_session was refused: the second read failed",
  ]);
});

const REMEMBER = "Remember for https://login.github.com";

test("with the Password manager on, Choose sends whether to remember the login for the site", async () => {
  invokeHandler = shell({
    onepassword_session: pick([
      { key: "k1", title: "GitHub", host: "github.com" },
    ]),
    onepassword_pick_answer: CLOSED,
  });
  const view = render(<OnePasswordPicker />);
  const box = (await view.findByRole("checkbox", {
    name: REMEMBER,
  })) as HTMLInputElement;
  expect(box.checked).toBe(false);
  await userEvent.click(box);
  expect(box.checked).toBe(true);
  await userEvent.click(
    view.getByRole("button", { name: choose("GitHub", "github.com") }),
  );
  await waitFor(() =>
    expect(sent("onepassword_pick_answer")).toEqual([
      { fill: FILL, key: "k1", remember: true },
    ]),
  );

  cleanup();
  invokeCalls.length = 0;
  const plain = render(<OnePasswordPicker />);
  await userEvent.click(
    await plain.findByRole("button", { name: choose("GitHub", "github.com") }),
  );
  await waitFor(() =>
    expect(sent("onepassword_pick_answer")).toEqual([
      { fill: FILL, key: "k1", remember: false },
    ]),
  );
});

test("Cancel never asks to remember, even with the box ticked", async () => {
  invokeHandler = shell({
    onepassword_session: pick([
      { key: "k1", title: "GitHub", host: "github.com" },
    ]),
    onepassword_pick_answer: CLOSED,
  });
  const view = render(<OnePasswordPicker />);
  await userEvent.click(await view.findByRole("checkbox", { name: REMEMBER }));
  await userEvent.click(view.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(sent("onepassword_pick_answer")).toEqual([
      { fill: FILL, key: null, remember: false },
    ]),
  );
});

test("with the Password manager off, the Remember checkbox is hidden and Choose never asks to remember", async () => {
  invokeHandler = shell({
    onepassword_session: pick(
      [{ key: "k1", title: "GitHub", host: "github.com" }],
      { passwordManager: false },
    ),
    onepassword_pick_answer: CLOSED,
  });
  const view = render(<OnePasswordPicker />);
  await view.findByText("GitHub");
  expect(view.queryByRole("checkbox")).toBeNull();
  expect(view.container.textContent).not.toContain("Remember for");
  await userEvent.click(
    view.getByRole("button", { name: choose("GitHub", "github.com") }),
  );
  await waitFor(() =>
    expect(sent("onepassword_pick_answer")).toEqual([
      { fill: FILL, key: "k1", remember: false },
    ]),
  );
});

test("a remembered offer is marked, and the others are not", async () => {
  invokeHandler = shell({
    onepassword_session: pick([
      {
        key: "k2",
        title: "GitHub (work)",
        host: "github.com",
        remembered: true,
      },
      { key: "k1", title: "GitHub", host: "github.com" },
    ]),
  });
  const view = render(<OnePasswordPicker />);
  const rows = await view.findAllByRole("listitem");
  expect(
    rows.map((row) => [
      row.querySelector(".onepassword-offer-title")?.textContent,
      row.querySelector(".onepassword-offer-remembered")?.textContent ?? null,
    ]),
  ).toEqual([
    ["GitHub (work)", "Remembered"],
    ["GitHub", null],
  ]);
});

test("Forget shows only when an entry exists for the site, with the switch on or off", async () => {
  for (const passwordManager of [true, false]) {
    invokeHandler = shell({
      onepassword_session: pick(
        [{ key: "k1", title: "GitHub", host: "github.com" }],
        { passwordManager, rememberedEntry: true },
      ),
    });
    const view = render(<OnePasswordPicker />);
    await view.findByText("GitHub");
    expect(
      view.queryByRole("button", {
        name: `Forget the login remembered for ${SITE}`,
      }),
    ).not.toBeNull();
    cleanup();

    invokeHandler = shell({
      onepassword_session: pick(
        [{ key: "k1", title: "GitHub", host: "github.com" }],
        { passwordManager, rememberedEntry: false },
      ),
    });
    const none = render(<OnePasswordPicker />);
    await none.findByText("GitHub");
    expect(none.queryByRole("button", { name: /Forget/ })).toBeNull();
    cleanup();
  }
});

test("Forget sends the fill and the site, shows the session it returns, and clears the Remember tick", async () => {
  invokeHandler = shell({
    onepassword_session: pick(
      [{ key: "k1", title: "GitHub", host: "github.com", remembered: true }],
      { rememberedEntry: true },
    ),
    onepassword_forget: pick([
      { key: "k1", title: "GitHub", host: "github.com" },
      { key: "k3", title: "GitHub (old)", host: "github.com" },
    ]),
    onepassword_pick_answer: CLOSED,
  });
  const view = render(<OnePasswordPicker />);
  await userEvent.click(await view.findByRole("checkbox", { name: REMEMBER }));
  await userEvent.click(
    view.getByRole("button", {
      name: `Forget the login remembered for ${SITE}`,
    }),
  );
  await waitFor(() =>
    expect(sent("onepassword_forget")).toEqual([{ fill: FILL, site: SITE }]),
  );
  // The returned session: its second offer shows, and nothing is remembered or offered to forget.
  await view.findByText("GitHub (old)");
  expect(view.queryByRole("button", { name: /Forget/ })).toBeNull();
  expect(view.container.textContent).not.toContain("Remembered");
  expect(
    (view.getByRole("checkbox", { name: REMEMBER }) as HTMLInputElement)
      .checked,
  ).toBe(false);
  expect(sent("onepassword_pick_answer")).toHaveLength(0);
  // So the next Choose does not remember again the login just forgotten.
  await userEvent.click(
    view.getByRole("button", { name: choose("GitHub", "github.com") }),
  );
  await waitFor(() =>
    expect(sent("onepassword_pick_answer")).toEqual([
      { fill: FILL, key: "k1", remember: false },
    ]),
  );
});

test("a refused Forget keeps the pick, says so, and goes to the Desktop log", async () => {
  const session = pick(
    [{ key: "k1", title: "GitHub", host: "github.com", remembered: true }],
    { rememberedEntry: true },
  );
  invokeHandler = refusing(
    { onepassword_session: session, onepassword_pick_answer: CLOSED },
    {
      onepassword_forget:
        "OpenBot Desktop couldn't forget the login. Try again.",
    },
  );
  const view = render(<OnePasswordPicker />);
  await userEvent.click(
    await view.findByRole("button", {
      name: `Forget the login remembered for ${SITE}`,
    }),
  );
  await view.findByText(`Couldn't forget the login for ${SITE}.`);
  expect(view.container.textContent).not.toContain(ENDED);
  expect(view.container.textContent).toContain("Remembered");
  // The page asked what the desktop shows now, and it is still this fill's pick for the site.
  expect(sent("onepassword_session")).toHaveLength(2);
  await waitFor(() =>
    expect(reported()).toContain(
      "failed command: 1Password window: onepassword_forget was refused: OpenBot Desktop couldn't forget the login. Try again.",
    ),
  );
  // The pick still answers.
  const forget = view.getByRole("button", {
    name: `Forget the login remembered for ${SITE}`,
  }) as HTMLButtonElement;
  expect(forget.disabled).toBe(false);
  await userEvent.click(
    view.getByRole("button", { name: choose("GitHub", "github.com") }),
  );
  await waitFor(() =>
    expect(sent("onepassword_pick_answer")).toEqual([
      { fill: FILL, key: "k1", remember: false },
    ]),
  );
  await view.findByText(ENDED, { exact: false });
});

test("with no offers, Forget still shows when an entry exists, and Remember does not", async () => {
  invokeHandler = shell({
    onepassword_session: pick([], { rememberedEntry: true }),
  });
  const view = render(<OnePasswordPicker />);
  await view.findByText(
    "1Password has no login saved for https://login.github.com.",
  );
  expect(view.queryByRole("checkbox")).toBeNull();
  expect(
    view
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent),
  ).toEqual([`Forget the login remembered for ${SITE}`, "Close"]);
});

test("a refused Forget shows what the desktop shows now when that is no longer this fill's pick", async () => {
  const session = pick(
    [{ key: "k1", title: "GitHub", host: "github.com", remembered: true }],
    { rememberedEntry: true },
  );
  const later = pick([{ key: "k9", title: "GitLab", host: "gitlab.com" }], {
    fill: FILL + 1,
  });
  // The same fill, now at another site's pick: not the pick the Forget was for.
  const otherSite = {
    ...pick([{ key: "k9", title: "GitLab", host: "gitlab.com" }]),
    site: "https://gitlab.com",
  };
  // The desktop refuses with one of its two sentences; the page logs each once per load.
  const logged = new Set<string>();
  for (const [now, refusal] of [
    [CLOSED, "The 1Password window no longer shows this fill."],
    [later, "The 1Password window does not show this site."],
    [otherSite, "The 1Password window does not show this site."],
  ] as const) {
    let reads = 0;
    invokeHandler = async (command) => {
      if (command === "page_error") return null;
      if (command === "onepassword_session") {
        reads += 1;
        return reads === 1 ? session : now;
      }
      if (command === "onepassword_forget") throw refusal;
      return null;
    };
    const view = render(<OnePasswordPicker />);
    await userEvent.click(
      await view.findByRole("button", {
        name: `Forget the login remembered for ${SITE}`,
      }),
    );
    if (now === CLOSED) await view.findByText(ENDED, { exact: false });
    else await view.findByText("GitLab");
    expect(view.container.textContent).not.toContain("Couldn't forget");
    expect(view.container.textContent).not.toContain("Remembered");
    expect(view.queryByRole("alert")).toBeNull();
    expect(sent("onepassword_session")).toHaveLength(2);
    if (!logged.has(refusal))
      await waitFor(() =>
        expect(reported()).toContain(
          `failed command: 1Password window: onepassword_forget was refused: ${refusal}`,
        ),
      );
    logged.add(refusal);
    cleanup();
    invokeCalls.length = 0;
  }
});

test("a malformed reply goes to the Desktop log by its shape, never its titles, hosts, site or account", async () => {
  const replies: [unknown, string][] = [
    [
      {
        fill: FILL,
        step: "pick",
        site: SITE,
        account: "me@x",
        offers: [
          {
            key: "k1",
            title: "Secret Bank",
            host: "bank.example",
            remembered: true,
          },
          { key: "k2", title: 3, host: "bank.example", remembered: false },
        ],
        passwordManager: true,
        noneWithPassword: false,
      },
      "pick step (2 offers): offers[1].title is number, rememberedEntry is undefined",
    ],
    [
      {
        fill: FILL,
        step: "begin",
        site: SITE,
        requestedBy: 5,
        account: "me@x",
      },
      "begin step: requestedBy is number",
    ],
    [
      {
        fill: FILL,
        step: "begin",
        site: SITE,
        requestedBy: "openbot.example.com",
        account: 5,
      },
      "begin step: account is number",
    ],
    [
      { fill: FILL, step: "refused", sentence: 3 },
      "refused step: sentence is number",
    ],
    [
      {
        ...pick([]),
        offers: [
          {
            key: "k1",
            title: "Secret Bank",
            host: "bank.example",
            remembered: "yes",
          },
        ],
      },
      "pick step (1 offers): offers[0].remembered is string",
    ],
  ];
  for (const [reply, shape] of replies) {
    invokeHandler = shell({ onepassword_session: reply });
    const view = render(<OnePasswordPicker />);
    await view.findByText(ENDED, { exact: false });
    await waitFor(() => expect(reported()).toHaveLength(1));
    const [line] = reported();
    for (const secret of ["Secret Bank", "bank.example", "me@x", SITE, "k1"])
      expect(line).not.toContain(secret);
    expect(line).toBe(
      `failed command: 1Password window: onepassword_session answered with no session: ${shape}`,
    );
    cleanup();
    invokeCalls.length = 0;
  }
});

test("a pick that says none has a password but still lists offers says the fill ended, and goes to the Desktop log", async () => {
  invokeHandler = shell({
    onepassword_session: pick(
      [{ key: "k1", title: "Secret Bank", host: "bank.example" }],
      { noneWithPassword: true },
    ),
  });
  const view = render(<OnePasswordPicker />);
  await view.findByText(ENDED, { exact: false });
  expect(view.queryByText("Secret Bank")).toBeNull();
  await waitFor(() =>
    expect(reported()).toContain(
      "failed command: 1Password window: onepassword_session answered with no session: pick step (1 offers): noneWithPassword is true with offers",
    ),
  );
});

test("a refused Continue after Use a different account keeps the account typed, says so, and Continue sends it again", async () => {
  let reads = 0;
  let answers = 0;
  invokeHandler = async (command) => {
    if (command === "page_error") return null;
    if (command === "onepassword_session") {
      reads += 1;
      return begin("Family");
    }
    if (command === "onepassword_begin_answer") {
      answers += 1;
      if (answers === 1) throw "the different account step was refused";
      return pick([]);
    }
    return null;
  };
  const view = render(<OnePasswordPicker />);
  await userEvent.click(
    await view.findByRole("button", { name: "Use a different account" }),
  );
  await userEvent.type(view.getByLabelText("Which 1Password account?"), "Work");
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(reads).toBe(2));
  expect((await view.findByRole("alert")).textContent).toBe(CONTINUE_FAILED);
  const field = view.getByLabelText(
    "Which 1Password account?",
  ) as HTMLInputElement;
  expect(field.value).toBe("Work");
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(view.container.textContent).not.toContain("1Password account: Family");
  await userEvent.setup({ document }).keyboard("{Enter}");
  await waitFor(() =>
    expect(sent("onepassword_begin_answer")).toEqual([
      { fill: FILL, account: "Work" },
      { fill: FILL, account: "Work" },
    ]),
  );
  await view.findByText(
    "1Password has no login saved for https://login.github.com.",
  );
  expect(view.queryByRole("alert")).toBeNull();
});

test("Use a different account after a refused Continue clears the alert", async () => {
  let reads = 0;
  invokeHandler = async (command) => {
    if (command === "page_error") return null;
    if (command === "onepassword_session") {
      reads += 1;
      return begin("Family");
    }
    throw "the account step was refused";
  };
  const view = render(<OnePasswordPicker />);
  await userEvent.click(await view.findByRole("button", { name: "Continue" }));
  await waitFor(() => expect(reads).toBe(2));
  expect((await view.findByRole("alert")).textContent).toBe(CONTINUE_FAILED);
  await userEvent.click(
    await view.findByRole("button", { name: "Use a different account" }),
  );
  const field = view.getByLabelText(
    "Which 1Password account?",
  ) as HTMLInputElement;
  expect(field.value).toBe("");
  expect(view.queryByRole("alert")).toBeNull();
  await userEvent.type(field, "Work");
  expect(view.queryByRole("alert")).toBeNull();
});

test("typing another account after a refused Continue clears the alert, with no account on record", async () => {
  let reads = 0;
  invokeHandler = async (command) => {
    if (command === "page_error") return null;
    if (command === "onepassword_session") {
      reads += 1;
      return begin(null);
    }
    if (command === "onepassword_begin_answer") throw { sentence: TOO_LONG };
    return null;
  };
  const view = render(<OnePasswordPicker />);
  const field = (await view.findByLabelText(
    "Which 1Password account?",
  )) as HTMLInputElement;
  await userEvent.type(field, "Wrok");
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(reads).toBe(2));
  expect((await view.findByRole("alert")).textContent).toBe(TOO_LONG);
  // No "Use a different account" here: the field is the only way to change the account.
  expect(
    view.queryByRole("button", { name: "Use a different account" }),
  ).toBeNull();
  await userEvent.type(field, "{Backspace}");
  expect(field.value).toBe("Wro");
  expect(view.queryByRole("alert")).toBeNull();
});

test("a second Continue clears the last refusal while the desktop takes it", async () => {
  let reads = 0;
  let answers = 0;
  const second = held();
  invokeHandler = async (command) => {
    if (command === "page_error") return null;
    if (command === "onepassword_session") {
      reads += 1;
      return begin("Family");
    }
    if (command === "onepassword_begin_answer") {
      answers += 1;
      if (answers === 1) throw "the account step was refused";
      return second.answer;
    }
    return null;
  };
  const view = render(<OnePasswordPicker />);
  await userEvent.click(await view.findByRole("button", { name: "Continue" }));
  await waitFor(() => expect(reads).toBe(2));
  expect((await view.findByRole("alert")).textContent).toBe(CONTINUE_FAILED);
  const next = view.getByRole("button", { name: "Continue" });
  await waitFor(() => expect((next as HTMLButtonElement).disabled).toBe(false));
  await userEvent.click(next);
  await waitFor(() => expect(sent("onepassword_begin_answer")).toHaveLength(2));
  await waitFor(() =>
    expect(view.getByRole("status").textContent).toBe("Waiting for 1Password…"),
  );
  expect(view.queryByRole("alert")).toBeNull();
  second.give(pick([]));
  await view.findByText(
    "1Password has no login saved for https://login.github.com.",
  );
});

test("the account step's live region is there before the wait, and only its text changes", async () => {
  let reads = 0;
  const answer = held();
  invokeHandler = async (command) => {
    if (command === "page_error") return null;
    if (command === "onepassword_session") {
      reads += 1;
      return begin("Family");
    }
    if (command === "onepassword_begin_answer") return answer.answer;
    return null;
  };
  const view = render(<OnePasswordPicker />);
  await view.findByRole("button", { name: "Continue" });
  // A polite live region announces a change to its text, not one that arrives with it.
  const status = view.getByRole("status");
  expect(status.textContent).toBe("");
  // Empty, with no text node: the stylesheet's `:empty` gives it no room.
  expect(status.matches(":empty")).toBe(true);
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(status.textContent).toBe("Waiting for 1Password…"),
  );
  expect(view.getByRole("status")).toBe(status);
  answer.refuse("the account step was refused");
  await waitFor(() => expect(reads).toBe(2));
  await view.findByRole("alert");
  await waitFor(() => expect(status.textContent).toBe(""));
  expect(status.matches(":empty")).toBe(true);
  expect(view.getByRole("status")).toBe(status);
  expect(status.isConnected).toBe(true);
});

test("a refused Continue shows the next fill's account step when the desktop now shows that", async () => {
  let reads = 0;
  invokeHandler = async (command, args) => {
    if (command === "page_error") return null;
    if (command === "onepassword_session") {
      reads += 1;
      return reads === 1
        ? begin("Family")
        : { ...begin("Work"), fill: FILL + 1 };
    }
    if (command === "onepassword_begin_answer") {
      if ((args as { fill: number }).fill === FILL)
        throw "the account step was refused";
      return CLOSED;
    }
    return null;
  };
  const view = render(<OnePasswordPicker />);
  await userEvent.click(await view.findByRole("button", { name: "Continue" }));
  await view.findByText("Work");
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.container.textContent).not.toContain("Family");
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  await waitFor(() =>
    expect(sent("onepassword_begin_answer")).toEqual([
      { fill: FILL, account: "Family" },
      { fill: FILL + 1, account: "Work" },
    ]),
  );
});

test("a refused Cancel at the account step never says Continue failed", async () => {
  let reads = 0;
  invokeHandler = async (command) => {
    if (command === "page_error") return null;
    if (command === "onepassword_session") {
      reads += 1;
      return begin("Family");
    }
    throw "the account step was refused";
  };
  const view = render(<OnePasswordPicker />);
  await userEvent.click(await view.findByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(reads).toBe(2));
  await waitFor(() =>
    expect(
      (view.getByRole("button", { name: "Continue" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false),
  );
  expect(view.queryByRole("alert")).toBeNull();
  expect(sent("onepassword_begin_answer")).toEqual([
    { fill: FILL, account: null },
  ]);
});

// At the end of the file: its refusal goes to the Desktop log, which takes only so many reports a
// load.
test("after a refused Continue, the account step comes back with Continue focused", async () => {
  let reads = 0;
  invokeHandler = async (command) => {
    if (command === "page_error") return null;
    if (command === "onepassword_session") {
      reads += 1;
      return begin("Family");
    }
    throw "the account step was refused";
  };
  const view = render(<OnePasswordPicker />);
  await userEvent.click(await view.findByRole("button", { name: "Continue" }));
  await waitFor(() => expect(reads).toBe(2));
  await waitFor(() =>
    expect(document.activeElement).toBe(
      view.getByRole("button", { name: "Continue" }),
    ),
  );
});

// Also last, for the same reason: each refusal below goes to the Desktop log too.
const UNAVAILABLE = "This copy of OpenBot Desktop can't fill from 1Password.";

test("a session the desktop refuses with its sentence shows that sentence, not that the fill ended", async () => {
  invokeHandler = async (command) => {
    if (command === "page_error") return null;
    throw { sentence: UNAVAILABLE };
  };
  const view = render(<OnePasswordPicker />);
  await view.findByText(UNAVAILABLE);
  expect(view.container.textContent).not.toContain(ENDED);
  expect(view.queryAllByRole("button")).toHaveLength(0);
});

test("a Continue refused because fills were turned off shows the desktop's sentence", async () => {
  let off = false;
  invokeHandler = async (command) => {
    if (command === "page_error") return null;
    if (off) throw { sentence: UNAVAILABLE };
    if (command === "onepassword_begin_answer") {
      off = true;
      throw { sentence: UNAVAILABLE };
    }
    return begin("my.1password.com");
  };
  const view = render(<OnePasswordPicker />);
  await userEvent.click(await view.findByRole("button", { name: "Continue" }));
  await view.findByText(UNAVAILABLE);
  expect(view.container.textContent).not.toContain(ENDED);
  expect(view.queryAllByRole("button")).toHaveLength(0);
});

test("a Forget refused with the desktop's sentence keeps the pick and shows that sentence", async () => {
  const session = pick(
    [{ key: "k1", title: "GitHub", host: "github.com", remembered: true }],
    { rememberedEntry: true },
  );
  const COULD_NOT = "OpenBot Desktop couldn't forget the login. Try again.";
  invokeHandler = async (command) => {
    if (command === "onepassword_forget") throw { sentence: COULD_NOT };
    if (command === "onepassword_session") return session;
    return null;
  };
  const view = render(<OnePasswordPicker />);
  await userEvent.click(
    await view.findByRole("button", {
      name: `Forget the login remembered for ${SITE}`,
    }),
  );
  expect((await view.findByRole("alert")).textContent).toBe(COULD_NOT);
  expect(view.container.textContent).toContain("Remembered");
});

test("a Forget refused with the desktop's sentence is cleared once the person answers again", async () => {
  const session = pick(
    [{ key: "k1", title: "GitHub", host: "github.com", remembered: true }],
    { rememberedEntry: true },
  );
  const COULD_NOT = "OpenBot Desktop couldn't forget the login. Try again.";
  const again = held();
  let forgets = 0;
  invokeHandler = async (command) => {
    if (command === "onepassword_forget") {
      forgets += 1;
      if (forgets === 1) throw { sentence: COULD_NOT };
      return again.answer;
    }
    if (command === "onepassword_session") return session;
    return null;
  };
  const view = render(<OnePasswordPicker />);
  const forget = await view.findByRole("button", {
    name: `Forget the login remembered for ${SITE}`,
  });
  await userEvent.click(forget);
  expect((await view.findByRole("alert")).textContent).toBe(COULD_NOT);
  await waitFor(() =>
    expect((forget as HTMLButtonElement).disabled).toBe(false),
  );
  await userEvent.click(forget);
  await waitFor(() => expect(sent("onepassword_forget")).toHaveLength(2));
  expect(view.queryByRole("alert")).toBeNull();
  again.give(pick([{ key: "k1", title: "GitHub", host: "github.com" }]));
  // The pick the desktop shows now has nothing remembered. (A text check: a query by role and
  // name over the whole list is slow enough here to run past the test's time.)
  await waitFor(() =>
    expect(view.container.textContent).not.toContain("Remembered"),
  );
  expect(view.queryByRole("alert")).toBeNull();
});
