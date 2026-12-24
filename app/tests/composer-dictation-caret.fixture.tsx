import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { Composer } from "@/components/channels/composer/composer";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { installChrome } from "./browser-narration.fixture";
import { installDesktopShell } from "./desktop-shell.fixture";

/**
 * A conversation's message box on a page of its own, for composer-dictation-caret.test.tsx to bundle
 * and load in Chromium and WebKit. The speech sources are the ones composer-send-while-dictating uses:
 *
 * - `?source=web`: no transcription provider, and the browser's Web Speech API is Chrome's, replayed
 *   from a recorded run (browser-narration.fixture.ts).
 * - `?source=desktop`: no transcription provider, in the Desktop window, the desktop app faked by its
 *   channel contract. It hears "book a table for two", and hands over "tonight" once asked to stop.
 * - `?source=recording`: a transcription provider. The browser records the microphone (the test runs
 *   it with a fake one), and the test answers the transcription request. `&microphone=tone` makes the
 *   microphone a tone drawn by the page's own Web Audio, for Chromium on a Mac.
 *
 * `&draft=<words>` opens the box with those words already in it. `&layout=default` draws the full
 * composer Home uses instead of a conversation's compact one. `&theme=dark` draws it dark.
 * `&locked=1` locks the box to one Bot, as home's box is when a Bot in the Bots panel is pressed.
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
  installDesktopShell({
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
}

/** The Bot a locked box sends to, its chip first in the words. */
const LOCKED = {
  id: "general-assistant",
  name: "General Assistant",
  avatarSeed: "General Assistant",
};
const locked = params.get("locked") === "1";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <div className="flex h-screen flex-col justify-end bg-background">
          <div className="mx-auto w-full max-w-[calc(var(--container-3xl)+2rem)] shrink-0 px-4 pb-4">
            <Composer
              className="relative w-full mt-auto"
              compact={params.get("layout") !== "default"}
              initialValue={params.get("draft") ?? undefined}
              {...(locked ? { agents: [LOCKED], lockedAgent: LOCKED } : {})}
              onSubmit={() => {}}
            />
          </div>
        </div>
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
