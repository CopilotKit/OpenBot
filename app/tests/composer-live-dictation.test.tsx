import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { Composer } from "@/components/channels/composer/composer";
import { deploymentKeys } from "@/lib/deployment/queries";
import { liveDictationSource, liveProblem } from "@/lib/dictation/live";
import * as recording from "@/lib/dictation/recording";
import type { DesktopSpeechEvent } from "@/lib/desktop/speech";
import { queryClient } from "@/query-client";
import { installChrome } from "./browser-narration.fixture";
import {
  type DesktopShellOptions,
  installDesktopShell,
  removeDesktopShell,
} from "./desktop-shell.fixture";
import { settleReactWork } from "./settle-react-work";

/**
 * DICTATION WITHOUT A TRANSCRIPTION PROVIDER. Every OpenBot shows the microphone: the Desktop window
 * listens through the desktop app's on-device recognizer (desktop/src-tauri/src/speech.rs, faked here by
 * the same channel contract the real commands keep), and a browser through its Web Speech API (replayed
 * from a recorded Chrome run). Words stream into the box; Stop or Enter stops listening and keeps them;
 * the next Enter sends.
 */

const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";

/**
 * THE TWO READS THE COMPOSER MAKES, ANSWERED HERE. Its free-trial line under the box (`TrialNote`)
 * reads the organization's plan and who is signed in. Unanswered, they went out for real to the
 * page's address, port 80 on this computer, and every test here logged two ECONNREFUSED. They are
 * answered as a self-hosted OpenBot answers them: no plan needed, a member signed in. Any other
 * request is one this file never meant to make, and fails the test that made it.
 */
const PLAN_PATH = "/api/v2/organizations/default/plan";
const ME_PATH = "/api/v2/organizations/default/people/me";
const originalFetch = globalThis.fetch;
let unrouted: string[] = [];

