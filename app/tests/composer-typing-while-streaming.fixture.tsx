import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Composer } from "@/components/channels/composer/composer";
import { toAgentOptions } from "@/components/channels/composer/triggers";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";

/**
 * The message box under a Bot's answer as it streams in, for composer-typing-while-streaming.test.tsx
 * to bundle and load in a browser.
 *
 * The answer grows by a word every `TOKEN_MS`, from a timer, as a socket's messages arrive: each word
 * renders the page again at the default priority, as `useAgent`'s update does in `channel-chat.tsx`.
 * Drawing it takes `RENDER_MS`, standing in for the transcript laying out a long answer again. And
 * every render hands the box its Bots as new objects, built by `toAgentOptions`, as the screens do.
 *
 * `?layout=thread` (the default) is a conversation's compact box, with the props
 * `conversation-view.tsx` gives it: a turn in flight while the answer streams, and a queue to park
 * a message in. `?layout=home` is Home's box locked to a Bot, as `index.tsx` draws it when a Bot is
 * pressed in the Bots panel, with the page rendering again as a Bot works elsewhere.
 *
 * `window.stream(true)` starts the answer and `window.stream(false)` ends it.
 */
declare global {
  interface Window {
    stream: (on: boolean) => void;
  }
}

const params = new URLSearchParams(location.search);
const RENDER_MS = 8;
const TOKEN_MS = 16;

queryClient.setQueryData(deploymentKeys.capabilities(), {
  generativeUi: true,
  transcription: false,
});
queryClient.setQueryData(authKeys.currentUser(), {
  id: "u-1",
  name: "Dana Reyes",
  email: "dana@example.com",
});

const PROFILES = [{ id: "design-bot", name: "Design Bot", title: "Design" }];

/** The Bot's answer so far: a word per token, laid out for as long as a long answer takes. */
function Answer({ words }: { words: number }) {
  const until = performance.now() + RENDER_MS;
  while (performance.now() < until) {
    // Standing in for the transcript's markdown, parsed and laid out again for every token.
  }
  return (
    <p className="text-sm">
      {Array.from({ length: words }, (_, i) => `word${i}`).join(" ")}
    </p>
  );
}

function Page() {
  const [streaming, setStreaming] = useState(false);
  const [words, setWords] = useState(0);
  useEffect(() => {
    window.stream = setStreaming;
  }, []);
  useEffect(() => {
    if (!streaming) return;
    const id = setInterval(() => setWords((count) => count + 1), TOKEN_MS);
    return () => clearInterval(id);
  }, [streaming]);

  if (params.get("layout") === "home") {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background p-4">
        <Composer
          agents={toAgentOptions(PROFILES)}
          autoFocus
          className="w-full max-w-2xl"
          lockedAgent={toAgentOptions(PROFILES)[0]}
          onSubmit={() => undefined}
        />
        <div className="h-24 w-full max-w-2xl overflow-hidden">
          <Answer words={words} />
        </div>
      </div>
    );
  }
  return (
    <div className="flex h-svh flex-col bg-background">
      <div className="min-h-0 flex-1 overflow-hidden p-4">
        <Answer words={words} />
      </div>
      <div className="mx-auto w-full max-w-[calc(var(--container-3xl)+2rem)] shrink-0 px-4 pb-4">
        <Composer
          agents={toAgentOptions(PROFILES)}
          className="relative w-full mt-auto"
          compact
          onQueue={() => undefined}
          onSubmit={() => undefined}
          pending={streaming}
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
        <Page />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}
