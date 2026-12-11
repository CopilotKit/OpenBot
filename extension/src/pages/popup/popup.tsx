import { installOnDeviceSpeech } from "@openbot/shared/on-device-speech";
import type { LearningSpaceState } from "@openbot/shared/recorder-api";
import { IconAlertTriangle } from "@/components/icons";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type {
  PageResponse,
  PageStateResponse,
  PageToBackground,
} from "../../protocol/messages";
import { COMPANY_SIGN_IN_REQUIRED } from "../../shared/openbot-client";
import { narrationLanguage } from "../../shared/speech-language";
import { BotBrowserSection } from "../ui/bot-browser";
import { Page } from "../ui/page";
import { ask as askBackground } from "../ui/runtime";
import { desktopSentence } from "./desktop-sentence";
import { Notices } from "./notices";
import { RecordForm } from "./record-form";
import {
  AfterStop,
  afterStopLearningSentence,
  RecordingView,
} from "./recording-view";
import {
  microphoneState as defaultMicrophoneState,
  pageLanguage as defaultPageLanguage,
} from "./voice";

type PopupDeps = {
  ask: typeof askBackground;
  activeTabId: () => Promise<number>;
  pageLanguage: (tabId: number) => Promise<string | null>;
  browserLanguage: () => string;
  microphoneState: () => Promise<PermissionState | null>;
  /** The browser's speech recognition, which downloads a language for on-device recognition on the person's click. */
  Recognition: unknown;
  /** Calls `changed` whenever something page.state answers with changes; returns how to stop. */
  watchState: (changed: () => void) => () => void;
};

/** What page.state reads (recording.ts `pageState`), by storage area; every managed key (the policy) counts. */
const STATE_KEYS: Record<string, ReadonlySet<string> | "all"> = {
  session: new Set(["recorder", "me"]),
  local: new Set([
    "connection",
    "drains",
    "notice",
    "narration",
    "excludedSites",
  ]),
  managed: "all",
};

/**
 * The service worker keeps everything page.state answers with in storage, writing it as it changes (the recorder's
 * state after every transition), so the popup hears each change from chrome.storage.onChanged and asks again then. It
 * used to ask every second while a recording ran, a message to the service worker each time whether anything had
 * changed or not. The held steps and the rest, which page.state never reads, change nothing here.
 */
function watchStoredState(changed: () => void): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) => {
    const keys = STATE_KEYS[area];
    if (keys === undefined) return;
    if (keys === "all" || Object.keys(changes).some((key) => keys.has(key)))
      changed();
  };
  chrome.storage.onChanged.addListener(listener);
  return () => chrome.storage.onChanged.removeListener(listener);
}

/** The active tab; in the e2e variant only, the tab named by RECORDER_E2E_TARGET_TAB (Playwright cannot click the toolbar). */
async function activeTabId(): Promise<number> {
  if (import.meta.env.RECORDER_VARIANT === "e2e") {
    const target = Number(
      new URLSearchParams(location.search).get("RECORDER_E2E_TARGET_TAB"),
    );
    if (Number.isInteger(target) && target > 0) return target;
  }
  const [tab] = await chrome.tabs.query({
    active: true,
    currentWindow: true,
  });
  if (tab?.id === undefined) throw new Error("No active tab");
  return tab.id;
}

const openTab = (url: string) => {
  void chrome.tabs.create({ url });
};

/**
 * The toolbar popup. Signed out: how to connect, plus any recordings kept in this browser (with Discard). Connected:
 * the title and Record (every recording goes into the person's own Learning space); while recording, time, actions,
 * the capture rows, Stop and Start over; after Stop, that the recording went to Intelligence and into their Learning
 * space, and what is still sending or kept.
 */