beforeAll(() =>
  GlobalRegistrator.register({
    url: "http://127.0.0.1/",
    settings: { navigator: { userAgent: MAC } },
  }),
);
beforeEach(() => {
  unrouted = [];
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        location.href,
      );
      const method = init?.method ?? "GET";
      if (method === "GET" && url.pathname === PLAN_PATH)
        return Response.json({
          required: false,
          status: "not_required",
          trialEndsAt: null,
          renewsAt: null,
          addCardUrl: null,
        });
      if (method === "GET" && url.pathname === ME_PATH)
        return Response.json({
          person: {
            id: "person-1",
            email: "ada@example.com",
            name: "Ada",
            needsName: false,
            image: null,
            role: "member",
            onboarding: null,
            providers: [],
          },
          openbotVersion: "test",
        });
      unrouted.push(`${method} ${url.pathname}`);
      return new Response(null, { status: 500 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  removeDesktopShell();
  const speech = globalThis as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  delete speech.SpeechRecognition;
  delete speech.webkitSpeechRecognition;
  expect(unrouted).toEqual([]);
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const said = (index: number, text: string, final = false) =>
  ({ type: "result", index, text, final }) satisfies DesktopSpeechEvent;

function noProvider() {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    transcription: false,
  });
}

function renderComposer(compact: boolean, sent: string[]) {
  const view = render(
    <Composer
      compact={compact}
      initialValue="Existing draft"
      onSubmit={(draft) => {
        sent.push(draft.text);
      }}
    />,
  );
  const box = () => view.getByRole("textbox", { name: "Message" });
  const enter = () => fireEvent.keyDown(box(), { key: "Enter" });
  return { view, box, enter };
}

const desktop: DesktopShellOptions = {
  heard: [said(0, "book a"), said(0, "book a table"), said(1, "for two")],
  atStop: [said(1, "for two tonight", true)],
};

for (const compact of [true, false]) {
  test(`${compact ? "compact" : "default"} desktop: words stream in, Enter stops and keeps them, the next Enter sends`, async () => {
    noProvider();
    const { calls } = installDesktopShell(desktop);
    const sent: string[] = [];
    const { view, box, enter } = renderComposer(compact, sent);

    // The microphone shows with text already in the box.
    fireEvent.click(
      await view.findByRole("button", { name: "Dictate a message" }),
    );
    // The microphone is now Stop, and the box stays on screen with the words in it.
    await waitFor(() =>
      expect(box().textContent).toBe("Existing draft book a table for two"),
    );
    const stop = view.getByRole("button", { name: "Stop dictation" });
    // On the design's pale blue, the `secondary` fill, while it listens.
    expect(stop.className).toContain("bg-secondary");
    expect(
      view.queryByRole("button", { name: "Dictate a message" }),
    ).toBeNull();
    expect(calls.map((call) => call.command)).toEqual([
      "plugin:openbot-desktop|speech_available",
      "plugin:openbot-desktop|speech_start",
    ]);
    expect(calls[1]?.args?.language).toBe(navigator.language);

    // Enter while listening stops, and sends nothing.
    enter();
    await waitFor(() =>
      expect(box().textContent).toBe(
        "Existing draft book a table for two tonight",
      ),
    );
    await view.findByRole("button", { name: "Dictate a message" });
    expect(sent).toEqual([]);
    expect(calls.at(-1)?.command).toBe("plugin:openbot-desktop|speech_stop");

    // The next Enter sends what is in the box.
    enter();
    await waitFor(() =>
      expect(sent).toEqual(["Existing draft book a table for two tonight"]),
    );
  });
}

/**
 * FOUND IN DOGFOODING (2026-12-02). Send while dictating did nothing: the button was off until the
 * person pressed Stop. Send now stops listening, waits for the last words, and sends them, in one
 * press, as Claude Code does. Enter still only stops (above), so the person can read what was heard.
 */
for (const compact of [true, false]) {
  test(`${compact ? "compact" : "default"} desktop: Send while listening stops, waits for the last words, and sends them in one press`, async () => {
    noProvider();
    const { calls } = installDesktopShell(desktop);
    const sent: string[] = [];
    const { view, box } = renderComposer(compact, sent);
    fireEvent.click(
      await view.findByRole("button", { name: "Dictate a message" }),
    );
    await waitFor(() =>
      expect(box().textContent).toBe("Existing draft book a table for two"),
    );
    const send = view.getByRole("button", {
      name: "Send message",
    }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);

    fireEvent.click(send);
    // "tonight" is the desktop's last word, handed over only once it was asked to stop.
    await waitFor(() =>
      expect(sent).toEqual(["Existing draft book a table for two tonight"]),
    );
    await view.findByRole("button", { name: "Dictate a message" });
    expect(view.queryByRole("button", { name: "Stop dictation" })).toBeNull();
    expect(calls.map((call) => call.command)).toContain(
      "plugin:openbot-desktop|speech_stop",
    );
    /*
     * Waited for, not read at once. The composer empties its state before it hands the message on,
     * but the box's text is written by prompt-area's own effect, a few of React's scheduler turns
     * after `onSubmit` ran. The `waitFor` above can see the message sent while the box still shows
     * it, and on a busy runner those turns land after both of its drains: CI read the whole message
     * still in the box (the 1.2.10 release run).
     */
    await waitFor(() => expect(box().textContent).toBe(""));
  });
}

test("desktop: Send while listening sends the last words even when the Desktop window's channel delivers them out of order", async () => {
  noProvider();
  const { calls } = installDesktopShell({ ...desktop, reorder: true });
  const sent: string[] = [];
  const { view, box } = renderComposer(true, sent);
  fireEvent.click(
    await view.findByRole("button", { name: "Dictate a message" }),
  );
  await waitFor(() =>
    expect(box().textContent).toBe("Existing draft book a table for two"),
  );
  fireEvent.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(sent).toEqual(["Existing draft book a table for two tonight"]),
  );
  await view.findByRole("button", { name: "Dictate a message" });
  expect(calls.map((call) => call.command)).toEqual([
    "plugin:openbot-desktop|speech_available",
    "plugin:openbot-desktop|speech_start",
    "plugin:openbot-desktop|speech_stop",
  ]);
});

test("web: Send while Chrome's Web Speech API listens stops it and sends the words", async () => {
  noProvider();
  installChrome(null);
  const sent: string[] = [];
  const { view, box } = renderComposer(false, sent);
  fireEvent.click(
    await view.findByRole("button", { name: "Dictate a message" }),
  );
  await waitFor(() =>
    expect(box().textContent).toBe(
      "Existing draft I am opening the expenses page",
    ),
  );
  fireEvent.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(sent).toEqual(["Existing draft I am opening the expenses page"]),
  );
  await view.findByRole("button", { name: "Dictate a message" });
});

