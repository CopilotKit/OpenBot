import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  HeldConfiguration,
  ModelChoice,
  Provider,
} from "./ProviderPicker";

const providers: Provider[] = [
  {
    id: "openai",
    name: "OpenAI",
    summary: "Use ChatGPT.",
    logins: ["plan", "api-key"],
    mark: null,
    caution: null,
  },
  {
    id: "anthropic",
    name: "Anthropic",
    summary: "Use Claude.",
    logins: ["plan", "api-key"],
    mark: null,
    caution: null,
  },
];

const endpointProviders: Provider[] = [
  {
    id: "openai-compatible",
    name: "OpenAI-compatible",
    summary: "Use your own endpoint.",
    logins: ["endpoint"],
    mark: null,
    caution: null,
  },
];

const cloudProviders = [
  {
    id: "google",
    name: "Google Gemini",
    // Gemini takes an API key only: no sign-in.
    signsInWith: null,
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    model: "gemini-3.8-flash",
    keyUrl: "https://aistudio.google.com/apikey",
    keyLink: "Get a Google Gemini API key",
  },
  {
    id: "xai",
    name: "Grok",
    signsInWith: "Grok",
    baseUrl: "https://api.x.ai/v1",
    model: "grok-4.7",
    keyUrl: "https://console.x.ai/",
    // The article goes by the sound of the name: "a Grok", "an OpenRouter".
    keyLink: "Get a Grok API key",
  },
];

/** Signs in through loopback PKCE OAuth that mints an API key, then uses it like a typed one. */
const trustedRouter = {
  id: "trustedrouter",
  name: "TrustedRouter",
  baseUrl: "https://api.trustedrouter.com/v1",
  model: "anthropic/claude-sonnet-5.5",
  keyUrl: "https://trustedrouter.com/console/api-keys",
  keyLink: "Get a TrustedRouter API key",
};

/** A hosted endpoint with an API key and no sign-in. */
const privatemode = {
  id: "privatemode",
  name: "Privatemode AI",
  baseUrl: "https://proxyless-api.privatemode.ai/v1",
  model: "glm-latest",
  keyUrl: "https://portal.privatemode.ai",
  keyLink: "Get a Privatemode AI API key",
};

/** A router with an address of its own: its key alone, like TrustedRouter. Shown first. */
const openRouter = {
  id: "openrouter",
  name: "OpenRouter",
  baseUrl: "https://openrouter.ai/api/v1",
  model: "anthropic/claude-sonnet-5.5",
  keyUrl: "https://openrouter.ai/keys",
  keyLink: "Get an OpenRouter API key",
};

/** One address per AWS Region: the region and a Bedrock API key. Behind Show more, last. */
const bedrock = {
  id: "bedrock",
  name: "Amazon Bedrock",
  model: "global.anthropic.claude-sonnet-5-5",
  keyUrl:
    "https://console.aws.amazon.com/bedrock/home#/api-keys/long-term/create",
  keyLink: "Get an Amazon Bedrock API key",
};

/** A proxy at an address of the person's own: the address, a model, and a key if it needs one. */
const liteLlm: Provider = {
  id: "litellm",
  name: "LiteLLM",
  summary: "Use your own LiteLLM proxy for models from many providers.",
  logins: ["endpoint"],
  mark: null,
  caution: null,
};

const keyOnly = (provider: { id: string; name: string }): Provider => ({
  id: provider.id,
  name: provider.name,
  summary: "Use an API key.",
  logins: ["endpoint"],
  mark: null,
  caution: null,
});

/** In `provider::catalogue`'s order: the six shown first, then the rest. */
const allProviders: Provider[] = [
  ...providers,
  ...[...cloudProviders, openRouter].map(keyOnly),
  ...endpointProviders,
  liteLlm,
  ...[trustedRouter, privatemode].map(keyOnly),
];

type Invoke = (command: string, args?: unknown) => Promise<unknown>;

let invokeCalls: Array<{ command: string; args?: unknown }> = [];
let invokeHandler: Invoke = async () => {
  throw new Error("invoke handler was not installed");
};

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => {
    invokeCalls.push({ command, args });
    return invokeHandler(command, args);
  },
}));

// The window's event listeners, by event, so a test can say what the native side reports.
const listeners = new Map<string, (event: { payload: unknown }) => void>();

mock.module("@tauri-apps/api/event", () => ({
  listen: async (
    name: string,
    handler: (event: { payload: unknown }) => void,
  ) => {
    listeners.set(name, handler);
    return () => listeners.delete(name);
  },
}));

mock.module("./Mark", () => ({
  Mark: ({ name }: { name: string }) => <span>{name}</span>,
  // The mark a "Sign in with" button carries, by the id it was given. The real one draws that
  // vendored file, which needs Vite's glob.
  ButtonMark: ({ id }: { id: string | null }) =>
    id ? <img alt="" data-mark={id} /> : null,
  // A cloud's mark, named, as OpenBot for Business's Self-Hosted row lists them.
  MarkImage: ({ id, name }: { id: string; name: string }) => (
    <img alt={name} data-mark={id} />
  ),
}));

const { ProviderPicker, recordedModel } = await import("./ProviderPicker");

beforeAll(() =>
  GlobalRegistrator.register({
    settings: { navigation: { disableChildPageNavigation: true } },
  }),
);
afterEach(() => {
  invokeCalls = [];
  cleanup();
});
afterAll(() => GlobalRegistrator.unregister());

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function renderPicker(onChoose: (choice: unknown) => void = () => {}) {
  let view!: ReturnType<typeof render>;

  await act(async () => {
    view = render(
      <ProviderPicker
        chosen={null}
        held={{}}
        root=" /tmp/openbot-provider-root "
        onBack={() => {}}
        onChoose={onChoose}
      />,
    );
  });

  return view;
}

async function renderPickerWithHeld(
  held: HeldConfiguration,
  onChoose: (choice: unknown) => void = () => {},
) {
  let view!: ReturnType<typeof render>;

  await act(async () => {
    view = render(
      <ProviderPicker
        chosen={null}
        held={held}
        root=" /tmp/openbot-provider-root "
        onBack={() => {}}
        onChoose={onChoose}
      />,
    );
  });

  return view;
}

/**
 * A provider's row, as a person finds it: in the list, or behind Show more, which is pressed for it
 * as a person would.
 */
async function findRow(view: ReturnType<typeof render>, name: RegExp) {
  await view.findAllByRole("radio");
  const shown = view.queryByRole("radio", { name });
  if (shown) return shown;
  const more = view.getByRole("button", { name: "Show more" });
  await userEvent.click(more);
  return view.getByRole("radio", { name });
}

/** Chooses a provider row, going back to the whole list first when one is already chosen. */
async function pick(view: ReturnType<typeof render>, name: RegExp) {
  const change = view.queryByRole("button", {
    name: "Choose a different provider",
  });
  if (change) await userEvent.click(change);
  await userEvent.click(await findRow(view, name));
}

test("provider catalogue scrolls separately from the anchored selection and actions", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return allProviders;
    throw new Error(`unexpected command ${command}`);
  };
  const view = render(
    <ProviderPicker
      chosen={null}
      held={{}}
      root="/tmp/openbot-provider-root"
      onBack={() => {}}
      onChoose={() => {}}
      failure={<p>Start needs another attempt.</p>}
      status={<p>Setting up OpenBot meanwhile.</p>}
    />,
  );
  await view.findByRole("radio", { name: /^OpenAI-compatible/ });
  const sheet = view
    .getByRole("heading", { name: "Connect your AI" })
    .closest<HTMLElement>(".sheet");
  const body = sheet?.querySelector<HTMLElement>(":scope > .setup-body");
  const footer = view
    .getByRole("button", { name: "Continue" })
    .closest<HTMLElement>(".setup-footer");
  if (!sheet || !body || !footer) {
    throw new Error("Provider layout must have a sheet, body and footer.");
  }
  expect(sheet.classList.contains("provider-layout")).toBe(true);
  expect(
    sheet?.querySelector(":scope > .setup-header-block h1"),
  ).not.toBeNull();
  expect(body).not.toBeNull();
  expect(footer?.parentElement).toBe(sheet);
  expect(
    view.getByRole("button", { name: "Back" }).closest(".setup-footer"),
  ).toBe(footer);
  expect(view.getByText("Setting up OpenBot meanwhile.").parentElement).toBe(
    footer,
  );
  expect(view.getByText("Start needs another attempt.").parentElement).toBe(
    body,
  );
  expect(
    view.getByRole("group", { name: "Model provider" }).parentElement,
  ).toBe(body);
  expect(body?.querySelector(".setup-panel")).toBeNull();

  body.scrollTop = 100;
  await pick(view, /^OpenAI-compatible/);
  expect(body.scrollTop).toBe(0);
  expect(
    document.activeElement ===
      view.getByRole("radio", { name: /^OpenAI-compatible/ }),
  ).toBe(true);
  expect(
    view
      .getByRole("group", { name: "Model provider" })
      .closest(".setup-provider-identity")?.parentElement,
  ).toBe(sheet);
  expect(
    view
      .getByLabelText("Base URL")
      .closest(".setup-content.setup-panel.chosen-provider")?.parentElement,
  ).toBe(body);
  await userEvent.click(view.getByText("Advanced compatible endpoint options"));
  expect(
    view
      .getByLabelText("Container Base URL, if different")
      .closest(".setup-body"),
  ).toBe(body);
  await userEvent.click(
    view.getByRole("button", { name: "Choose a different provider" }),
  );
  expect(
    view.getByRole("group", { name: "Model provider" }).parentElement,
  ).toBe(body);
  expect(body?.querySelector(".setup-panel")).toBeNull();
  expect(
    view.getByRole("button", { name: "Continue" }).closest(".setup-footer"),
  ).toBe(footer);
});

