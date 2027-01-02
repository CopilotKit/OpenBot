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
import { Composer } from "@/components/channels/composer/composer";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { DesktopSpeechEvent } from "@/lib/desktop/speech";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import {
  type DesktopShellOptions,
  installDesktopShell,
  removeDesktopShell,
} from "./desktop-shell.fixture";
import { settleReactWork } from "./settle-react-work";

/**
 * DICTATION IN THE NEW DESIGN'S BOX (the design's `#dictation`: Cancel, the time, the meter, Stop and
 * transcribe, Transcribe and send), in the one box every conversation, subthread, group and Home
 * draws, for both ways OpenBot dictates:
 * - recording, when OpenBot has a transcription provider: the browser's MediaRecorder, faked here as
 *   the platform behaves (getUserMedia, `start(timeslice)`, then `dataavailable` and `stop` after
 *   `stop()`), and the server's createTranscription, answered over fetch;
 * - live, without one: the desktop app's recognizer, faked by the same channel contract its real
 *   commands keep (desktop-shell.fixture.ts).
 *
 * Cancel sends nothing and leaves the box as it was; Stop and transcribe puts the words in the box and
 * sends nothing; Transcribe and send sends once, however often it is pressed. A problem is said inside
 * the box's own panel (the form), never above it.
 */

const MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const PLAN_PATH = "/api/v2/organizations/default/plan";
const ME_PATH = "/api/v2/organizations/default/people/me";
const TRANSCRIBE_PATH = "/api/v2/organizations/default/transcriptions";
const originalFetch = globalThis.fetch;
let unrouted: string[] = [];
let transcriptions = 0;
/** How the server answers a transcription: the words, or a refusal with its status. */
let transcribes: { text: string } | { status: number } = { text: "" };

beforeAll(() =>
  GlobalRegistrator.register({
    url: "http://127.0.0.1/",
    settings: { navigator: { userAgent: MAC } },
  }),
);
beforeEach(() => {
  unrouted = [];
  transcriptions = 0;
  setCurrentOrganization("default");
  queryClient.setQueryData(deploymentKeys.redesign("default"), true);
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        location.href,
      );
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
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
      if (method === "POST" && url.pathname === TRANSCRIBE_PATH) {
        transcriptions++;
        if ("status" in transcribes)
          return Response.json(
            {
              error: {
                code: "PAYLOAD_TOO_LARGE",
                message: "That recording is too long. Record a shorter one.",
              },
            },
            { status: transcribes.status },
          );
        return Response.json(transcribes);
      }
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
  removeRecorder();
  expect(unrouted).toEqual([]);
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/* The browser's recorder, as the platform behaves. */

type Track = { stopped: boolean; stop(): void };
let tracks: Track[] = [];

class FakeMediaRecorder {
  static isTypeSupported(type: string) {
    return type === "audio/webm;codecs=opus" || type === "audio/webm";
  }
  state: "inactive" | "recording" = "inactive";
  readonly mimeType: string;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(
    readonly stream: unknown,
    options: { mimeType: string },
  ) {
    this.mimeType = options.mimeType;
  }
  start() {
    this.state = "recording";
  }
  /** As a browser does: the last chunk, then `stop`, each as its own event after the call. */
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    setTimeout(() => {
      this.ondataavailable?.({
        data: new Blob(["spoken words"], { type: this.mimeType }),
      });
      this.onstop?.();
    }, 0);
  }
}

function installRecorder(denied = false) {
  tracks = [];
  const scope = globalThis as { MediaRecorder?: unknown };
  scope.MediaRecorder = FakeMediaRecorder;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => {
        if (denied)
          throw new DOMException("Permission denied", "NotAllowedError");
        const track: Track = {
          stopped: false,
          stop() {
            this.stopped = true;
          },
        };
        tracks.push(track);
        return { getTracks: () => [track] };
      },
    },
  });
}

function removeRecorder() {
  delete (globalThis as { MediaRecorder?: unknown }).MediaRecorder;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: undefined,
  });
}

function capabilities(transcription: boolean) {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    transcription,
  });
}

function renderBox(sent: string[]) {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <Composer
          glass="conversation"
          initialValue="Existing draft"
          onSubmit={(draft) => {
            sent.push(draft.text);
          }}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  const box = () => view.queryByRole("textbox", { name: "Message" });
  const press = (name: string) =>
    fireEvent.click(view.getByRole("button", { name }));
  return { view, box, press };
}

/** Inside the new design's box: its own panel, the glass form, not above or below it. */
const inPanel = (element: Element) =>
  element.closest('form[data-glass][data-slot="composer"]') !== null;

const said = (index: number, text: string, final = false) =>
  ({ type: "result", index, text, final }) satisfies DesktopSpeechEvent;
const desktop: DesktopShellOptions = {
  heard: [said(0, "book a"), said(0, "book a table"), said(1, "for two")],
  atStop: [said(1, "for two tonight", true)],
};
const DICTATED = "Existing draft book a table for two tonight";

