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
 * `?skills=fresh` also hands the conversation's box its skills as new objects on every render, as a
 * screen that builds them inline would.
 *
 * `window.stream(true)` starts the answer and `window.stream(false)` ends it. `?token=<ms>` streams
 * slower than a word every 16 ms, for watching it.
 */
declare global {
  interface Window {
    stream: (on: boolean) => void;
  }
}

const params = new URLSearchParams(location.search);
const RENDER_MS = 8;
const TOKEN_MS = Number(params.get("token") ?? 16);
const FRESH_SKILLS = params.get("skills") === "fresh";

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

/** What the Bot writes, a word at a time, from the start again once it runs out. */
const ANSWER = (
  "Here is a first pass at the landing page. The opening section leads with the promise in one " +
  "line and a single button, so the page says what it is before it asks for anything. The second " +
  "section walks through the three things a team does in its first week, each with a short " +
  "example drawn from a real conversation, and a picture of the screen it happens on. The third " +
  "section answers the questions people ask on a first call: where their data lives, what a Bot " +
  "may touch, and how a person stays in charge of every change. The page closes on the same " +
  "button it opened with, and a line about pricing for anyone still deciding. For the visuals, " +
  "the screens are the product's own, cropped close enough to read, with nothing drawn on top of " +
  "them. Each example names the team it came from and what they were trying to get done, in their " +
  "words rather than ours. The tone stays plain: short sentences, no claims a reader cannot check, " +
  "and every number on the page linked to where it came from. I kept the copy for the second " +
  "section longest, because that is where a reader decides whether this is for them, but it can " +
  "come down by a third without losing an example if you would rather the page scrolled less. " +
  "Next I can draft the three examples in full, or mock up the opening section at a phone's width."
).split(" ");

/** The Bot's answer so far, laid out for as long as a long answer takes. */
function Answer({ words }: { words: number }) {
  const until = performance.now() + RENDER_MS;
  while (performance.now() < until) {
    // Standing in for the transcript's markdown, parsed and laid out again for every token.
  }
  return (
    <p className="text-sm">
      {Array.from({ length: words }, (_, i) => ANSWER[i % ANSWER.length]).join(
        " ",
      )}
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
      <div className="flex min-h-0 flex-1 flex-col justify-end overflow-hidden p-4">
        <Answer words={words} />
      </div>
      <div className="mx-auto w-full max-w-[calc(var(--container-3xl)+2rem)] shrink-0 px-4 pb-4">
        <Composer
          agents={toAgentOptions(PROFILES)}
          className="relative w-full mt-auto"
          compact
          commands={
            FRESH_SKILLS
              ? [
                  {
                    id: "standup-notes",
                    name: "Standup notes",
                    description: "Turn this conversation into standup notes",
                    kind: "action",
                    run: () => undefined,
                  },
                ]
              : undefined
          }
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