for (const returnKey of ["{Enter}", "{Escape}"]) {
  test(`returning to the catalogue with ${returnKey} restores the previous provider focus`, async () => {
    invokeHandler = async (command) => {
      if (command === "providers") return providers;
      throw new Error(`unexpected command ${command}`);
    };
    const choices: unknown[] = [];
    const view = await renderPicker((choice) => choices.push(choice));
    const user = userEvent.setup({ document });

    // Repeat with both providers: the return target must follow the latest choice.
    for (const name of [/^Anthropic/, /^OpenAI/, /^Anthropic/]) {
      const radio = await view.findByRole("radio", { name });
      radio.focus();
      await user.keyboard(" ");
      expect(document.activeElement === view.getByRole("radio", { name })).toBe(
        true,
      );
      expect(view.getAllByRole("radio")).toHaveLength(1);
      expect(
        view
          .getByRole("tab", { name: "Sign in with my plan" })
          .getAttribute("aria-selected"),
      ).toBe("true");

      view.getByRole("button", { name: "Choose a different provider" }).focus();
      await user.keyboard(returnKey);
      expect(view.getAllByRole("radio")).toHaveLength(providers.length);
      expect(document.activeElement === view.getByRole("radio", { name })).toBe(
        true,
      );
      expect(
        view
          .getAllByRole("radio")
          .every((input) => !(input as HTMLInputElement).checked),
      ).toBe(true);
    }
    expect(choices).toEqual([]);
    expect(invokeCalls.map(({ command }) => command)).toEqual(["providers"]);
  });
}

test("provider focus restoration does not steal focus from fields or unrelated updates", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return providers;
    throw new Error(`unexpected command ${command}`);
  };
  const onChoose = () => {};
  const view = await renderPicker(onChoose);
  const radio = await view.findByRole("radio", { name: /^Anthropic/ });
  const back = view.getByRole("button", { name: "Back" });
  back.focus();
  // A selection dispatched while another control owns focus must not claim it.
  fireEvent.click(radio);
  expect(document.activeElement === back).toBe(true);
  await userEvent.click(view.getByRole("tab", { name: "Use an API key" }));
  const key = view.getByLabelText("Anthropic API key");
  await userEvent.type(key, "test-key");
  view.rerender(
    <ProviderPicker
      chosen={null}
      held={{}}
      root=" /tmp/openbot-provider-root "
      onBack={() => {}}
      onChoose={onChoose}
      status="Updated setup progress"
    />,
  );
  expect(document.activeElement === key).toBe(true);
  expect((key as HTMLInputElement).value).toBe("test-key");
  await userEvent.setup({ document }).keyboard("{Escape}");
  expect(view.getAllByRole("radio")).toHaveLength(1);
  expect(document.activeElement === key).toBe(true);
});

test("plan wait, signed-in confirmation and API key share one body with stable footer actions", async () => {
  const finished = deferred<string>();
  invokeHandler = async (command) => {
    if (command === "providers") return providers;
    if (command === "begin_chatgpt_sign_in") return "https://chatgpt.test";
    if (command === "finish_chatgpt_sign_in") return finished.promise;
    if (command === "cancel_chatgpt_sign_in") return null;
    throw new Error(`unexpected command ${command}`);
  };
  const view = await renderPicker();
  await pick(view, /^OpenAI/);
  const identity = view.getByRole("group", { name: "Model provider" });
  const footer = view
    .getByRole("button", { name: "Continue" })
    .closest<HTMLElement>(".setup-footer");
  const panel = view.container.querySelector(
    ".setup-body > .setup-content.setup-panel.chosen-provider",
  );
  expect(panel).not.toBeNull();
  expect(footer).not.toBeNull();
  if (!footer) throw new Error("Provider actions must have a footer.");
  expect(identity.closest(".setup-provider-identity")?.parentElement).toBe(
    footer.parentElement,
  );
  expect(identity.closest(".setup-body")).toBeNull();
  await userEvent.click(
    view.getByRole("button", { name: "Sign in with OpenAI" }),
  );
  expect(
    (await view.findByText("Waiting for you to approve it…")).closest(
      ".chosen-provider",
    ),
  ).toBe(panel);
  await act(async () => finished.resolve("chatgpt-token"));
  expect(
    (await view.findByText(/Signed in to OpenAI/)).closest(".chosen-provider"),
  ).toBe(panel);
  await userEvent.click(view.getByRole("tab", { name: "Use an API key" }));
  expect(
    view.getByLabelText("OpenAI API key").closest(".chosen-provider"),
  ).toBe(panel);
  expect(view.getByRole("group", { name: "Model provider" })).toBe(identity);
  expect(
    view.getByRole("button", { name: "Continue" }).closest(".setup-footer"),
  ).toBe(footer);
});

/*
 * Every "Sign in with" button carries the mark of the provider it signs in to, as the web app's
 * sign-in buttons do. They carried none, and Google's and xAI's rows had no mark to carry.
 */
test("every Sign in with button carries its provider's mark", async () => {
  const marked: Provider[] = [
    { ...providers[0], mark: "openai" },
    { ...providers[1], mark: "anthropic" },
    {
      // A sign-in row with a mark of its own, whichever: the button draws the row's.
      id: "xai",
      name: "Grok",
      summary: "Use an API key or sign in.",
      logins: ["endpoint", "oauth"],
      mark: "a-sign-in-mark",
      caution: null,
    },
  ];
  invokeHandler = async (command) => {
    if (command === "providers") return marked;
    throw new Error(`unexpected command ${command}`);
  };
  const view = await renderPickerWithHeld({
    saved: { modelSessions: { anthropic: true } },
  });

  for (const provider of marked) {
    await pick(view, new RegExp(`^${provider.name}`));
    if (provider.logins.includes("oauth"))
      await userEvent.click(view.getByRole("tab", { name: "Sign in" }));
    const name =
      provider.id === "anthropic"
        ? "Sign in again with Anthropic"
        : `Sign in with ${provider.name}`;
    const button = view.getByRole("button", { name });
    expect(button.querySelector("img")?.getAttribute("data-mark")).toBe(
      provider.mark,
    );
  }
});

/*
 * "Any OpenAI-compatible endpoint" was the one row with nothing beside its name. It stands for no one
 * vendor, so it carries no vendor's mark, and gets a plain icon in the marks' tile instead.
 */
test("the OpenAI-compatible endpoint row shows a plain icon in a mark tile", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return allProviders;
    throw new Error(`unexpected command ${command}`);
  };
  const view = await renderPicker();

  const row = (
    await view.findByRole("radio", { name: /^OpenAI-compatible/ })
  ).closest("label");
  const tile = row?.querySelector(".mark-tile");
  expect(tile?.getAttribute("data-icon")).toBe("cloud");
  expect(tile?.getAttribute("aria-hidden")).toBe("true");
  expect(tile?.querySelector("svg")).toBeTruthy();
  // Only the endpoint row gets the cloud.
  expect(view.container.querySelectorAll('[data-icon="cloud"]').length).toBe(1);
});

/*
 * OB-DESIGN-11, found in the 1.3.4 Windows release check: Google Gemini and Grok publish no mark we
 * may use, and their rows had an empty space where every other row has a logo. They get OpenBot's
 * neutral icon in the same tile, as the web app draws them, and never their letter.
 */
test("a provider with no mark we may use gets the neutral icon in a mark tile", async () => {
  const listed: Provider[] = [
    { ...providers[0], mark: "openai" },
    { ...keyOnly({ id: "google", name: "Google Gemini" }), mark: null },
    { ...keyOnly({ id: "xai", name: "Grok" }), mark: null },
  ];
  invokeHandler = async (command) => {
    if (command === "providers") return listed;
    throw new Error(`unexpected command ${command}`);
  };
  const view = await renderPicker();

  for (const name of ["Google Gemini", "Grok"]) {
    const row = (
      await view.findByRole("radio", { name: new RegExp(`^${name}`) })
    ).closest("label");
    const tile = row?.querySelector(".mark-tile");
    expect(tile?.getAttribute("data-icon")).toBe("sparkles");
    expect(tile?.getAttribute("aria-hidden")).toBe("true");
    expect(tile?.querySelector("svg")).toBeTruthy();
    expect(tile?.textContent).toBe("");
  }
  // A provider with its own mark keeps it.
  const openAi = (await view.findByRole("radio", { name: /^OpenAI/ })).closest(
    "label",
  );
  expect(openAi?.querySelector("[data-provider-no-mark]")).toBeNull();
});

test("a completed plan sign-in enables and submits only its issuing provider", async () => {
  const choices: unknown[] = [];
  invokeHandler = async (command, args) => {
    if (command === "providers") return providers;
    if (command === "begin_chatgpt_sign_in") {
      expect(args).toEqual({ root: "/tmp/openbot-provider-root" });
      return "https://chatgpt.test";
    }
    if (command === "finish_chatgpt_sign_in") return "chatgpt-token";
    throw new Error(`unexpected command ${command}`);
  };

  const view = await renderPicker((choice) => choices.push(choice));

  await pick(view, /OpenAI/);
  await userEvent.click(
    view.getByRole("button", { name: "Sign in with OpenAI" }),
  );
  await waitFor(() =>
    expect(view.getByText(/Signed in to OpenAI/)).toBeTruthy(),
  );
  // The finished sign-in moves on by itself, with its own provider's token.
  await waitFor(
    () =>
      expect(choices).toEqual([
        { provider: "openai", login: "plan", token: "chatgpt-token" },
      ]),
    { timeout: 4000 },
  );
  await pick(view, /Anthropic/);

  expect(view.queryByText(/Signed in to Anthropic/)).toBeNull();
  const continueButton = view.getByRole("button", { name: "Continue" });
  expect(continueButton).toHaveProperty("disabled", true);

  await userEvent.click(continueButton);
  expect(choices).toHaveLength(1);
});

test("a finished sign-in shows its tick for a second, and choosing another row then cancels the move", async () => {
  const choices: unknown[] = [];
  invokeHandler = async (command) => {
    if (command === "providers") return providers;
    if (command === "begin_chatgpt_sign_in") return "https://chatgpt.test";
    if (command === "finish_chatgpt_sign_in") return "chatgpt-token";
    throw new Error(`unexpected command ${command}`);
  };
  const view = await renderPicker((choice) => choices.push(choice));
  await pick(view, /OpenAI/);
  await userEvent.click(
    view.getByRole("button", { name: "Sign in with OpenAI" }),
  );
  const tick = await view.findByText(/✓/);
  expect(tick.closest("p")?.textContent).toContain("Signed in to OpenAI.");
  expect(choices).toEqual([]);
  // Another row inside the second: nothing moves on.
  await pick(view, /Anthropic/);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 1300)));
  expect(choices).toEqual([]);
  expect(view.queryByText(/✓/)).toBeNull();
});

