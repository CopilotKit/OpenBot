import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Composer } from "@/components/channels/composer/composer";
import {
  conversationDraftKey,
  putWordsInBox,
} from "@/components/channels/composer/saved-draft";
import { sendOnOpen } from "@/components/channels/composer/send-on-open";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { forgetThePage } from "@/lib/page-memory";
import { queryClient } from "@/query-client";
import { problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";
import { signedInForEachTest } from "./signed-in";

// Somebody signed in: what the page keeps of theirs is kept as theirs (tests/signed-in.ts).
signedInForEachTest();

/**
 * "START TASK" SENDS THE TASK AS THE BOT'S CHAT OPENS, ONCE, AND NEVER AGAIN.
 *
 * The design's "Give a task" → "Start task" opens the Bot's main chat and sends the words straight
 * away. Opening a screen never acts on its own, so the words are asked for by the press, held in
 * memory alone (never in the address, never in storage) and taken by the box as it reads them: a
 * remount, a second view or a reload finds nothing to send. The box sends them through its own Send,
 * so a send that fails puts the words back in the box to send again, and a box holding a draft keeps
 * it.
 *
 * The real composer, with its real Send; the caller's `onSubmit` is the whole of what a turn is from
 * inside the box, as in `composer-send-failure.test.tsx`.
 */
const CONVERSATION = "main-ledger";

const originalFetch = globalThis.fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/channel/main-ledger" });
  setCurrentOrganization("org-1");
  // Nothing here needs the server: what the box reads of it is refused, as an offline page would be.
  globalThis.fetch = Object.assign(async () => problem(404, "Not here."), {
    preconnect: () => undefined,
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  forgetThePage();
  window.localStorage.clear();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function typedText(container: HTMLElement): string {
  return container.querySelector("[contenteditable]")?.textContent ?? "";
}

function box(onSubmit: (draft: { text: string }) => Promise<void> | void) {
  return (
    <QueryClientProvider client={queryClient}>
      <Composer
        channelId={CONVERSATION}
        compact
        draftKey={conversationDraftKey(CONVERSATION)}
        onSubmit={onSubmit}
      />
    </QueryClientProvider>
  );
}

test("the task is sent once as the chat opens; a remount and a reload send nothing again", async () => {
  const sent: string[] = [];
  const record = (draft: { text: string }) => {
    sent.push(draft.text);
  };
  const before = window.location.href;
  sendOnOpen(CONVERSATION, "  Draft the Q3 renewal plan  ");
  // Nothing about it in the address.
  expect(window.location.href).toBe(before);

  const first = render(box(record));
  await waitFor(() => expect(sent).toEqual(["Draft the Q3 renewal plan"]));
  expect(typedText(first.container)).toBe("");

  // The same chat opened again: nothing left to send.
  first.unmount();
  const again = render(box(record));
  await act(async () => settleReactWork());
  again.unmount();

  // A reload: the page forgets what it held, and the chat opens with nothing to send.
  forgetThePage();
  render(box(record));
  await act(async () => settleReactWork());
  expect(sent).toEqual(["Draft the Q3 renewal plan"]);
});

test("asked for, then the page reloaded before the chat opened: nothing is sent", async () => {
  const sent: string[] = [];
  sendOnOpen(CONVERSATION, "Draft the Q3 renewal plan");
  forgetThePage();
  const view = render(box((draft) => void sent.push(draft.text)));
  await act(async () => settleReactWork());
  expect(sent).toEqual([]);
  expect(typedText(view.container)).toBe("");
});

test("a send that fails leaves the task in the box to send again", async () => {
  let fail!: (error: Error) => void;
  const refused = new Promise<void>((_, reject) => {
    fail = reject;
  });
  sendOnOpen(CONVERSATION, "Draft the Q3 renewal plan");
  const view = render(box(() => refused));
  await waitFor(() =>
    expect(
      (view.getByLabelText("Send message") as HTMLButtonElement).disabled,
    ).toBe(true),
  );
  fail(new Error("the turn could not be started"));
  await act(async () => {
    await refused.catch(() => undefined);
  });
  expect(typedText(view.container)).toContain("Draft the Q3 renewal plan");
  expect(
    (view.getByLabelText("Send message") as HTMLButtonElement).disabled,
  ).toBe(false);
});

test("Home's files go with its words: on the strip first, and the message once they are up", async () => {
  const refused = globalThis.fetch;
  let uploads = 0;
  globalThis.fetch = Object.assign(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
      const file = (init?.body as FormData | undefined)?.get("file");
      if (!(file instanceof File)) return problem(404, "Not here.");
      uploads += 1;
      return Response.json(
        { id: `stored-${uploads}`, name: file.name, mimeType: "text/plain" },
        { status: 201 },
      );
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
  try {
    const sent: { text: string; files: number }[] = [];
    sendOnOpen(CONVERSATION, "Summarise these", [
      new File(["q3"], "q3.txt", { type: "text/plain" }),
      new File(["q4"], "q4.txt", { type: "text/plain" }),
    ]);
    render(
      box((draft) => {
        const { attachments } = draft as { attachments?: unknown[] };
        sent.push({ text: draft.text, files: attachments?.length ?? 0 });
      }),
    );
    await waitFor(() =>
      expect(sent).toEqual([{ text: "Summarise these", files: 2 }]),
    );
    expect(uploads).toBe(2);
  } finally {
    globalThis.fetch = refused;
  }
});

test("a box holding a draft keeps it: the task goes ahead of it, unsent", async () => {
  // The draft is the signed-in person's (signedInForEachTest, above). Never a second person: one
  // answered as signed in forgets the page (lib/auth/person-change.ts).
  putWordsInBox(conversationDraftKey(CONVERSATION), "and the footer copy");
  const sent: string[] = [];
  sendOnOpen(CONVERSATION, "Draft the Q3 renewal plan");
  const view = render(box((draft) => void sent.push(draft.text)));
  await waitFor(() =>
    expect(typedText(view.container)).toBe(
      "Draft the Q3 renewal plan and the footer copy",
    ),
  );
  expect(sent).toEqual([]);
});