export function Popup({ deps }: { deps?: Partial<PopupDeps> }) {
  const ask = deps?.ask ?? askBackground;
  const tabId = deps?.activeTabId ?? activeTabId;
  const readPageLanguage = deps?.pageLanguage ?? defaultPageLanguage;
  const browserLanguage = deps?.browserLanguage ?? (() => navigator.language);
  const watchState = deps?.watchState ?? watchStoredState;
  const [readMicrophone] = useState(
    () => deps?.microphoneState ?? defaultMicrophoneState,
  );
  const Recognition =
    deps && "Recognition" in deps
      ? deps.Recognition
      : (globalThis as { SpeechRecognition?: unknown }).SpeechRecognition;
  /** On the person's click, while it still counts: the browser downloads (or unmasks) a language for recognition on
   * their own computer only on one (@openbot/shared/on-device-speech). Not waited for: the Voice row says while it
   * downloads, and voice starts once it is there. */
  const getSpeech = (language: string) =>
    void installOnDeviceSpeech(Recognition, language);
  const [view, setView] = useState<PageStateResponse | null>(null);
  const [learning, setLearning] = useState<LearningSpaceState | null>(null);
  const [desktop, setDesktop] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [microphone, setMicrophone] = useState<PermissionState | null>(null);

  const refresh = useCallback(async () => {
    const answer = await ask<PageResponse>({ type: "page.state" });
    if (!answer.ok) {
      setError(answer.error);
      return;
    }
    if (!("state" in answer)) return;
    setView(answer);
    if (answer.connection) {
      const space = await ask<PageResponse>({ type: "page.learning" });
      if (space.ok && "learning" in space) setLearning(space.learning);
      else if (!space.ok) setError(space.error);
    } else {
      const probe = await ask<PageResponse>({
        type: "page.desktop.available",
      });
      setDesktop(probe.ok && "available" in probe && probe.available);
    }
  }, [ask]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // The state changes under the popup (a recording runs, the last of one is still sending, a page's Keep going): asked
  // again when storage says it changed, one answer at a time, the last change always asked about.
  useEffect(() => {
    let alive = true;
    let asking = false;
    let again = false;
    const reread = async () => {
      if (asking) {
        again = true;
        return;
      }
      asking = true;
      try {
        do {
          again = false;
          const answer = await ask<PageResponse>({ type: "page.state" });
          if (alive && answer.ok && "state" in answer) setView(answer);
        } while (again && alive);
      } catch {
        // The service worker could not answer this once: the next change asks again.
      } finally {
        asking = false;
      }
    };
    const stop = watchState(() => void reread());
    return () => {
      alive = false;
      stop();
    };
  }, [ask, watchState]);

  // Read when the popup opens: the Record form offers the setup page when the microphone is not allowed.
  useEffect(() => {
    let mounted = true;
    readMicrophone().then((state) => {
      if (mounted) setMicrophone(state);
    });
    return () => {
      mounted = false;
    };
  }, [readMicrophone]);

  const dismiss = async () => {
    await ask({ type: "page.notice.dismiss" });
    await refresh();
  };

  const act = async (message: PageToBackground) => {
    setBusy(true);
    setError(null);
    try {
      const answer = await ask(message);
      if (!answer.ok) setError(answer.error);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  const discardKept = () => act({ type: "page.kept.discard" });
  /** A page of an OpenBot, opened by the service worker: OpenBot Desktop's own through the entry address its native host
   * answers, since the personal edition only admits requests carrying its install's token, and any other as it is. */
  const openOpenBot = async (url: string) => {
    setError(null);
    const answer = await ask({ type: "page.openbot.open", url });
    if (!answer.ok) setError(answer.error);
  };

  if (!view) {
    return (
      <Page title="OpenBot Recorder" width="popup">
        {error ? <ErrorLine message={error} /> : null}
      </Page>
    );
  }

  const { connection, policy, state } = view;

  if (!connection) {
    const openAddress = !policy.invalid ? policy.openbotUrl : null;
    return (
      <Page
        title="Connect the Recorder to OpenBot"
        description="Open OpenBot, go to Settings, Browsers, and choose Connect this browser."
        width="popup"
      >
        <Notices notice={view.notice} kept={state.kept} onDismiss={dismiss} />
        {/* Signed out with recordings kept for the person (Decision 19): how to send them, or Discard. */}
        <AfterStop state={state} connected={false} onDiscard={discardKept} />
        {policy.invalid ? (
          <p className="mt-4 text-muted-foreground text-sm">
            Your organization's Recorder policy names an OpenBot address the
            Recorder cannot use. Ask your IT team.
          </p>
        ) : null}
        <div className="mt-4 flex flex-col gap-2">
          {openAddress ? (
            <Button
              size="lg"
              onClick={() => {
                const origin = new URL(openAddress);
                void openOpenBot(`${origin.origin}/settings/browsers`);
              }}
            >
              Open {new URL(openAddress).host}
            </Button>
          ) : null}
          {desktop ? (
            <Button
              size="lg"
              variant="secondary"
              onClick={async () => {
                setError(null);
                const answer = await ask<PageResponse>({
                  type: "page.connect.desktop",
                });
                // A good ping does not promise a good handoff: OpenBot Desktop says why it could not connect. Connected,
                // the refresh shows the Record form; there is no Connect page to confirm.
                if (!answer.ok) setError(answer.error);
                else if ("connected" in answer && !answer.connected)
                  setError(desktopSentence(answer.reason));
                await refresh();
              }}
            >
              Connect with OpenBot Desktop
            </Button>
          ) : null}
        </div>
        {error ? <ErrorLine message={error} /> : null}
      </Page>
    );
  }

  // Records at once: website access came with the install, and a recording without the microphone goes on (its Voice
  // row says so and offers the setup page). The popup never opens a tab or asks for a permission here.
  const record = async (title: string) => {
    setBusy(true);
    setError(null);
    try {
      const tab = await tabId();
      const language = narrationLanguage(
        await readPageLanguage(tab),
        browserLanguage(),
      );
      if (view.narration === "on") getSpeech(language);
      const answer = await ask({
        type: "page.record",
        title,
        tabId: tab,
        language,
      });
      if (!answer.ok) setError(answer.error);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  // Only ever on the person's click: the setup page asks for the microphone on a tab they can see.
  const allowMicrophone = () => openTab(chrome.runtime.getURL("setup.html"));

  /** The person's choice to narrate, kept for every recording. On asks for the speech recognition of their own language
   * on this click, and for the microphone where the browser has not allowed it (on the setup page: a popup cannot show
   * the browser's prompt). */
  const chooseNarration = async (on: boolean) => {
    if (on) getSpeech(narrationLanguage(null, browserLanguage()));
    await act({ type: "page.narration", on });
    if (on && microphone !== "granted") allowMicrophone();
  };

  const shownError = error ?? state.error ?? null;
  const botBrowserDeps = {
    ask,
    ...(deps?.watchState ? { watch: deps.watchState } : {}),
  };
  return (
    <Page
      title={connection.user.name}
      description={
        connection.organizationName
          ? `Records into ${connection.organizationName} on ${new URL(connection.openbotUrl).host}`
          : new URL(connection.openbotUrl).host
      }
      width="popup"
    >
      <Notices notice={view.notice} kept={state.kept} onDismiss={dismiss} />
      {/* A Bot using this browser now, first, with Stop. */}
      <BotBrowserSection compact show="sessions" deps={botBrowserDeps} />
      {state.phase === "idle" ? (
        <AfterStop
          state={state}
          connected
          openbotUrl={connection.openbotUrl}
          onOpenOpenBot={openOpenBot}
          onDiscard={discardKept}
        />
      ) : (
        <RecordingView
          state={state}
          busy={busy}
          actions={{
            onStop: () => act({ type: "page.stop" }),
            onRestart: () => act({ type: "page.restart" }),
            onNotice: (choice) => act({ type: "page.notice", choice }),
            voice: {
              onMute: (muted) => act({ type: "page.voice", muted }),
              onAllowMicrophone: allowMicrophone,
              // The language the browser has to download, on this click, then voice on: it starts once it is there.
              onDownload: (language) => {
                getSpeech(language);
                void act({ type: "page.voice", muted: false });
              },
            },
          }}
        />
      )}
      {state.phase === "idle" ? (
        <RecordForm
          learning={learning}
          busy={busy}
          onRecord={record}
          learningShown={afterStopLearningSentence(state, true)}
          microphoneBlocked={microphone === "denied" || microphone === "prompt"}
          onAllowMicrophone={allowMicrophone}
          narration={view.narration}
          onNarration={(on) => void chooseNarration(on)}
        />
      ) : null}
      {/* The switch that lets Bots use this browser (background/bot-browser). */}
      <BotBrowserSection compact show="switch" deps={botBrowserDeps} />
      {shownError ? <ErrorLine message={shownError} /> : null}
      {/* Held out until they sign in through their company: the way in is in OpenBot, which shows it on any page. */}
      {shownError === COMPANY_SIGN_IN_REQUIRED ? (
        <div className="mt-3">
          <Button
            onClick={() =>
              void openOpenBot(`${new URL(connection.openbotUrl).origin}/`)
            }
            size="lg"
          >
            Sign in with your company
          </Button>
        </div>
      ) : null}
    </Page>
  );
}

function ErrorLine({ message }: { message: string }) {
  return (
    <p
      className="mt-4 flex items-start gap-1.5 text-destructive text-sm"
      role="alert"
    >
      <IconAlertTriangle className="mt-0.5 size-4 shrink-0" />
      {message}
    </p>
  );
}