/*
 * A first sign-in to a ChatGPT plan downloads that plan's image, which runs the login and which
 * Install leaves to the plan. The native side reports the download on the `images` row as Install
 * does, and the model screen shows it as Install shows a download, its size and all, until the
 * sign-in's link is ready.
 */
test("a plan sign-in that downloads its image shows the download as Install does", async () => {
  const begun = deferred<string>();
  invokeHandler = async (command) => {
    if (command === "providers") return providers;
    if (command === "begin_chatgpt_sign_in") return begun.promise;
    if (command === "finish_chatgpt_sign_in") return deferred<string>().promise;
    if (command === "cancel_chatgpt_sign_in") return null;
    throw new Error(`unexpected command ${command}`);
  };
  const view = await renderPicker(() => {});
  await pick(view, /OpenAI/);
  await userEvent.click(
    view.getByRole("button", { name: "Sign in with OpenAI" }),
  );
  await waitFor(() =>
    expect(
      invokeCalls.some((call) => call.command === "begin_chatgpt_sign_in"),
    ).toBe(true),
  );
  await act(async () => {
    listeners.get("setup:progress")?.({
      payload: {
        step: "images",
        ok: true,
        running: true,
        detail: "Downloading OpenBot.",
        downloads: {
          bytes: 120_000_000,
          size: 480_000_000,
          done: 0,
          total: 1,
          bytesPerSecond: 20_000_000,
        },
      },
    });
  });
  const shown = await view.findByRole("list", { name: "Sign-in download" });
  expect(shown.textContent).toContain("Downloading OpenBot.");
  expect(shown.querySelector(".step-spinner")).not.toBeNull();
  expect(
    shown.querySelector("progress[aria-label='Download progress']"),
  ).not.toBeNull();
  // Downloaded: the screen goes back to saying what the sign-in is doing.
  await act(async () => {
    listeners.get("setup:progress")?.({
      payload: {
        step: "images",
        ok: true,
        running: false,
        detail: "OpenBot is downloaded.",
      },
    });
  });
  expect(view.queryByRole("list", { name: "Sign-in download" })).toBeNull();
  expect(view.getByRole("status").textContent).toBe("OpenBot is downloaded.");
  await act(async () => {
    begun.resolve("https://auth.openai.test");
  });
});

test("a pending plan sign-in completion is ignored after switching provider rows", async () => {
  const chatgpt = deferred<string>();
  const choices: unknown[] = [];
  invokeHandler = async (command) => {
    if (command === "providers") return providers;
    if (command === "begin_chatgpt_sign_in") {
      return "https://chatgpt.test";
    }
    if (command === "finish_chatgpt_sign_in") return chatgpt.promise;
    if (command === "cancel_chatgpt_sign_in") return null;
    throw new Error(`unexpected command ${command}`);
  };

  const view = await renderPicker((choice) => choices.push(choice));

  await pick(view, /OpenAI/);
  await userEvent.click(
    view.getByRole("button", { name: "Sign in with OpenAI" }),
  );
  await waitFor(() =>
    expect(
      invokeCalls.some((call) => call.command === "finish_chatgpt_sign_in"),
    ).toBe(true),
  );
  // The wait for the browser is said with a spinner, as every setup row is.
  const waiting = view.getByRole("status");
  expect(waiting.textContent).toBe("Waiting for you to approve it…");
  expect(waiting.querySelector(".step-spinner")).not.toBeNull();
  await pick(view, /Anthropic/);

  await act(async () => {
    chatgpt.resolve("chatgpt-token");
  });

  await waitFor(() =>
    expect(view.getByRole("button", { name: "Continue" })).toHaveProperty(
      "disabled",
      true,
    ),
  );
  expect(view.queryByText(/Signed in to Anthropic/)).toBeNull();
  expect(choices).toEqual([]);
});

/*
 * A ChatGPT sign-in left behind keeps listening for the browser. Its tab can still finish, and the
 * browser then says "You're signed in" while this screen has moved on and dropped the result. So
 * leaving it stops it: the tab then gets OpenBot's own page saying the sign-in ended.
 */
test("leaving a ChatGPT sign-in that is still waiting stops it", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return providers;
    if (command === "begin_chatgpt_sign_in") return "https://chatgpt.test";
    if (command === "finish_chatgpt_sign_in") return new Promise(() => {});
    if (command === "cancel_chatgpt_sign_in") return null;
    throw new Error(`unexpected command ${command}`);
  };
  const cancelled = () =>
    invokeCalls.filter((call) => call.command === "cancel_chatgpt_sign_in")
      .length;

  const view = await renderPicker();
  await pick(view, /OpenAI/);
  await userEvent.click(
    view.getByRole("button", { name: "Sign in with OpenAI" }),
  );
  await waitFor(() =>
    expect(
      invokeCalls.some((call) => call.command === "finish_chatgpt_sign_in"),
    ).toBe(true),
  );
  expect(cancelled()).toBe(0);

  await pick(view, /Anthropic/);
  await waitFor(() => expect(cancelled()).toBe(1));

  // And when the screen goes away mid-wait, as Back does.
  await pick(view, /OpenAI/);
  await userEvent.click(
    view.getByRole("button", { name: "Sign in with OpenAI" }),
  );
  await waitFor(() =>
    expect(
      invokeCalls.filter((call) => call.command === "finish_chatgpt_sign_in")
        .length,
    ).toBe(2),
  );
  view.unmount();
  await waitFor(() => expect(cancelled()).toBe(2));
});

test("a ChatGPT sign-in that finished is not cancelled when the screen moves on", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return providers;
    if (command === "begin_chatgpt_sign_in") return "https://chatgpt.test";
    if (command === "finish_chatgpt_sign_in") return "chatgpt-token";
    if (command === "cancel_chatgpt_sign_in") return null;
    throw new Error(`unexpected command ${command}`);
  };

  const view = await renderPicker();
  await pick(view, /OpenAI/);
  await userEvent.click(
    view.getByRole("button", { name: "Sign in with OpenAI" }),
  );
  await view.findByText(/Signed in to OpenAI/);
  view.unmount();
  expect(
    invokeCalls.some((call) => call.command === "cancel_chatgpt_sign_in"),
  ).toBe(false);
});

/*
 * Claude's plan sign-in used to hand back a code to paste here. It now comes back to Desktop on
 * its own, as ChatGPT's does: no code box, and the link stays shown while it waits.
 */
test.each([
  {
    name: "Anthropic",
    signIn: "claude",
    says: "Anthropic opens in your browser. You won't type anything here or need an API key.",
  },
  {
    name: "OpenAI",
    signIn: "chatgpt",
    says: "OpenAI opens in your browser. You won't type anything here or need an API key.",
  },
])(
  "$name's plan sign-in finishes on its own, with no code to paste",
  async ({ name, signIn, says }) => {
    const finished = deferred<string>();
    invokeHandler = async (command) => {
      if (command === "providers") return providers;
      if (command === `begin_${signIn}_sign_in`)
        return "https://sign-in.example";
      if (command === `finish_${signIn}_sign_in`) return finished.promise;
      if (command === `cancel_${signIn}_sign_in`) return null;
      throw new Error(`unexpected command ${command}`);
    };
    const view = await renderPicker();
    await pick(view, new RegExp(name));

    const promise = view.getByText(/in your browser\./);
    expect(promise.textContent).toBe(says);

    await userEvent.click(
      view.getByRole("button", { name: `Sign in with ${name}` }),
    );
    await view.findByText("Open the sign-in page");
    expect(view.queryByLabelText("Code from your browser")).toBeNull();
    expect(view.getByRole("status").textContent).toBe(
      "Waiting for you to approve it…",
    );
    // The current wait must appear before the secondary reopen link.
    expect(
      view.getByRole("status").nextElementSibling ===
        view
          .getByRole("link", { name: "Open the sign-in page" })
          .closest(".fallback"),
    ).toBe(true);
    // The browser comes back: signed in, with nothing typed.
    await act(async () => finished.resolve(`synthetic-${signIn}-plan-token`));
    await view.findByText(new RegExp(`Signed in to ${name}`));
    expect(
      invokeCalls.find((call) => call.command === `finish_${signIn}_sign_in`)
        ?.args,
    ).toBeUndefined();
  },
);

test("leaving a Claude plan sign-in that waits for the browser stops it", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return providers;
    if (command === "begin_claude_sign_in") return "https://sign-in.example";
    if (command === "finish_claude_sign_in") return deferred<string>().promise;
    if (command === "cancel_claude_sign_in") return null;
    throw new Error(`unexpected command ${command}`);
  };
  const view = await renderPicker();
  await pick(view, /Anthropic/);
  await userEvent.click(
    view.getByRole("button", { name: "Sign in with Anthropic" }),
  );
  await view.findByText("Open the sign-in page");
  await userEvent.click(
    view.getByRole("button", { name: "Choose a different provider" }),
  );
  await waitFor(() =>
    expect(
      invokeCalls.some((call) => call.command === "cancel_claude_sign_in"),
    ).toBe(true),
  );
});

test("a saved provider-scoped plan session enables continue without exposing a token", async () => {
  const choices: unknown[] = [];
  invokeHandler = async (command) => {
    if (command === "providers") return providers;
    throw new Error(`unexpected command ${command}`);
  };

  const view = await renderPickerWithHeld(
    {
      saved: {
        modelSessions: {
          openai: true,
          anthropic: false,
        },
      },
    },
    (choice) => choices.push(choice),
  );

  await pick(view, /OpenAI/);
  expect(view.getByText(/A saved OpenAI sign-in will be checked/)).toBeTruthy();
  // A plan never changes the Bot, so nothing says it will.
  expect(view.queryByText(/Your Bot will use/)).toBeNull();
  await userEvent.click(view.getByRole("button", { name: "Continue" }));

  expect(choices).toEqual([
    {
      provider: "openai",
      login: "plan",
      saved: true,
    },
  ]);
});