test("desktop: Send while listening sends nothing when dictation fails, and says why", async () => {
  noProvider();
  installDesktopShell({
    ...desktop,
    atStop: [{ type: "error", error: "audio-capture" }],
  });
  const sent: string[] = [];
  const { view, box } = renderComposer(true, sent);
  fireEvent.click(
    await view.findByRole("button", { name: "Dictate a message" }),
  );
  await waitFor(() =>
    expect(box().textContent).toBe("Existing draft book a table for two"),
  );
  fireEvent.click(view.getByRole("button", { name: "Send message" }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(liveProblem("audio-capture", "mac") ?? "");
  expect(box().textContent).toBe("Existing draft book a table for two");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sent).toEqual([]);
});

test("desktop: Send while listening sends nothing when nothing was heard and the box is empty, and says why", async () => {
  noProvider();
  installDesktopShell({ heard: [said(0, "um")], atStop: [said(0, "", true)] });
  const sent: string[] = [];
  const view = render(
    <Composer
      compact
      onSubmit={(draft) => {
        sent.push(draft.text);
      }}
    />,
  );
  const box = () => view.getByRole("textbox", { name: "Message" });
  fireEvent.click(
    await view.findByRole("button", { name: "Dictate a message" }),
  );
  await waitFor(() => expect(box().textContent).toBe("um"));
  fireEvent.click(view.getByRole("button", { name: "Send message" }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(
    "No words were heard, so nothing was sent. Try again.",
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sent).toEqual([]);
});

test("desktop: Send while the system still asks for permission stops waiting and sends the box as it is", async () => {
  noProvider();
  const { calls } = installDesktopShell({
    ...desktop,
    availability: "downloading",
  });
  const sent: string[] = [];
  const { view } = renderComposer(true, sent);
  fireEvent.click(
    await view.findByRole("button", { name: "Dictate a message" }),
  );
  await view.findByText(
    "Waiting for permission to use the microphone and speech recognition.",
  );
  fireEvent.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(sent).toEqual(["Existing draft"]));
  await view.findByRole("button", { name: "Dictate a message" });
  expect(view.queryByRole("alert")).toBeNull();
  expect(calls.some((call) => call.command.endsWith("|speech_start"))).toBe(
    false,
  );
});

test("desktop: Stop keeps the words in the box and sends nothing", async () => {
  noProvider();
  installDesktopShell(desktop);
  const sent: string[] = [];
  const { view, box } = renderComposer(true, sent);
  fireEvent.click(
    await view.findByRole("button", { name: "Dictate a message" }),
  );
  fireEvent.click(await view.findByRole("button", { name: "Stop dictation" }));
  await view.findByRole("button", { name: "Dictate a message" });
  expect(box().textContent).toBe("Existing draft book a table for two tonight");
  expect(sent).toEqual([]);
});

test("desktop: waits while the system asks for permission, then listens", async () => {
  noProvider();
  let asked = 0;
  installDesktopShell({
    ...desktop,
    availability: () => (asked++ < 2 ? "downloading" : "available"),
  });
  const { view, box } = renderComposer(true, []);
  fireEvent.click(
    await view.findByRole("button", { name: "Dictate a message" }),
  );
  await view.findByText(
    "Waiting for permission to use the microphone and speech recognition.",
  );
  await waitFor(
    () => expect(box().textContent).toBe("Existing draft book a table for two"),
    { timeout: 3_000 },
  );
  expect(
    view.queryByText(
      "Waiting for permission to use the microphone and speech recognition.",
    ),
  ).toBeNull();
});

test("desktop: a refused permission says where to turn it on, and the draft is untouched", async () => {
  noProvider();
  installDesktopShell({ fails: "not-allowed" });
  const { view, box } = renderComposer(true, []);
  fireEvent.click(
    await view.findByRole("button", { name: "Dictate a message" }),
  );
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(liveProblem("not-allowed", "mac") ?? "");
  expect(alert.textContent).toContain("System Settings");
  expect(box().textContent).toBe("Existing draft");
  expect(view.getByRole("button", { name: "Dictate a message" })).toBeDefined();
});

/** The page's language for one test, as a Mac set to `language` gives it to the window. */
async function inLanguage(language: string, run: () => Promise<void>) {
  const nav = navigator as {
    language?: string;
    languages?: readonly string[];
  };
  Object.defineProperty(navigator, "language", {
    configurable: true,
    get: () => language,
  });
  Object.defineProperty(navigator, "languages", {
    configurable: true,
    get: () => [language],
  });
  try {
    await run();
  } finally {
    delete nav.language;
    delete nav.languages;
  }
}

/**
 * FOUND IN DOGFOODING. A Mac set to English (United Kingdom), with Dictation on for English (United
 * Kingdom) and English (United States), said "This computer can't take dictation in your language":
 * its recognizer has no English (United Kingdom) on the device, and OpenBot never asked for English
 * (United States).
 */
test("desktop: a Mac without the page's language on the device dictates in the next one it has", async () => {
  await inLanguage("en-GB", async () => {
    noProvider();
    const { calls } = installDesktopShell({
      ...desktop,
      availability: (language) =>
        language === "en-US" ? "available" : "unavailable",
    });
    const { view, box } = renderComposer(true, []);
    fireEvent.click(
      await view.findByRole("button", { name: "Dictate a message" }),
    );
    await waitFor(() =>
      expect(box().textContent).toBe("Existing draft book a table for two"),
    );
    expect(view.queryByRole("alert")).toBeNull();
    expect(
      calls
        .filter((call) => call.command.endsWith("|speech_available"))
        .map((call) => call.args?.language),
    ).toEqual(["en-GB", "en-US"]);
    const start = calls.find((call) => call.command.endsWith("|speech_start"));
    expect(start?.args).toMatchObject({
      language: "en-US",
      refused: ["en-GB"],
    });
  });
});

test("desktop: with no language on the device it says which and where to add it", async () => {
  await inLanguage("en-GB", async () => {
    noProvider();
    const { calls } = installDesktopShell({ availability: "unavailable" });
    const { view, box } = renderComposer(true, []);
    fireEvent.click(
      await view.findByRole("button", { name: "Dictate a message" }),
    );
    const alert = await view.findByRole("alert");
    expect(alert.textContent).toBe(
      "This Mac can't take dictation in English (United Kingdom). Turn on Dictation and add the language in System Settings, under Keyboard, then try again.",
    );
    expect(calls.some((call) => call.command.endsWith("|speech_start"))).toBe(
      false,
    );
    expect(box().textContent).toBe("Existing draft");
  });
});

test("desktop: typing while listening stops listening and keeps what is in the box", async () => {
  noProvider();
  const { calls } = installDesktopShell(desktop);
  const { view, box } = renderComposer(true, []);
  fireEvent.click(
    await view.findByRole("button", { name: "Dictate a message" }),
  );
  await waitFor(() =>
    expect(box().textContent).toBe("Existing draft book a table for two"),
  );
  box().textContent = "Existing draft book a table for two, please";
  fireEvent.input(box());
  await view.findByRole("button", { name: "Dictate a message" });
  expect(calls.at(-1)?.command).toBe("plugin:openbot-desktop|speech_abort");
  // Nothing the recognizer said later writes over the typing.
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(box().textContent).toBe("Existing draft book a table for two, please");
});

test("web: Chrome's Web Speech API streams into the box, and Enter stops it without sending", async () => {
  noProvider();
  const recognitions = installChrome(null);
  const sent: string[] = [];
  const { view, box, enter } = renderComposer(false, sent);
  fireEvent.click(
    await view.findByRole("button", { name: "Dictate a message" }),
  );
  await waitFor(() =>
    expect(box().textContent).toBe(
      "Existing draft I am opening the expenses page",
    ),
  );
  const recognition = recognitions[0];
  expect(recognition?.continuous).toBe(true);
  expect(recognition?.interimResults).toBe(true);
  enter();
  await view.findByRole("button", { name: "Dictate a message" });
  expect(box().textContent).toBe(
    "Existing draft I am opening the expenses page",
  );
  expect(sent).toEqual([]);
  enter();
  await waitFor(() =>
    expect(sent).toEqual(["Existing draft I am opening the expenses page"]),
  );
});

test("web: a browser without the Web Speech API shows no microphone", async () => {
  noProvider();
  expect(liveDictationSource()).toBeNull();
  const { view } = renderComposer(false, []);
  await view.findByRole("button", { name: "Send message" });
  expect(view.queryByRole("button", { name: "Dictate a message" })).toBeNull();
});

test("a configured transcription provider still records and transcribes, even where speech recognition exists", async () => {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    transcription: true,
  });
  const recognitions = installChrome(null);
  const { calls } = installDesktopShell(desktop);
  const supported = spyOn(recording, "recordingSupported").mockReturnValue(
    true,
  );
  const start = spyOn(recording, "startRecording").mockResolvedValue({
    finish: async () => new Blob(["audio"], { type: "audio/webm" }),
    cancel() {},
  });
  try {
    const { view } = renderComposer(true, []);
    fireEvent.click(
      await view.findByRole("button", { name: "Dictate a message" }),
    );
    await view.findByRole("button", { name: "Stop and transcribe" });
    expect(start).toHaveBeenCalledTimes(1);
    expect(recognitions).toEqual([]);
    expect(calls).toEqual([]);
  } finally {
    supported.mockRestore();
    start.mockRestore();
  }
});

test("the Desktop window on Windows listens through the desktop app, and on Linux shows no microphone", () => {
  installDesktopShell();
  const agent = Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(navigator),
    "userAgent",
  );
  const as = (userAgent: string) =>
    Object.defineProperty(navigator, "userAgent", {
      configurable: true,
      get: () => userAgent,
    });
  try {
    as("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/142");
    expect(liveDictationSource()?.platform).toBe("windows");
    as("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15");
    expect(liveDictationSource()).toBeNull();
  } finally {
    delete (navigator as { userAgent?: string }).userAgent;
    if (agent) expect(navigator.userAgent).toBe(MAC);
  }
});
