import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Composer } from "@/components/channels/composer/composer";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { installChrome } from "./browser-narration.fixture";
import { installIosSafari } from "./ios-safari-speech.fixture";

/**
 * A conversation's message box on a page of its own, for composer-dictate-again.test.tsx to bundle and
 * load in Chromium and WebKit, and dictate into again and again. What the composer sends is listed
 * above the box.
 *
 * - `?source=chrome`: no transcription provider; the browser's Web Speech API is Chrome's, replayed
 *   from a recorded run (browser-narration.fixture.ts), and hears every time.
 * - `?source=ios`: no transcription provider; the Web Speech API is Safari's on iOS 27, which hears
 *   the first dictation and none after it (ios-safari-speech.fixture.ts, WebKit bug 321436).
 *   `&silent=1` is the same bug as first reported, where Stop on a deaf recognizer fires nothing.
 * - `?source=recording`: a transcription provider. The browser's real MediaRecorder records the
 *   microphone (Chromium's fake one, or `&microphone=tone`, a tone drawn by the page's own Web Audio),
 *   and the test answers each transcription.
 *
 * `window.dictationProbe` says what is still open: microphone tracks not yet ended, the app's audio
 * contexts not yet closed, and recognizers still running.
 */
const params = new URLSearchParams(location.search);
const source = params.get("source");
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  transcription: source === "recording",
});
setCurrentOrganization("org-1");

const NativeAudioContext = window.AudioContext;
const tracks: MediaStreamTrack[] = [];
const contexts: AudioContext[] = [];

if (params.get("microphone") === "tone") {
  Object.defineProperty(MediaDevices.prototype, "getUserMedia", {
    configurable: true,
    value: async () => {
      // The fake microphone's own context, not the app's, so not counted. No speakers to play to.
      const audio = new NativeAudioContext({
        sinkId: { type: "none" },
      } as AudioContextOptions);
      await audio.resume();
      const tone = audio.createOscillator();
      const microphone = audio.createMediaStreamDestination();
      tone.connect(microphone);
      tone.start();
      return microphone.stream;
    },
  });
}
const getUserMedia = MediaDevices.prototype.getUserMedia;
Object.defineProperty(MediaDevices.prototype, "getUserMedia", {
  configurable: true,
  value: async function (
    this: MediaDevices,
    constraints?: MediaStreamConstraints,
  ) {
    const stream = await getUserMedia.call(this, constraints);
    tracks.push(...stream.getTracks());
    return stream;
  },
});
// Every audio context the app opens (the recording's waveform), to see that each is closed.
window.AudioContext = class extends NativeAudioContext {
  constructor(options?: AudioContextOptions) {
    super(options);
    contexts.push(this);
  }
} as typeof AudioContext;

const recognitions =
  source === "ios"
    ? installIosSafari({ silent: params.get("silent") === "1" })
    : source === "chrome"
      ? installChrome(null)
      : [];

(window as { dictationProbe?: unknown }).dictationProbe = () => ({
  liveTracks: tracks.filter((track) => track.readyState !== "ended").length,
  openContexts: contexts.filter((context) => context.state !== "closed").length,
  recognitions: recognitions.length,
  runningRecognitions: recognitions.filter(
    (recognition) => (recognition as { running?: boolean }).running === true,
  ).length,
});

function Thread() {
  // The same words may be sent more than once, so each message is numbered as it is sent.
  const [sent, setSent] = useState<{ id: number; text: string }[]>([]);
  return (
    <div className="flex h-screen flex-col bg-background">
      <ul
        aria-label="Sent"
        className="flex min-h-0 flex-1 flex-col items-end justify-end gap-2 p-4 text-sm"
      >
        {sent.map((message) => (
          <li
            className="rounded-2xl bg-muted px-3 py-2 text-foreground"
            key={message.id}
          >
            {message.text}
          </li>
        ))}
      </ul>
      <div className="mx-auto w-full max-w-[calc(var(--container-3xl)+2rem)] shrink-0 px-4 pb-4">
        <Composer
          className="relative w-full mt-auto"
          compact
          onSubmit={(draft) => {
            setSent((current) => [
              ...current,
              { id: current.length, text: draft.text },
            ]);
          }}
        />
      </div>
    </div>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <Thread />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