for (const provider of providers) {
  test.each(["fresh", "saved"])(
    `${provider.name} %s plan choice omits a key typed before switching login tabs`,
    async (session) => {
      const choices: unknown[] = [];
      const planToken = `synthetic-${provider.id}-plan-token`;
      invokeHandler = async (command, args) => {
        if (command === "providers") return providers;
        if (session === "fresh") {
          const signIn = provider.id === "openai" ? "chatgpt" : "claude";
          if (command === `begin_${signIn}_sign_in`) {
            expect(args).toEqual({ root: "/tmp/openbot-provider-root" });
            return "https://sign-in.example";
          }
          if (command === `finish_${signIn}_sign_in`) return planToken;
        }
        throw new Error(`unexpected command ${command}`);
      };
      const view = await renderPickerWithHeld(
        { saved: { modelSessions: { [provider.id]: session === "saved" } } },
        (choice) => choices.push(choice),
      );

      await pick(view, new RegExp(provider.name));
      await userEvent.click(view.getByRole("tab", { name: "Use an API key" }));
      await userEvent.type(
        view.getByLabelText(`${provider.name} API key`),
        `sk-synthetic-${provider.id}-hidden`,
      );
      await userEvent.click(
        view.getByRole("tab", { name: "Sign in with my plan" }),
      );
      if (session === "fresh") {
        await userEvent.click(
          view.getByRole("button", { name: `Sign in with ${provider.name}` }),
        );
      }
      await view.findByText(
        new RegExp(
          session === "saved"
            ? `A saved ${provider.name} sign-in will be checked`
            : `Signed in to ${provider.name}`,
        ),
      );
      expect(view.queryByLabelText(`${provider.name} API key`)).toBeNull();
      // A fresh sign-in moves on by itself; a saved one is only offered, so it waits for Continue.
      if (session === "saved") {
        await userEvent.click(view.getByRole("button", { name: "Continue" }));
      } else {
        await waitFor(() => expect(choices).toHaveLength(1), {
          timeout: 4000,
        });
      }

      expect(choices).toHaveLength(1);
      expect(choices[0]).not.toHaveProperty("apiKey");
      expect(choices[0]).toEqual({
        provider: provider.id,
        login: "plan",
        ...(session === "saved" ? { saved: true } : { token: planToken }),
      });
    },
  );

  test(`${provider.name} API-key choice submits its intentionally typed key`, async () => {
    const choices: unknown[] = [];
    invokeHandler = async (command) => {
      if (command === "providers") return providers;
      throw new Error(`unexpected command ${command}`);
    };
    const view = await renderPicker((choice) => choices.push(choice));
    await pick(view, new RegExp(provider.name));
    await userEvent.click(view.getByRole("tab", { name: "Use an API key" }));
    await userEvent.type(
      view.getByLabelText(`${provider.name} API key`),
      `  sk-synthetic-${provider.id}-intentional  `,
    );
    await userEvent.click(view.getByRole("button", { name: "Continue" }));

    expect(choices).toEqual([
      {
        provider: provider.id,
        login: "api-key",
        apiKey: `sk-synthetic-${provider.id}-intentional`,
      },
    ]);
  });
}

test("a compatible endpoint does not inherit a saved OpenAI API key", async () => {
  const choices: unknown[] = [];
  invokeHandler = async (command) => {
    if (command === "providers") return endpointProviders;
    throw new Error(`unexpected command ${command}`);
  };

  const view = await renderPickerWithHeld(
    {
      OPENAI_API_KEY: "sk-synthetic-openai",
      saved: {
        modelApiKeys: {
          openai: true,
          anthropic: false,
        },
      },
    },
    (choice) => choices.push(choice),
  );

  await pick(view, /OpenAI-compatible/);
  await userEvent.type(
    view.getByLabelText("Base URL"),
    "https://models.example/v1",
  );
  await userEvent.type(view.getByLabelText("Model name"), "local-model");
  await userEvent.click(view.getByRole("button", { name: "Continue" }));

  expect(choices).toHaveLength(1);
  expect(choices[0]).toMatchObject({
    provider: "openai-compatible",
    login: "endpoint",
    baseUrl: "https://models.example/v1",
    model: "local-model",
  });
  expect(choices[0]).not.toHaveProperty("apiKey");
});

test("a compatible endpoint submits the key typed into its endpoint key field", async () => {
  const choices: unknown[] = [];
  invokeHandler = async (command) => {
    if (command === "providers") return endpointProviders;
    throw new Error(`unexpected command ${command}`);
  };

  const view = await renderPickerWithHeld(
    {
      OPENAI_API_KEY: "sk-synthetic-openai",
      saved: {
        modelApiKeys: {
          openai: true,
          anthropic: false,
        },
      },
    },
    (choice) => choices.push(choice),
  );

  await pick(view, /OpenAI-compatible/);
  await userEvent.type(
    view.getByLabelText("Base URL"),
    "https://models.example/v1",
  );
  await userEvent.type(view.getByLabelText("Model name"), "local-model");
  await userEvent.type(
    view.getByLabelText("API key, if the endpoint needs one"),
    "endpoint-key",
  );
  await userEvent.click(view.getByRole("button", { name: "Continue" }));

  expect(choices).toHaveLength(1);
  expect(choices[0]).toMatchObject({
    provider: "openai-compatible",
    login: "endpoint",
    apiKey: "endpoint-key",
    baseUrl: "https://models.example/v1",
    model: "local-model",
  });
});

test("a compatible endpoint carries an optional container-only URL", async () => {
  const choices: unknown[] = [];
  invokeHandler = async (command) => {
    if (command === "providers") return endpointProviders;
    throw new Error(`unexpected command ${command}`);
  };

  const view = await renderPickerWithHeld({}, (choice) => choices.push(choice));
  await pick(view, /OpenAI-compatible/);
  await userEvent.type(
    view.getByLabelText("Base URL"),
    "http://127.0.0.1:11434/v1",
  );
  await userEvent.type(
    view.getByLabelText("Container Base URL, if different"),
    "http://ollama:11434/v1",
  );
  await userEvent.type(view.getByLabelText("Model name"), "qwen3-vl:2b");
  await userEvent.click(view.getByRole("button", { name: "Continue" }));

  expect(choices).toEqual([
    {
      provider: "openai-compatible",
      login: "endpoint",
      baseUrl: "http://127.0.0.1:11434/v1",
      containerBaseUrl: "http://ollama:11434/v1",
      model: "qwen3-vl:2b",
    },
  ]);
});

test("a compatible endpoint uses the host URL for containers when no override is entered", async () => {
  const choices: unknown[] = [];
  invokeHandler = async (command) => {
    if (command === "providers") return endpointProviders;
    throw new Error(`unexpected command ${command}`);
  };

  const view = await renderPickerWithHeld({}, (choice) => choices.push(choice));
  await pick(view, /OpenAI-compatible/);
  await userEvent.type(
    view.getByLabelText("Base URL"),
    "https://models.example/v1",
  );
  expect(
    view.getByText(
      /Leave this empty unless containers need a different address/,
    ),
  ).toBeTruthy();
  await userEvent.type(view.getByLabelText("Model name"), "remote-model");
  await userEvent.click(view.getByRole("button", { name: "Continue" }));

  expect(choices).toEqual([
    {
      provider: "openai-compatible",
      login: "endpoint",
      baseUrl: "https://models.example/v1",
      model: "remote-model",
    },
  ]);
});

test("a compatible endpoint refuses an invalid container-only URL", async () => {
  const choices: unknown[] = [];
  invokeHandler = async (command) => {
    if (command === "providers") return endpointProviders;
    throw new Error(`unexpected command ${command}`);
  };

  const view = await renderPickerWithHeld({}, (choice) => choices.push(choice));
  await pick(view, /OpenAI-compatible/);
  await userEvent.type(
    view.getByLabelText("Base URL"),
    "http://127.0.0.1:11434/v1",
  );
  await userEvent.type(
    view.getByLabelText("Container Base URL, if different"),
    "ollama:11434/v1",
  );
  await userEvent.type(view.getByLabelText("Model name"), "qwen3-vl:2b");

  const continueButton = view.getByRole("button", { name: "Continue" });
  expect(continueButton).toHaveProperty("disabled", true);
  await userEvent.click(continueButton);
  expect(choices).toEqual([]);
});

test.each([
  "http://",
  "https://",
  "httpx://models.example/v1",
  "httpfoo://models.example/v1",
  "https://exa mple.example/v1",
])("a compatible endpoint refuses invalid HTTP(S) URL %s", async (baseUrl) => {
  const choices: unknown[] = [];
  invokeHandler = async (command) => {
    if (command === "providers") return endpointProviders;
    throw new Error(`unexpected command ${command}`);
  };

  const view = await renderPicker((choice) => choices.push(choice));
  await pick(view, /OpenAI-compatible/);
  await userEvent.type(view.getByLabelText("Base URL"), baseUrl);
  await userEvent.type(view.getByLabelText("Model name"), "local-model");

  const continueButton = view.getByRole("button", { name: "Continue" });
  expect(continueButton).toHaveProperty("disabled", true);
  await userEvent.click(continueButton);
  expect(choices).toEqual([]);
});

test("a compatible endpoint accepts local http and external https URLs", async () => {
  const choices: unknown[] = [];
  invokeHandler = async (command) => {
    if (command === "providers") return endpointProviders;
    throw new Error(`unexpected command ${command}`);
  };

  for (const baseUrl of [
    "http://localhost:11434/v1",
    "https://models.example/v1",
  ]) {
    const view = await renderPicker((choice) => choices.push(choice));
    await pick(view, /OpenAI-compatible/);
    await userEvent.type(view.getByLabelText("Base URL"), baseUrl);
    await userEvent.type(view.getByLabelText("Model name"), "local-model");

    const continueButton = view.getByRole("button", { name: "Continue" });
    expect(continueButton).toHaveProperty("disabled", false);
    await userEvent.click(continueButton);
    cleanup();
  }

  expect(choices).toEqual([
    {
      provider: "openai-compatible",
      login: "endpoint",
      baseUrl: "http://localhost:11434/v1",
      model: "local-model",
    },
    {
      provider: "openai-compatible",
      login: "endpoint",
      baseUrl: "https://models.example/v1",
      model: "local-model",
    },
  ]);
});

