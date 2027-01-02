import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { Composer } from "@/components/channels/composer/composer";
import { useHeldHint } from "@/components/channels/requests/held-hint";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { deploymentKeys } from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { heldOnThePage } from "@/lib/requests/held-for";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { ORGANIZATION_PATH, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A HELD "YES" SAYS WHY WHERE A SIGHTED PERSON LOOKS, NOT ONLY TO A SCREEN READER (the design's R50).
 *
 * Seen on staging: with a request open, a bare "yes" and Enter brought the card forward and kept the
 * words in the box, and only the dock's live region said why. Nothing on screen did. Now the message
 * box shows a line that says so, and names it as its description; it is no second live region. It
 * goes when the person edits the words, and when the request leaves the list (answered, or ended).
 *
 * The real dock, the real message box, the real query cache; only `fetch` stands in for the server.
 */
const NativeResponse = globalThis.Response;
const BOT = "ledger";
const HERE = "conv-hint";
const REQUESTS = `${ORGANIZATION_PATH}/people/me/requests`;

let served: Record<string, unknown>[] = [];
let originalFetch: typeof fetch;

const request = (id: string, kind: string, subject: string) => {
  const at = new Date(Date.UTC(2026, 11, 31, 10)).toISOString();
  return {
    id,
    version: 1,
    kind,
    state: "open",
    botId: BOT,
    askingBotId: BOT,
    conversationId: HERE,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject,
    message: null,
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind, id },
    job: null,
    later: null,
    receipt: null,
    ...(kind === "approval"
      ? { allowedDecisions: ["allow_once", "deny"] }
      : {}),
  };
};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (url.pathname === REQUESTS && method === "GET")
        return NativeResponse.json({
          requests: served,
          counts: { open: served.length, later: 0 },
          nextCursor: null,
        });
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

/** A conversation as far as a held "yes" goes: the dock, and the message box, as channel-chat.tsx joins them. */
function Conversation() {
  const dock = useHeldHint(
    useRequestDock({
      conversationId: HERE,
      botId: BOT,
      botName: "Ledger",
      savedFinishOf: () => null,
      active: true,
      onReplyMessage: async () => undefined,
    }),
    HERE,
  );
  return (
    <div>
      {dock.dock}
      <Composer
        compact
        hint={dock.hint}
        holdsForRequest={(draft) => {
          const held = heldOnThePage(draft, dock.requests, HERE);
          if (held) dock.messageSent(held.requestId);
          return held !== null;
        }}
        initialValue="yes"
        onSubmit={async () => undefined}
      />
    </div>
  );
}

function draw() {
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), true);
  queryClient.setQueryData(requestKeys.served(organization), true);
  return render(
    <QueryClientProvider client={queryClient}>
      <Conversation />
    </QueryClientProvider>,
  );
}

const editorOf = (view: ReturnType<typeof draw>) =>
  view.container.querySelector<HTMLElement>("[contenteditable]");

/** The element the message box names as its description, if any. */
const describing = (view: ReturnType<typeof draw>) => {
  const id = editorOf(view)?.getAttribute("aria-describedby");
  return id ? document.getElementById(id) : null;
};

/** Seen: nothing hides it, from the eye or from a screen reader. */
const seen = (element: HTMLElement) => {
  for (let at: HTMLElement | null = element; at; at = at.parentElement) {
    if (at.hidden || at.getAttribute("aria-hidden") === "true") return false;
    if (at.classList.contains("sr-only") || at.classList.contains("invisible"))
      return false;
  }
  return (element.textContent ?? "").trim().length > 0;
};

/** A live region: what a screen reader says as it changes. */
const live = (element: HTMLElement) =>
  element.closest('[role="status"], [role="alert"], [aria-live]') !== null;

async function holdYes(view: ReturnType<typeof draw>) {
  const form = view.container.querySelector("form");
  if (!form) throw new Error("no message box");
  fireEvent.submit(form);
  await waitFor(() => expect(describing(view)).not.toBeNull());
}

for (const [kind, subject] of [
  ["approval", "Send the invite to Sam"],
  ["question", "Include drafts?"],
] as const)
  test(`a ${kind} held a "yes": the box shows why, as its description, in no second live region`, async () => {
    served = [request("waits", kind, subject)];
    const view = draw();
    const dock = await view.findByRole("region", { name: "Pending requests" });
    await waitFor(() =>
      expect(within(dock).getByRole("heading", { level: 3 })).toBeTruthy(),
    );
    // Nothing is held yet: the box has no description.
    expect(describing(view)).toBeNull();

    await holdYes(view);
    const hint = describing(view);
    if (!hint) throw new Error("no hint");
    expect(seen(hint)).toBe(true);
    expect(live(hint)).toBe(false);
    // The words stay in the box.
    expect(editorOf(view)?.textContent).toBe("yes");
    await act(settleReactWork);
  });

test("the line goes once the person edits the box", async () => {
  served = [request("waits", "approval", "Send the invite to Sam")];
  const view = draw();
  await view.findByRole("region", { name: "Pending requests" });
  await holdYes(view);
  const editor = editorOf(view);
  if (!editor) throw new Error("no box");
  editor.focus();
  const caret = document.createRange();
  caret.selectNodeContents(editor);
  caret.collapse(false);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(caret);
  fireEvent.paste(editor, {
    clipboardData: {
      files: [],
      items: [],
      types: ["text/plain"],
      getData: (type: string) => (type === "text/plain" ? ", but EMEA" : ""),
    },
  });
  await waitFor(() => expect(describing(view)).toBeNull());
  expect(editor.hasAttribute("aria-describedby")).toBe(false);
  expect(
    view.container.querySelector('[data-slot="composer-hint"]'),
  ).toBeNull();
  await act(settleReactWork);
});

test("the line goes once the request is answered or ends, and leaves the list", async () => {
  served = [request("waits", "question", "Include drafts?")];
  const view = draw();
  await view.findByRole("region", { name: "Pending requests" });
  await holdYes(view);
  served = [];
  await act(() => queryClient.invalidateQueries({ queryKey: requestKeys.all }));
  await waitFor(() => expect(describing(view)).toBeNull());
  expect(
    view.container.querySelector('[data-slot="composer-hint"]'),
  ).toBeNull();
  await act(settleReactWork);
});
