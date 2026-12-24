import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { Composer } from "@/components/channels/composer/composer";
import {
  TYPING_EVERY_MS,
  TYPING_SHOWN_MS,
  typingLine,
  useSayTyping,
  useWhoIsTyping,
} from "@/components/channels/use-typing";
import { authKeys } from "@/lib/auth/queries";
import { deliverSharedLive } from "@/lib/live/shared-live";
import { queryClient } from "@/query-client";
import { conversationPath } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

const CHANNEL = "shared-typing";
const TYPING = conversationPath(CHANNEL, "/typing");
const posts: RequestInit[] = [];
let failTyping = false;
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === TYPING && init?.method === "POST") {
      posts.push(init);
      if (failTyping) return new Response(null, { status: 500 });
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 204 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  posts.length = 0;
  failTyping = false;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

test("the typing line names one, two, or says several", () => {
  expect(typingLine([])).toBeNull();
  expect(typingLine(["Ana"])).toBe("Ana is typing…");
  expect(typingLine(["Ana", "Ben"])).toBe("Ana and Ben are typing…");
  expect(typingLine(["Ana", "Ben", "Cy"])).toBe("Several people are typing…");
});

test("typing says so at most every 3 seconds", async () => {
  expect(TYPING_EVERY_MS).toBe(3_000);
  let now = 1_000_000;
  const { result } = renderHook(
    () => useSayTyping(CHANNEL, { now: () => now }),
    { wrapper },
  );
  act(() => {
    result.current();
    result.current();
    result.current();
  });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(new Headers(posts[0]?.headers).get("Idempotency-Key")).toBeTruthy();
  now += TYPING_EVERY_MS;
  act(() => result.current());
  await waitFor(() => expect(posts).toHaveLength(2));
});

test("a typing say the server refuses is let go", async () => {
  failTyping = true;
  const { result } = renderHook(() => useSayTyping(CHANNEL), { wrapper });
  act(() => result.current());
  await waitFor(() => expect(posts).toHaveLength(1));
  await settleReactWork();
});

test("the reader's own typing is not shown back", () => {
  const { result } = renderHook(() => useWhoIsTyping(CHANNEL, "priya"));
  act(() =>
    deliverSharedLive({
      kind: "typing",
      conversationId: CHANNEL,
      personId: "priya",
      name: "Priya",
    }),
  );
  expect(result.current).toEqual([]);
  act(() =>
    deliverSharedLive({
      kind: "typing",
      conversationId: CHANNEL,
      personId: "grace",
      name: "Grace",
    }),
  );
  expect(result.current).toEqual(["Grace"]);
});

test("a typing line goes away 6 seconds after the last word", async () => {
  expect(TYPING_SHOWN_MS).toBe(6_000);
  let now = 5_000_000;
  const { result } = renderHook(() =>
    useWhoIsTyping(CHANNEL, "priya", { now: () => now }),
  );
  const grace = () =>
    act(() =>
      deliverSharedLive({
        kind: "typing",
        conversationId: CHANNEL,
        personId: "grace",
        name: "Grace",
      }),
    );
  grace();
  now += 4_000;
  grace();
  // Six seconds after the first word, but only two after the last: still typing.
  now += 2_500;
  await act(settleReactWork);
  expect(result.current).toEqual(["Grace"]);
  now += 4_000;
  await waitFor(() => expect(result.current).toEqual([]), { timeout: 2_500 });
});

test("the box says the person is typing when its words change", async () => {
  queryClient.setQueryData(authKeys.currentUser(), { id: "priya" });
  let typed = 0;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Composer onSubmit={() => {}} onTyping={() => typed++} />
    </QueryClientProvider>,
  );
  const editor = view.container.querySelector(
    "[contenteditable]",
  ) as HTMLElement;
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
      getData: (type: string) => (type === "text/plain" ? "Hello" : ""),
    },
  });
  await waitFor(() => expect(typed).toBe(1));
  queryClient.removeQueries({ queryKey: authKeys.currentUser() });
});