for (const provider of providers) {
  for (const login of ["plan", "api-key"] as const) {
    test(`unknown legacy ${provider.id} ${login} reuse is explicit and provider scoped`, async () => {
      const choices: unknown[] = [];
      invokeHandler = async (command) => {
        if (command === "providers") return providers;
        throw new Error(`unexpected protected command ${command}`);
      };
      const view = await renderPicker((choice) => choices.push(choice));
      await pick(view, new RegExp(provider.name));
      if (login === "api-key")
        await userEvent.click(
          view.getByRole("tab", { name: "Use an API key" }),
        );
      expect(view.getByRole("button", { name: "Continue" })).toHaveProperty(
        "disabled",
        true,
      );
      if (login === "api-key")
        await userEvent.type(
          view.getByLabelText(`${provider.name} API key`),
          "synthetic-unselected-new-key",
        );
      const label =
        login === "plan"
          ? `Use a saved ${provider.id === "anthropic" ? "Claude" : "ChatGPT"} sign-in`
          : `Use a saved ${provider.name} API key`;
      await userEvent.click(view.getByRole("button", { name: label }));
      expect(
        view.queryByText(new RegExp(`Signed in to ${provider.name}`)),
      ).toBeNull();
      await userEvent.click(view.getByRole("button", { name: "Continue" }));
      expect(choices).toEqual([{ provider: provider.id, login, saved: true }]);
      const other = providers.find((item) => item.id !== provider.id)!;
      await pick(view, new RegExp(other.name));
      expect(view.getByRole("button", { name: "Continue" })).toHaveProperty(
        "disabled",
        true,
      );
      expect(invokeCalls.map((call) => call.command)).toEqual(["providers"]);
    });
  }
}

test("recorded Claude plan intent survives reopening beside an unrelated saved API key", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return providers;
    throw new Error(`unexpected protected command ${command}`);
  };
  const choices: unknown[] = [];
  const view = await renderPickerWithHeld(
    {
      saved: {
        model: "claude-plan",
        modelSessions: { anthropic: true },
        modelApiKeys: { anthropic: true, openai: true },
      },
    },
    (choice) => choices.push(choice),
  );
  expect(await view.findByRole("radio", { name: /Anthropic/ })).toHaveProperty(
    "checked",
    true,
  );
  expect(
    view
      .getByRole("tab", { name: "Sign in with my plan" })
      .getAttribute("aria-selected"),
  ).toBe("true");
  await userEvent.click(view.getByRole("button", { name: "Continue" }));
  expect(choices).toEqual([
    { provider: "anthropic", login: "plan", saved: true },
  ]);
  expect(invokeCalls.map((call) => call.command)).toEqual(["providers"]);
  expect(
    view.getByRole("button", { name: "Sign in again with Anthropic" }),
  ).toBeTruthy();
});

// The second is the address of a provider OpenBot no longer offers: it resumes as any other endpoint.
test.each(["https://models.example/v1", "https://api.retired-ai.example/v1"])(
  "a saved compatible endpoint at %s restores public fields and requests its scoped key",
  async (baseUrl) => {
    invokeHandler = async (command) => {
      if (command === "providers") return endpointProviders;
      throw new Error(`unexpected protected command ${command}`);
    };
    const user = userEvent.setup({ document });
    const choices: unknown[] = [];
    const view = await renderPickerWithHeld(
      {
        OPENAI_BASE_URL: baseUrl,
        OPENAI_CONTAINER_BASE_URL: "http://ollama:11434/v1",
        BOT_MODEL: "local-model",
        saved: {
          model: "compatible-endpoint",
          modelApiKeys: { compatible: true },
        },
      },
      (choice) => choices.push(choice),
    );
    expect(await view.findByLabelText("Base URL")).toHaveProperty(
      "value",
      baseUrl,
    );
    expect(view.getByLabelText("Model name")).toHaveProperty(
      "value",
      "local-model",
    );
    expect(
      view.getByLabelText("API key, if the endpoint needs one"),
    ).toHaveProperty("value", "");
    expect(view.getByText(/A saved API key for this endpoint/)).toBeTruthy();
    await user.click(view.getByRole("button", { name: "Continue" }));
    expect(choices).toEqual([
      {
        provider: "openai-compatible",
        login: "endpoint",
        baseUrl,
        containerBaseUrl: "http://ollama:11434/v1",
        model: "local-model",
        saved: true,
      },
    ]);
    expect(invokeCalls.map((call) => call.command)).toEqual(["providers"]);

    await user.clear(view.getByLabelText("Base URL"));
    await user.type(
      view.getByLabelText("Base URL"),
      "https://other.example/v1",
    );
    expect(view.queryByText(/A saved API key for this endpoint/)).toBeNull();
    await user.click(view.getByRole("button", { name: "Continue" }));
    expect(choices[1]).toEqual({
      provider: "openai-compatible",
      login: "endpoint",
      baseUrl: "https://other.example/v1",
      model: "local-model",
    });
  },
);

test("saved endpoint key can be explicitly replaced or omitted", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return endpointProviders;
    throw new Error(`unexpected protected command ${command}`);
  };
  const user = userEvent.setup({ document });
  const choices: unknown[] = [];
  const held: HeldConfiguration = {
    OPENAI_BASE_URL: "https://models.example/v1",
    BOT_MODEL: "local-model",
    saved: {
      model: "compatible-endpoint",
      modelApiKeys: { compatible: true },
    },
  };
  const view = await renderPickerWithHeld(held, (choice) =>
    choices.push(choice),
  );
  await view.findByLabelText("Base URL");
  await user.type(
    view.getByLabelText("API key, if the endpoint needs one"),
    "synthetic-new-key",
  );
  await user.click(view.getByRole("button", { name: "Continue" }));
  expect(choices[0]).toEqual({
    provider: "openai-compatible",
    login: "endpoint",
    baseUrl: "https://models.example/v1",
    model: "local-model",
    apiKey: "synthetic-new-key",
  });
  view.unmount();
  const reopened = await renderPickerWithHeld(held, (choice) =>
    choices.push(choice),
  );
  await user.click(
    await reopened.findByRole("button", {
      name: "Continue without the saved key",
    }),
  );
  await user.click(reopened.getByRole("button", { name: "Continue" }));
  expect(choices[1]).toEqual({
    provider: "openai-compatible",
    login: "endpoint",
    baseUrl: "https://models.example/v1",
    model: "local-model",
  });
});

test("a saved keyless endpoint never requests a saved first-party key", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return endpointProviders;
    throw new Error(`unexpected protected command ${command}`);
  };
  const user = userEvent.setup({ document });
  const choices: unknown[] = [];
  const view = await renderPickerWithHeld(
    {
      OPENAI_BASE_URL: "http://127.0.0.1:11434/v1",
      BOT_MODEL: "local-model",
      saved: { model: "compatible-endpoint", modelApiKeys: { openai: true } },
    },
    (choice) => choices.push(choice),
  );
  await view.findByLabelText("Base URL");
  expect(view.queryByText(/A saved API key for this endpoint/)).toBeNull();
  await user.click(view.getByRole("button", { name: "Continue" }));
  expect(choices).toEqual([
    {
      provider: "openai-compatible",
      login: "endpoint",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "local-model",
    },
  ]);
});

test("OAuth tab switch cancels a late authorization before opening the browser", async () => {
  let resolveBegin!: (value: unknown) => void;
  invokeHandler = async (command) => {
    if (command === "providers")
      return allProviders.map((row) =>
        row.id === "xai" ? { ...row, logins: ["endpoint", "oauth"] } : row,
      );
    if (command === "begin_model_oauth")
      return new Promise((resolve) => {
        resolveBegin = resolve;
      });
    if (command === "cancel_model_oauth") return null;
    throw new Error(`unexpected command ${command}`);
  };
  const view = await renderPicker();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("radio", { name: /Grok/ }));
  await user.click(view.getByRole("tab", { name: "Sign in" }));
  await user.click(view.getByRole("button", { name: "Sign in with Grok" }));
  await user.click(view.getByRole("tab", { name: "Use an API key" }));
  await act(async () => {
    resolveBegin({
      attemptId: "late-attempt",
      url: "https://authorization.example.test",
      userCode: null,
    });
  });
  expect(invokeCalls).toContainEqual({
    command: "cancel_model_oauth",
    args: { attemptId: "late-attempt" },
  });
  expect(
    invokeCalls.some((call) => call.command === "plugin:opener|open_url"),
  ).toBe(false);
  expect(view.getByRole("button", { name: "Continue" })).toHaveProperty(
    "disabled",
    true,
  );
});

for (const provider of cloudProviders.filter((row) => row.signsInWith)) {
  test(`${provider.name} OAuth completes through native storage without exposing tokens`, async () => {
    invokeHandler = async (command) => {
      if (command === "providers")
        return allProviders.map((row) =>
          row.id === provider.id
            ? { ...row, logins: ["endpoint", "oauth"] }
            : row,
        );
      if (command === "begin_model_oauth")
        return {
          attemptId: "synthetic-attempt",
          url: "https://authorization.example.test/approve",
          userCode: "SYNTHETIC",
        };
      if (
        command === "plugin:opener|open_url" ||
        command === "finish_model_oauth"
      )
        return null;
      throw new Error(`unexpected command ${command}`);
    };
    const choices: unknown[] = [];
    const view = await renderPicker((choice) => choices.push(choice));
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.click(
      await view.findByRole("radio", { name: new RegExp(provider.name) }),
    );
    await user.click(view.getByRole("tab", { name: "Sign in" }));
    await user.click(
      view.getByRole("button", {
        name: `Sign in with ${provider.signsInWith}`,
      }),
    );
    await view.findByText(`Signed in to ${provider.name}.`);
    // Signed in with a model already named: on by itself, no Continue.
    await waitFor(() => expect(choices).toHaveLength(1), { timeout: 4000 });
    expect(choices).toEqual([
      {
        provider: provider.id,
        login: "oauth",
        model: provider.model,
        saved: true,
      },
    ]);
    expect(invokeCalls).toContainEqual({
      command: "begin_model_oauth",
      args: { root: "/tmp/openbot-provider-root", provider: provider.id },
    });
    expect(invokeCalls).toContainEqual({
      command: "finish_model_oauth",
      args: { attemptId: "synthetic-attempt" },
    });
  });
}

