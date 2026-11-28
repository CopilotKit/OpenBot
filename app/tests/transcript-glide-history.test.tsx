import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { type ReactElement, StrictMode } from "react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { settleReactWork } from "./settle-react-work";

/**
 * History never glides; a send does.
 *
 * The viewport takes `scroll-behavior: smooth` for a beat when the person sends something, so the
 * scroller's move to their message animates. History must never get that beat: a conversation
 * that opens jumps to its end. Seen on Windows (#1510): entering a long conversation scrolled
 * through its whole history, from the earliest message down to the newest, before it stopped.
 *
 * History keeps arriving after a conversation opened: the gateway snapshot can lag the store, so
 * the stored thread merges in after the restore gate lifts, a slow voice service delivers its cards
 * late, a roster re-read adds a turn. When that brings a newer message from the person, the newest
 * person-sent row changes exactly as it does for a send. What tells them apart is what arrived with
 * it: a send is one turn of the person's own (its words, and the files sent with them, if any);
 * history is turns, or the Bot's rows with them.
 *
 * Each case also runs under StrictMode, which renders every update twice in development: whatever
 * decides the glide must come out the same both times.
 *
 * Harness as in `transcript-open.test.tsx`: one document for the file, cleaned per test.
 */

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function user(id: string, text: string): Message {
  return { id, role: "user", content: text };
}

function assistant(id: string, text: string): Message {
  return { id, role: "assistant", content: text };
}

/** A message sent with a file and words, as the composer sends it: two rows, one turn. */
function userWithFile(id: string, text: string): Message {
  return {
    id,
    role: "user",
    content: [
      {
        type: "image",
        source: { type: "url", value: "/api/attachments/att-1" },
      },
      { type: "text", text },
    ],
  } as unknown as Message;
}

function viewport(container: HTMLElement): HTMLElement {
  const element = container.querySelector(
    '[data-slot="message-scroller-viewport"]',
  );
  expect(element).not.toBeNull();
  return element as HTMLElement;
}

const MODES = [
  { name: "", wrap: (node: ReactElement) => node },
  {
    name: " (StrictMode)",
    wrap: (node: ReactElement) => <StrictMode>{node}</StrictMode>,
  },
];

for (const { name, wrap } of MODES) {
  test(`opening a conversation does not glide${name}`, () => {
    const history = [
      user("u1", "one"),
      assistant("a1", "two"),
      user("u2", "three"),
      assistant("a2", "four"),
    ];
    const view = render(wrap(<ChatTranscript messages={[]} restoring />));
    view.rerender(wrap(<ChatTranscript messages={history} restoring />));
    view.rerender(
      wrap(<ChatTranscript messages={history} restoring={false} />),
    );

    expect(viewport(view.container).style.scrollBehavior).toBe("");
  });

  test(`history merging in after opening does not glide${name}`, () => {
    // The gateway snapshot so far: two turns. The conversation opens on it.
    const partial = [user("u1", "one"), assistant("a1", "two")];
    const view = render(wrap(<ChatTranscript messages={partial} restoring />));
    view.rerender(
      wrap(<ChatTranscript messages={partial} restoring={false} />),
    );
    expect(viewport(view.container).style.scrollBehavior).toBe("");

    // The stored thread merges in: more turns, with a newer message from the person last.
    const full = [
      ...partial,
      user("u2", "three"),
      assistant("a2", "four"),
      user("u3", "five"),
      assistant("a3", "six"),
    ];
    view.rerender(wrap(<ChatTranscript messages={full} restoring={false} />));

    expect(viewport(view.container).style.scrollBehavior).toBe("");
  });

  test(`one turn read back with its answer does not glide${name}`, () => {
    const partial = [user("u1", "one"), assistant("a1", "two")];
    const view = render(
      wrap(<ChatTranscript messages={partial} restoring={false} />),
    );

    view.rerender(
      wrap(
        <ChatTranscript
          messages={[...partial, user("u2", "three"), assistant("a2", "four")]}
          restoring={false}
        />,
      ),
    );

    expect(viewport(view.container).style.scrollBehavior).toBe("");
  });

  test(`a message sent while the conversation is open glides${name}`, () => {
    const history = [user("u1", "one"), assistant("a1", "two")];
    const view = render(
      wrap(<ChatTranscript messages={history} restoring={false} />),
    );
    expect(viewport(view.container).style.scrollBehavior).toBe("");

    view.rerender(
      wrap(
        <ChatTranscript
          messages={[...history, user("u2", "sent just now")]}
          restoring={false}
        />,
      ),
    );

    expect(viewport(view.container).style.scrollBehavior).toBe("smooth");
  });

  test(`a message sent with a file glides${name}`, () => {
    const history = [user("u1", "one"), assistant("a1", "two")];
    const view = render(
      wrap(<ChatTranscript messages={history} restoring={false} />),
    );

    view.rerender(
      wrap(
        <ChatTranscript
          messages={[...history, userWithFile("u2", "here is the chart")]}
          restoring={false}
        />,
      ),
    );

    expect(viewport(view.container).style.scrollBehavior).toBe("smooth");
  });

  test(`a send after the Bot answered still glides${name}`, () => {
    // The Bot's rows arrive in renders of their own before the next send; they are not history.
    const first = [user("u1", "one")];
    const view = render(
      wrap(<ChatTranscript messages={first} restoring={false} />),
    );
    const answered = [...first, assistant("a1", "two")];
    view.rerender(
      wrap(<ChatTranscript messages={answered} restoring={false} />),
    );

    view.rerender(
      wrap(
        <ChatTranscript
          messages={[...answered, user("u2", "and another")]}
          restoring={false}
        />,
      ),
    );

    expect(viewport(view.container).style.scrollBehavior).toBe("smooth");
  });
}