/** The line has the box's place, inside the box's panel, its Cancel holding the caret. */
async function lineShown(view: ReturnType<typeof renderBox>) {
  const cancel = await view.view.findByRole("button", {
    name: "Cancel dictation",
  });
  expect(inPanel(cancel)).toBe(true);
  expect(view.box()).toBeNull();
  expect(document.activeElement).toBe(cancel);
  expect(view.view.getByRole("timer").textContent).toMatch(/^\d\d:\d\d$/);
  return cancel;
}

for (const control of ["cancel", "stop", "send"] as const) {
  test(`live dictation in the new box: ${control}`, async () => {
    capabilities(false);
    installDesktopShell(desktop);
    const sent: string[] = [];
    const view = renderBox(sent);
    fireEvent.click(
      await view.view.findByRole("button", { name: "Dictate a message" }),
    );
    await lineShown(view);
    // What it hears is drawn on the line, as it is heard.
    await view.view.findByText("book a table for two");

    if (control === "cancel") {
      view.press("Cancel dictation");
      await waitFor(() =>
        expect(view.box()?.textContent).toBe("Existing draft"),
      );
      expect(sent).toEqual([]);
      return;
    }
    if (control === "stop") {
      view.press("Stop and transcribe");
      await waitFor(() => expect(view.box()?.textContent).toBe(DICTATED));
      expect(sent).toEqual([]);
      return;
    }
    const send = view.view.getByRole("button", { name: "Transcribe and send" });
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() => expect(sent).toEqual([DICTATED]));
    await settleReactWork();
    expect(sent).toEqual([DICTATED]);
  });
}

test("live dictation in the new box: a refused microphone is said inside the panel, and Cancel lets it go", async () => {
  capabilities(false);
  installDesktopShell({ fails: "not-allowed" });
  const sent: string[] = [];
  const view = renderBox(sent);
  fireEvent.click(
    await view.view.findByRole("button", { name: "Dictate a message" }),
  );
  const alert = await view.view.findByRole("alert");
  expect(inPanel(alert)).toBe(true);
  expect(view.box()).toBeNull();
  view.press("Cancel dictation");
  await waitFor(() => expect(view.box()?.textContent).toBe("Existing draft"));
  expect(view.view.queryByRole("alert")).toBeNull();
  expect(sent).toEqual([]);
});

for (const control of ["cancel", "stop", "send"] as const) {
  test(`recorded dictation in the new box: ${control}`, async () => {
    capabilities(true);
    installRecorder();
    transcribes = { text: "dictated words" };
    const sent: string[] = [];
    const view = renderBox(sent);
    fireEvent.click(
      await view.view.findByRole("button", { name: "Dictate a message" }),
    );
    await lineShown(view);
    // The real sound is drawn, from the recording's own stream.
    expect(view.view.getByRole("img")).toBeDefined();

    if (control === "cancel") {
      view.press("Cancel dictation");
      await waitFor(() =>
        expect(view.box()?.textContent).toBe("Existing draft"),
      );
      expect(tracks.every((track) => track.stopped)).toBe(true);
      expect(transcriptions).toBe(0);
      expect(sent).toEqual([]);
      return;
    }
    if (control === "stop") {
      view.press("Stop and transcribe");
      await waitFor(() =>
        expect(view.box()?.textContent).toBe("Existing draft dictated words"),
      );
      expect(transcriptions).toBe(1);
      expect(sent).toEqual([]);
      return;
    }
    const send = view.view.getByRole("button", { name: "Transcribe and send" });
    fireEvent.click(send);
    fireEvent.click(send);
    await waitFor(() =>
      expect(sent).toEqual(["Existing draft dictated words"]),
    );
    await settleReactWork();
    expect(transcriptions).toBe(1);
    expect(sent).toEqual(["Existing draft dictated words"]);
  });
}

for (const problem of ["denied", "too long"] as const) {
  test(`recorded dictation in the new box: ${problem} is said inside the panel`, async () => {
    capabilities(true);
    installRecorder(problem === "denied");
    transcribes = { status: 413 };
    const sent: string[] = [];
    const view = renderBox(sent);
    fireEvent.click(
      await view.view.findByRole("button", { name: "Dictate a message" }),
    );
    if (problem === "too long") {
      await lineShown(view);
      view.press("Transcribe and send");
    }
    const alert = await view.view.findByRole("alert");
    expect(inPanel(alert)).toBe(true);
    expect(view.box()).toBeNull();
    // The way on: the recording is kept for another try, or a new one.
    expect(
      view.view.getByRole("button", {
        name: problem === "denied" ? "Record again" : "Retry",
      }),
    ).toBeDefined();
    expect(sent).toEqual([]);
    view.press("Cancel dictation");
    await waitFor(() => expect(view.box()?.textContent).toBe("Existing draft"));
    expect(sent).toEqual([]);
  });
}