/*
 * Gemini takes an API key only. A Google sign-in saved before that is not resumed: the screen says
 * it ended, and its one button opens Google Gemini's API key, which then goes on as any key does.
 */
test("a saved Google sign-in says it ended and its button opens Gemini's API key", async () => {
  const { recordedModel } = await import("./ProviderPicker");
  const held: HeldConfiguration = {
    OPENAI_BASE_URL: "http://127.0.0.1:3001/api/model-provider/v1",
    BOT_MODEL: "gemini-3.1-pro-preview",
    saved: { model: "google-oauth", modelSessions: { google: true } },
  };
  expect(recordedModel(held)).toBeNull();
  invokeHandler = async (command) => {
    if (command === "providers") return allProviders;
    throw new Error(`unexpected command ${command}`);
  };
  const choices: unknown[] = [];
  const view = await renderPickerWithHeld(held, (choice) =>
    choices.push(choice),
  );
  const notice = await view.findByRole("alert");
  expect(notice.textContent).toContain("Google sign-in for Gemini has ended");
  expect(notice.textContent).toContain(
    "Add a Gemini API key to keep your Bots running on Gemini.",
  );
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(
    await view.findByRole("button", { name: "Add a Gemini API key" }),
  );
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.queryByRole("tab", { name: "Sign in" })).toBeNull();
  // The key alone: the picker offers every Gemini model once it's connected.
  expect(view.queryByLabelText("Model name")).toBeNull();
  await user.type(
    view.getByLabelText("Google Gemini API key"),
    "synthetic-gemini-key",
  );
  await user.click(view.getByRole("button", { name: "Continue" }));
  expect(choices).toEqual([
    {
      provider: "openai-compatible",
      login: "endpoint",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
      model: "gemini-3.8-flash",
      apiKey: "synthetic-gemini-key",
    },
  ]);
  // Nothing about a Google sign-in reached the native side.
  expect(invokeCalls.map((call) => call.command)).toEqual(["providers"]);
});

for (const provider of [
  ...cloudProviders,
  openRouter,
  trustedRouter,
  privatemode,
]) {
  test(`${provider.name} opens its API key page externally without sending entered credentials`, async () => {
    invokeHandler = async (command) => {
      if (command === "providers") return allProviders;
      if (command === "plugin:opener|open_url") return null;
      throw new Error(`unexpected command ${command}`);
    };
    const view = await renderPicker();
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.click(await findRow(view, new RegExp(provider.name)));
    await user.type(
      view.getByLabelText(`${provider.name} API key`),
      "synthetic-private-api-key",
    );
    expect(invokeCalls.map((call) => call.command)).toEqual(["providers"]);
    await user.click(view.getByRole("link", { name: provider.keyLink }));
    expect(invokeCalls).toEqual([
      // The installation's folder alone: Desktop asks the OpenBot there which sign-ins it serves.
      { command: "providers", args: { root: "/tmp/openbot-provider-root" } },
      { command: "plugin:opener|open_url", args: { url: provider.keyUrl } },
    ]);
  });

  test(`${provider.name} asks for its API key alone, and saves its official endpoint and default model`, async () => {
    invokeHandler = async (command) => {
      if (command === "providers") return allProviders;
      throw new Error(`unexpected protected command ${command}`);
    };
    const user = userEvent.setup({ document });
    const choices: unknown[] = [];
    const view = await renderPicker((choice) => choices.push(choice));
    await user.click(await findRow(view, new RegExp(provider.name)));

    // No model to type: the picker offers every model the provider lists once it's connected.
    expect(view.queryByLabelText("Model name")).toBeNull();
    expect(view.queryByLabelText("Base URL")).toBeNull();
    expect(
      view.queryByRole("tab", { name: "Sign in with my plan" }),
    ).toBeNull();
    expect(view.getByRole("button", { name: "Continue" })).toHaveProperty(
      "disabled",
      true,
    );
    await user.type(
      view.getByLabelText(`${provider.name} API key`),
      "synthetic-provider-key",
    );
    await user.click(view.getByRole("button", { name: "Continue" }));
    expect(choices[0]).toEqual({
      provider: "openai-compatible",
      login: "endpoint",
      baseUrl: provider.baseUrl,
      model: provider.model,
      apiKey: "synthetic-provider-key",
    });
  });

  test(`${provider.name} restores its choice when returning from the next setup step`, async () => {
    invokeHandler = async (command) => {
      if (command === "providers") return allProviders;
      throw new Error(`unexpected protected command ${command}`);
    };
    const chosen: ModelChoice = {
      provider: "openai-compatible",
      login: "endpoint",
      baseUrl: provider.baseUrl,
      model: "chosen-model",
      apiKey: "synthetic-returning-key",
    };
    const choices: ModelChoice[] = [];
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(
        <ProviderPicker
          chosen={chosen}
          held={{}}
          root="/tmp/provider-return"
          onBack={() => {}}
          onChoose={(choice) => choices.push(choice)}
        />,
      );
    });
    expect(
      await view.findByRole("radio", { name: new RegExp(provider.name) }),
    ).toHaveProperty("checked", true);
    expect(view.getByLabelText(`${provider.name} API key`)).toHaveProperty(
      "value",
      "synthetic-returning-key",
    );
    // The model chosen before is kept, with no field to show it in.
    expect(view.queryByLabelText("Model name")).toBeNull();
    await userEvent.click(view.getByRole("button", { name: "Continue" }));
    expect(choices).toEqual([chosen]);
  });

  test(`${provider.name} recognizes a saved endpoint but never carries its key to another provider`, async () => {
    invokeHandler = async (command) => {
      if (command === "providers") return allProviders;
      throw new Error(`unexpected protected command ${command}`);
    };
    // A trailing slash is an equivalent UI identity, but the saved URL itself must
    // survive unchanged so backend credential matching remains endpoint-scoped.
    const savedUrl = provider.baseUrl.endsWith("/")
      ? provider.baseUrl.slice(0, -1)
      : `${provider.baseUrl}/`;
    const choices: unknown[] = [];
    const view = await renderPickerWithHeld(
      {
        OPENAI_BASE_URL: savedUrl,
        BOT_MODEL: "saved-model",
        saved: {
          model: "compatible-endpoint",
          modelApiKeys: { compatible: true, openai: true },
        },
      },
      (choice) => choices.push(choice),
    );
    expect(
      await view.findByRole("radio", { name: new RegExp(provider.name) }),
    ).toHaveProperty("checked", true);
    expect(view.getByLabelText(`${provider.name} API key`)).toHaveProperty(
      "value",
      "",
    );
    await userEvent.click(view.getByRole("button", { name: "Continue" }));
    expect(choices[0]).toEqual({
      provider: "openai-compatible",
      login: "endpoint",
      baseUrl: savedUrl,
      model: "saved-model",
      saved: true,
    });

    await userEvent.type(
      view.getByLabelText(`${provider.name} API key`),
      "synthetic-replacement-key",
    );
    const other = cloudProviders.find(
      (candidate) => candidate.id !== provider.id,
    )!;
    await pick(view, new RegExp(other.name));
    expect(view.getByLabelText(`${other.name} API key`)).toHaveProperty(
      "value",
      "",
    );
    expect(view.queryByText(/A saved API key for this endpoint/)).toBeNull();
    expect(view.getByRole("button", { name: "Continue" })).toHaveProperty(
      "disabled",
      true,
    );
    await userEvent.type(
      view.getByLabelText(`${other.name} API key`),
      "synthetic-other-key",
    );
    await userEvent.click(view.getByRole("button", { name: "Continue" }));
    expect(choices[1]).toEqual({
      provider: "openai-compatible",
      login: "endpoint",
      baseUrl: other.baseUrl,
      model: other.model,
      apiKey: "synthetic-other-key",
    });
  });
}

/** The provider each shown row is, in order, by the radio's value. */
const shownRows = (view: ReturnType<typeof render>) =>
  (view.getAllByRole("radio") as HTMLInputElement[]).map(
    (radio) => radio.value,
  );

/*
 * David's decision of 2026-12-09: the four big providers, OpenRouter and any OpenAI-compatible
 * endpoint first, in that order, whatever order the catalogue gives; every other row behind Show
 * more, in the catalogue's own order. Nothing is gone: Show more reaches each of them.
 */
test("the list shows six providers first, and Show more reveals the rest in the catalogue's order", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return [...allProviders, cloudflare];
    throw new Error(`unexpected command ${command}`);
  };
  const view = await renderPicker();
  await view.findAllByRole("radio");
  expect(shownRows(view)).toEqual([
    "openai",
    "anthropic",
    "google",
    "xai",
    "openrouter",
    "openai-compatible",
  ]);
  const more = view.getByRole("button", { name: "Show more" });
  expect(more.getAttribute("aria-expanded")).toBe("false");
  const controlled = view.container.ownerDocument.getElementById(
    more.getAttribute("aria-controls") ?? "",
  );
  expect(controlled?.hidden).toBe(true);

  await userEvent.click(more);
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(more.textContent).toBe("Show less");
  expect(controlled?.hidden).toBe(false);
  expect(shownRows(view)).toEqual([
    "openai",
    "anthropic",
    "google",
    "xai",
    "openrouter",
    "openai-compatible",
    "litellm",
    "trustedrouter",
    "privatemode",
    "cloudflare",
  ]);
  // The rows Show more revealed are the ones it names as controlling.
  expect(
    [...(controlled?.querySelectorAll<HTMLInputElement>("input") ?? [])].map(
      (radio) => radio.value,
    ),
  ).toEqual(["litellm", "trustedrouter", "privatemode", "cloudflare"]);

  await userEvent.click(view.getByRole("button", { name: "Show less" }));
  expect(shownRows(view)).toHaveLength(6);
  expect(
    view
      .getByRole("button", { name: "Show more" })
      .getAttribute("aria-expanded"),
  ).toBe("false");
});

