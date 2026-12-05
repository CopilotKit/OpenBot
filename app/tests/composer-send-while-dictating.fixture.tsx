import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Composer } from "@/components/channels/composer/composer";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { installChrome } from "./browser-narration.fixture";
import { installDesktopShell } from "./desktop-shell.fixture";

/**
 * A conversation's message box on a page of its own, for composer-send-while-dictating.test.tsx to
 * bundle and load in Chromium and WebKit. What the composer sends is listed above the box.
 *
 * - `?source=web`: no transcription provider, and the browser's Web Speech API is Chrome's, replayed
 *   from a recorded run (browser-narration.fixture.ts).
 * - `?source=desktop`: no transcription provider, in the Desktop window, the desktop app faked by its
 *   channel contract. It hears "book a table for two", and hands over "tonight" only once asked to
 *   stop.
 * - `?source=recording`: a transcription provider. The browser records the microphone (the test runs
 *   it with a fake one), and the test answers the transcription request. `&microphone=tone` makes the
 *   microphone a tone drawn by the page's own Web Audio: a real MediaStream the browser's real
 *   MediaRecorder records, for Chromium on a Mac, whose fake capture device still waits on the
 *   system's microphone permission.
 *
 * `?theme=dark` draws it dark.
 */
const params = new URLSearchParams(location.search);
if (params.get("theme") === "dark")
  document.documentElement.classList.add("dark");

const source = params.get("source");
queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  transcription: source === "recording",
});
setCurrentOrganization("org-1");
if (params.get("microphone") === "tone") {
  Object.defineProperty(MediaDevices.prototype, "getUserMedia", {
    configurable: true,
    value: async () => {
      // No speakers to play to: the silent sink keeps the clock running without one.
      const audio = new AudioContext({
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
if (source === "web") installChrome(null);
if (source === "desktop") {
  const { calls } = installDesktopShell({
    heard: [
      { type: "result", index: 0, text: "book a table", final: false },
      { type: "result", index: 0, text: "book a table for two", final: false },
    ],
    atStop: [
      {
        type: "result",
        index: 0,
        text: "book a table for two tonight",
        final: true,
      },
    ],
  });
  /** What the page asked the desktop app, for the test to read. */
  (window as { shellCalls?: unknown }).shellCalls = calls;
}

function Thread() {
  const [sent, setSent] = useState<string[]>([]);
  return (
    <div className="flex h-screen flex-col bg-background">
      <ul
        aria-label="Sent"
        className="flex min-h-0 flex-1 flex-col items-end justify-end gap-2 p-4 text-sm"
      >
        {sent.map((message, index) => (
          <li
            className="rounded-2xl bg-muted px-3 py-2 text-foreground"
            // biome-ignore lint/suspicious/noArrayIndexKey: the list only grows
            key={index}
          >
            {message}
          </li>
        ))}
      </ul>
      <div className="mx-auto w-full max-w-[calc(var(--container-3xl)+2rem)] shrink-0 px-4 pb-4">
        <Composer
          className="relative w-full mt-auto"
          compact
          onSubmit={(draft) => {
            setSent((current) => [...current, draft.text]);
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