/*
 * A row behind Show more that the person chose before is never hidden from them: the list starts
 * open, and Change goes back to it with the row in view and focused.
 */
test("a chosen provider behind Show more comes back in view, focused, on Change", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return allProviders;
    throw new Error(`unexpected command ${command}`);
  };
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <ProviderPicker
        chosen={{
          provider: "openai-compatible",
          login: "endpoint",
          baseUrl: trustedRouter.baseUrl,
          model: trustedRouter.model,
          apiKey: "synthetic-returning-key",
        }}
        held={{}}
        root="/tmp/provider-return"
        onBack={() => {}}
        onChoose={() => {}}
      />,
    );
  });
  await view.findAllByRole("radio");
  expect(shownRows(view)).toEqual(["trustedrouter"]);
  await userEvent.click(
    view.getByRole("button", { name: "Choose a different provider" }),
  );
  expect(shownRows(view)).toContain("trustedrouter");
  expect(
    view
      .getByRole("button", { name: "Show less" })
      .getAttribute("aria-expanded"),
  ).toBe("true");
  expect(
    (view.container.ownerDocument.activeElement as HTMLInputElement | null)
      ?.value,
  ).toBe("trustedrouter");
});

/*
 * LiteLLM is a proxy the person runs: its row starts from the address a LiteLLM proxy listens on,
 * which they can change, and asks for the model their proxy serves. A proxy with no master key
 * takes none, so the key is optional, with a link to how LiteLLM makes one.
 */
test("LiteLLM asks for its proxy's address, which starts filled in, and a model, with the key optional", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return allProviders;
    if (command === "plugin:opener|open_url") return null;
    throw new Error(`unexpected command ${command}`);
  };
  const choices: unknown[] = [];
  const view = await renderPicker((choice) => choices.push(choice));
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await findRow(view, /LiteLLM/));

  const address = view.getByLabelText("Base URL") as HTMLInputElement;
  expect(address.value).toBe("http://localhost:4000/v1");
  expect(view.getByText("Advanced compatible endpoint options")).toBeTruthy();
  const model = view.getByLabelText("Model name") as HTMLInputElement;
  expect(model.value).toBe("");
  const key = view.getByLabelText("LiteLLM API key, if it needs one");
  const continueButton = view.getByRole("button", { name: "Continue" });
  // No model named yet.
  expect(continueButton).toHaveProperty("disabled", true);

  await user.click(
    view.getByRole("link", { name: "Make a LiteLLM virtual key" }),
  );
  expect(invokeCalls).toContainEqual({
    command: "plugin:opener|open_url",
    args: { url: "https://docs.litellm.ai/docs/proxy/virtual_keys" },
  });

  // A model named and no key: a proxy without a master key takes none.
  await user.type(model, "claude-proxy");
  expect(continueButton).toHaveProperty("disabled", false);
  await user.click(continueButton);
  expect(choices[0]).toEqual({
    provider: "openai-compatible",
    login: "endpoint",
    baseUrl: "http://localhost:4000/v1",
    model: "claude-proxy",
  });

  // The address is theirs to change, and it must be one.
  await user.clear(address);
  await user.type(address, "not an address");
  expect(continueButton).toHaveProperty("disabled", true);
  await user.clear(address);
  await user.type(address, "https://litellm.example.com/v1");
  await user.type(key, "sk-synthetic-virtual-key");
  await user.click(continueButton);
  expect(choices[1]).toEqual({
    provider: "openai-compatible",
    login: "endpoint",
    baseUrl: "https://litellm.example.com/v1",
    model: "claude-proxy",
    apiKey: "sk-synthetic-virtual-key",
  });
});

/*
 * A LiteLLM proxy's address is the person's own, so a connection saved at it comes back as what it
 * is to Desktop: an OpenAI-compatible endpoint, on that row, with its model. Never on a named row
 * that would hide the address behind a key field.
 */
test("a saved connection at a LiteLLM proxy's address comes back on the OpenAI-compatible row", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return allProviders;
    throw new Error(`unexpected command ${command}`);
  };
  const view = await renderPickerWithHeld({
    OPENAI_BASE_URL: "http://localhost:4000/v1",
    BOT_MODEL: "claude-proxy",
    saved: {
      model: "compatible-endpoint",
      modelApiKeys: { compatible: false },
    },
  });
  await view.findAllByRole("radio");
  expect(shownRows(view)).toEqual(["openai-compatible"]);
  expect(view.getByLabelText("Base URL")).toHaveProperty(
    "value",
    "http://localhost:4000/v1",
  );
  expect(view.getByLabelText("Model name")).toHaveProperty(
    "value",
    "claude-proxy",
  );
});

/*
 * Amazon Bedrock's address is one per AWS Region: its row asks for the region and a Bedrock API key,
 * never an address or a model, and saves bedrock-runtime's address in that region with the model
 * the preset names. Desktop is told it is an OpenAI-compatible endpoint, as every Desktop knows.
 */
test("Amazon Bedrock asks for its AWS Region and a key, and saves the region's address", async () => {
  invokeHandler = async (command) => {
    if (command === "providers")
      return [...allProviders, keyOnly(bedrock)] satisfies Provider[];
    if (command === "plugin:opener|open_url") return null;
    throw new Error(`unexpected command ${command}`);
  };
  const choices: unknown[] = [];
  const view = await renderPicker((choice) => choices.push(choice));
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await findRow(view, /Amazon Bedrock/));

  expect(view.queryByLabelText("Base URL")).toBeNull();
  expect(view.queryByLabelText("Model name")).toBeNull();
  const region = view.getByLabelText("Region") as HTMLSelectElement;
  expect(region.value).toBe("us-east-1");
  expect(
    [...region.options].map((option) => option.textContent).slice(0, 2),
  ).toEqual(["US East (N. Virginia)", "US West (Oregon)"]);
  const continueButton = view.getByRole("button", { name: "Continue" });
  // A named provider's key is asked for: nothing to continue on without it.
  expect(continueButton).toHaveProperty("disabled", true);

  await user.click(view.getByRole("link", { name: bedrock.keyLink }));
  expect(invokeCalls).toContainEqual({
    command: "plugin:opener|open_url",
    args: { url: bedrock.keyUrl },
  });

  await user.selectOptions(region, "eu-central-1");
  await user.type(
    view.getByLabelText("Amazon Bedrock API key"),
    "ABSK-synthetic-bedrock-key",
  );
  await user.click(continueButton);
  expect(choices[0]).toEqual({
    provider: "openai-compatible",
    login: "endpoint",
    baseUrl: "https://bedrock-runtime.eu-central-1.amazonaws.com/openai/v1",
    model: bedrock.model,
    apiKey: "ABSK-synthetic-bedrock-key",
  });
});

/*
 * OpenBot Desktop saves Bedrock as the OpenAI-compatible endpoint it is to Desktop, so a saved one
 * is known by its address's host: it comes back on Amazon Bedrock's row, in its own region, with
 * its model, never on the OpenAI-compatible row with the address to retype.
 */
test("a saved connection at Bedrock's address comes back on its row, in its region", async () => {
  invokeHandler = async (command) => {
    if (command === "providers")
      return [...allProviders, keyOnly(bedrock)] satisfies Provider[];
    throw new Error(`unexpected command ${command}`);
  };
  const choices: unknown[] = [];
  const view = await renderPickerWithHeld(
    {
      OPENAI_BASE_URL:
        "https://bedrock-runtime.ap-northeast-1.amazonaws.com/openai/v1",
      BOT_MODEL: "jp.anthropic.claude-sonnet-5-5",
      saved: {
        model: "compatible-endpoint",
        modelApiKeys: { compatible: true },
      },
    },
    (choice) => choices.push(choice),
  );
  await view.findAllByRole("radio");
  expect(shownRows(view)).toEqual(["bedrock"]);
  expect(view.getByLabelText("Region")).toHaveProperty(
    "value",
    "ap-northeast-1",
  );
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(view.getByRole("button", { name: "Continue" }));
  expect(choices[0]).toEqual({
    provider: "openai-compatible",
    login: "endpoint",
    saved: true,
    baseUrl: "https://bedrock-runtime.ap-northeast-1.amazonaws.com/openai/v1",
    model: "jp.anthropic.claude-sonnet-5-5",
  });

  // Moved to another region, the Japan profile can't be called there: the global one is saved.
  await user.selectOptions(view.getByLabelText("Region"), "eu-central-1");
  await user.type(
    view.getByLabelText("Amazon Bedrock API key"),
    "ABSK-synthetic-bedrock-key",
  );
  await user.click(view.getByRole("button", { name: "Continue" }));
  expect(choices[1]).toEqual({
    provider: "openai-compatible",
    login: "endpoint",
    apiKey: "ABSK-synthetic-bedrock-key",
    baseUrl: "https://bedrock-runtime.eu-central-1.amazonaws.com/openai/v1",
    model: "global.anthropic.claude-sonnet-5-5",
  });
});

test("a TrustedRouter sign-in mints an API key that goes on as its endpoint credential", async () => {
  let resolveFinish!: (key: string) => void;
  const finish = new Promise<string>((resolve) => {
    resolveFinish = resolve;
  });
  invokeHandler = async (command) => {
    if (command === "providers")
      return allProviders.map((row) =>
        row.id === "trustedrouter"
          ? { ...row, logins: ["oauth", "endpoint"] }
          : row,
      );
    if (command === "begin_model_oauth")
      return {
        attemptId: "trustedrouter-attempt",
        url: "https://trustedrouter.com/v1/auth?callback_url=http%3A%2F%2F127.0.0.1%3A54321%2Foauth%2Fcallback%3Fstate%3Ds&code_challenge=c&code_challenge_method=S256&key_label=OpenBot",
        userCode: null,
      };
    if (command === "plugin:opener|open_url") return null;
    if (command === "finish_model_oauth") return finish;
    throw new Error(`unexpected command ${command}`);
  };
  const choices: unknown[] = [];
  const view = await renderPicker((choice) => choices.push(choice));
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await findRow(view, /TrustedRouter/));
  // Sign-in is the default way in, with TrustedRouter's default model already filled.
  expect(
    view.getByRole("tab", { name: "Sign in" }).getAttribute("aria-selected"),
  ).toBe("true");
  expect(view.getByLabelText("Model name")).toHaveProperty(
    "value",
    "anthropic/claude-sonnet-5.5",
  );
  await user.click(
    view.getByRole("button", { name: "Sign in with TrustedRouter" }),
  );
  // Loopback sign-in shows no device verification code, only the waiting link and cancel button.
  await view.findByRole("link", { name: "Open sign-in page" });
  expect(view.queryByText(/Verification code/)).toBeNull();
  expect(invokeCalls).toContainEqual({
    command: "begin_model_oauth",
    args: { root: "/tmp/openbot-provider-root", provider: "trustedrouter" },
  });
  await act(async () => {
    resolveFinish("sk-tr-v1-synthetic");
  });
  await view.findByText("Signed in to TrustedRouter.");
  // The minted key is never drawn on screen.
  expect(view.container.textContent).not.toContain("sk-tr-v1-synthetic");
  await user.click(view.getByRole("button", { name: "Continue" }));
  expect(choices).toEqual([
    {
      provider: "openai-compatible",
      login: "endpoint",
      apiKey: "sk-tr-v1-synthetic",
      baseUrl: "https://api.trustedrouter.com/v1",
      model: "anthropic/claude-sonnet-5.5",
    },
  ]);
});

test("a chosen provider stands alone, and Change or Escape shows them all again", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return providers;
    return null;
  };
  const view = await renderPicker();
  const everyRow = (await view.findAllByRole("radio")).length;
  expect(everyRow).toBeGreaterThan(1);

  await userEvent.click(view.getByRole("radio", { name: /Anthropic/ }));
  expect(view.getAllByRole("radio")).toHaveLength(1);
  await userEvent.click(
    view.getByRole("button", { name: "Choose a different provider" }),
  );
  expect(view.getAllByRole("radio")).toHaveLength(everyRow);
  expect(
    view.queryByRole("button", { name: "Choose a different provider" }),
  ).toBeNull();

  await userEvent.click(view.getByRole("radio", { name: /OpenAI$|^OpenAI/ }));
  expect(view.getAllByRole("radio")).toHaveLength(1);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(view.getAllByRole("radio")).toHaveLength(everyRow);
});

/**
 * The chosen row's own text ran under Change: "…vLLM or your own." sat behind the button on the
 * compatible endpoint's row. The lone row keeps the room Change takes at its right.
 */
test("a chosen provider's text leaves room for Change", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return providers;
    return null;
  };
  const view = await renderPicker();
  await view.findAllByRole("radio");
  await userEvent.click(view.getByRole("radio", { name: /Anthropic/ }));
  const row = view.getByRole("radio").closest("label");
  expect(row?.className).toContain("beside-change");
  const styles = readFileSync(join(import.meta.dir, "styles.css"), "utf8");
  const rule = styles.match(/\.tile\.beside-change\s*\{([^}]*)\}/)?.[1] ?? "";
  const room = Number(rule.match(/padding-right:\s*(\d+)px/)?.[1] ?? 0);
  // Change is about 50px wide, 16px in from the edge, with a gap before the text.
  expect(room).toBeGreaterThanOrEqual(80);
});

/*
 * Windows G: under "Anthropic API key" the window said "A Claude plan carries a separate monthly
 * pool of Agent SDK credits...". That is about signing in with a plan, and an API key has no such
 * pool. It is said with the plan sign-in only.
 */
test("the Claude plan's caution is said with the plan sign-in, not under the API key", async () => {
  const cautioned: Provider[] = [
    {
      ...providers[1],
      caution: {
        says: "A Claude plan carries a separate monthly pool of Agent SDK credits. When that pool is empty, Bots stop until it renews or you add API credits.",
        reads_more_at:
          "https://support.anthropic.com/en/articles/11145838-using-claude-code-with-your-pro-or-max-plan",
      },
    },
  ];
  invokeHandler = async (command) => {
    if (command === "providers") return cautioned;
    if (command === "cancel_chatgpt_sign_in") return null;
    throw new Error(`unexpected command ${command}`);
  };
  const view = await renderPicker();
  await pick(view, /^Anthropic/);
  expect(view.getByRole("tab", { selected: true }).textContent).toBe(
    "Sign in with my plan",
  );
  expect(view.getByText(/separate monthly pool/)).toBeTruthy();
  expect(view.getByRole("link", { name: "What this means" })).toBeTruthy();

  await userEvent.click(view.getByRole("tab", { name: "Use an API key" }));
  expect(view.getByLabelText("Anthropic API key")).toBeTruthy();
  expect(view.queryByText(/separate monthly pool/)).toBeNull();
  expect(view.queryByRole("link", { name: "What this means" })).toBeNull();

  await userEvent.click(
    view.getByRole("tab", { name: "Sign in with my plan" }),
  );
  expect(view.getByText(/separate monthly pool/)).toBeTruthy();
});

/*
 * What runs behind the AI step is said at the sidebar's foot, not under the form: nothing in the
 * step moves as it comes and goes. The step's own line about it stays in the page.
 */
test("the background install is at the sidebar's foot, and never in the page", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return providers;
    throw new Error(`unexpected command ${command}`);
  };
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <ProviderPicker
        chosen={null}
        held={{}}
        root="/tmp/openbot-provider-root"
        onBack={() => {}}
        onChoose={() => {}}
        status={<p>Setting up OpenBot meanwhile.</p>}
        background={<p>Installing OpenBot in the background.</p>}
      />,
    );
  });
  const page = view
    .getByRole("heading", { name: "Connect your AI" })
    .closest(".sheet") as HTMLElement;
  const behind = view.getByText("Installing OpenBot in the background.");
  expect(behind.closest("aside.rail > .rail-foot")).not.toBeNull();
  expect(page.contains(behind)).toBe(false);
  expect(page.previousElementSibling).toBe(behind.closest("aside.rail"));
  expect(page.contains(view.getByText("Setting up OpenBot meanwhile."))).toBe(
    true,
  );
  // The sections head the sidebar, with AI the step it is on.
  expect(
    view
      .getByRole("list", { name: "Setup" })
      .querySelector('[aria-current="step"]')?.textContent,
  ).toBe("AI");
});

test("refreshing the AI connection has no sections and no foot, with nothing behind it", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return providers;
    throw new Error(`unexpected command ${command}`);
  };
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      <ProviderPicker
        chosen={null}
        held={{}}
        root="/tmp/openbot-provider-root"
        returning
        onBack={() => {}}
        onChoose={() => {}}
      />,
    );
  });
  await view.findByRole("heading", { name: "Refresh your AI connection" });
  expect(view.queryByRole("list", { name: "Setup" })).toBeNull();
  expect(view.container.querySelector(".rail-foot")).toBeNull();
});

/*
 * Cloudflare has one way in, its sign-in, so the row shows no tabs. The session is kept natively as
 * xAI's is; the model starts as the one new Bots run on, named as AI Gateway names
 * it; and what the calls are billed to is said before signing in, as the Claude plan's pool is.
 */
const cloudflare: Provider = {
  id: "cloudflare",
  name: "Cloudflare",
  summary: "Sign in with Cloudflare to use AI Gateway models on your credits.",
  logins: ["oauth"],
  mark: "cloudflare",
  caution: {
    says: "Model calls are billed to your Cloudflare account's AI Gateway credits. With no credits loaded, Bots cannot answer until you add some.",
    reads_more_at:
      "https://developers.cloudflare.com/ai-gateway/features/unified-billing/",
  },
};

test("a Cloudflare sign-in is the row's only way in and carries the gateway's model name", async () => {
  invokeHandler = async (command) => {
    if (command === "providers") return [...allProviders, cloudflare];
    if (command === "begin_model_oauth")
      return {
        attemptId: "cloudflare-attempt",
        url: "https://dash.cloudflare.com/oauth2/auth?synthetic=1",
        userCode: null,
      };
    if (
      command === "plugin:opener|open_url" ||
      command === "finish_model_oauth"
    )
      return null;
    throw new Error(`unexpected command ${command}`);
  };
  const choices: unknown[] = [];
  const view = await renderPicker((choice) => choices.push(choice));
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await findRow(view, /^Cloudflare/));

  expect(view.queryByRole("tablist")).toBeNull();
  expect(view.getByText(/billed to your Cloudflare account/)).toBeTruthy();
  expect(
    view.getByRole("link", { name: "What this means" }).getAttribute("href"),
  ).toBe(
    "https://developers.cloudflare.com/ai-gateway/features/unified-billing/",
  );
  expect(view.getByLabelText("Model name")).toHaveProperty(
    "value",
    "openai/gpt-5.5",
  );
  const button = view.getByRole("button", { name: "Sign in with Cloudflare" });
  expect(button.querySelector("img")?.getAttribute("data-mark")).toBe(
    "cloudflare",
  );

  await user.click(button);
  await view.findByText("Signed in to Cloudflare.");
  await waitFor(() => expect(choices).toHaveLength(1), { timeout: 4000 });
  expect(choices).toEqual([
    {
      provider: "cloudflare",
      login: "oauth",
      model: "openai/gpt-5.5",
      saved: true,
    },
  ]);
  expect(invokeCalls).toContainEqual({
    command: "begin_model_oauth",
    args: { root: "/tmp/openbot-provider-root", provider: "cloudflare" },
  });
  // No device code to read out: Cloudflare's sign-in is a consent page and a redirect.
  expect(view.queryByText(/Verification code/)).toBeNull();
});

test("a recorded sign-in comes back as its own provider's", () => {
  for (const [saved, provider] of [
    ["xai-oauth", "xai"],
    ["cloudflare-oauth", "cloudflare"],
  ] as const) {
    expect(
      recordedModel({ BOT_MODEL: "a-model", saved: { model: saved } }),
    ).toEqual({ provider, login: "oauth", saved: true, model: "a-model" });
  }
});
