import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { SEND_FILE_CONTENTS_TOOL } from "@openbot/shared/send-file";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { attachmentAddress } from "@/lib/channels/attachments";
import { SendFileTool } from "@/lib/copilot/send-file-tool";
import { readableTurns } from "@/lib/copilot/thread-messages";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * A file a Bot sent with its contents (`send_file`), as the conversation draws it, live and after a
 * reload: the same card a file from the Bot's computer draws.
 *
 * Found by a customer's connected Bot, which works on its own machine: it had no way to hand the
 * person a file, and told them to pick it up from a path there. The server now answers `send_file`
 * for every Bot in the shape `computer_send_file` answers, and the app draws it.
 *
 * Every conversation here is read the way a reopened one is: turns in the history store's own
 * dialect, through `readableTurns`, into the app's transcript with the renderer the app registers.
 * The server is faked at the HTTP boundary only, answering an attachment's address as the real one
 * does.
 */

const FILE = "9d2f7a41-3c1b-4e55-a0d8-6b7c8e9f0a12";
const NOTES = "# Offsite notes\n\n- Book the venue\n- Send the agenda\n";

const server = setupServer(
  http.head(
    "*/api/v2/organizations/:organizationId/attachments/:id",
    () => new HttpResponse(null, { status: 200 }),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  server.listen({ onUnhandledRequest: "bypass" });
});
afterEach(() => {
  cleanup();
  server.resetHandlers();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** A conversation in which the person asked for notes and the Bot sent them with `send_file`. */
function storedThread(args: Record<string, unknown>, answer: unknown) {
  return [
    { id: "u1", role: "user", content: "Write up the offsite notes for me" },
    {
      id: "a1",
      role: "assistant",
      content: null,
      toolCalls: [{ id: "call_send", name: SEND_FILE_CONTENTS_TOOL, args }],
    },
    {
      id: "r1",
      role: "tool",
      toolCallId: "call_send",
      content: JSON.stringify(answer),
    },
    { id: "a2", role: "assistant", content: "Here are the notes." },
  ];
}

function draw(stored: unknown[]) {
  const { messages, unreadable } = readableTurns(stored);
  expect(unreadable).toBe(0);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <CopilotKitProvider>
        <SendFileTool />
        <ChatTranscript busy={false} messages={messages} restoring={false} />
      </CopilotKitProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("a file a Bot sent with its contents is a card that downloads the stored file, now and on reload, and never shows the contents", async () => {
  const answer = {
    ok: true,
    file: {
      attachmentId: FILE,
      name: "offsite-notes.md",
      mimeType: "text/markdown",
      sizeBytes: 54,
      url: `/api/attachments/${FILE}`,
    },
  };
  // A reload draws from the stored thread, which is this same list: drawn twice, from scratch.
  for (let pass = 0; pass < 2; pass += 1) {
    const view = draw(
      storedThread({ name: "offsite-notes.md", content: NOTES }, answer),
    );
    const card = within(
      await view.findByRole("figure", {
        name: "File from the Bot: offsite-notes.md",
      }),
    );
    expect(card.getByText("Markdown · 54 bytes")).toBeTruthy();
    const download = card.getByRole("link", {
      name: "Download offsite-notes.md",
    });
    expect(download.getAttribute("href")).toBe(
      attachmentAddress(`/api/attachments/${FILE}`),
    );
    expect(download.getAttribute("download")).toBe("offsite-notes.md");
    // The arguments carried the whole file; none of it is drawn.
    expect(view.container.textContent).not.toContain("Book the venue");
    cleanup();
  }
});

test("a file that was refused is one line with the server's reason, and no card", async () => {
  const reason =
    "setup.exe can't be sent. Bots can send images (PNG, JPEG, GIF, WebP), PDFs, and text, Markdown, CSV, JSON or HTML files.";
  const view = draw(
    storedThread(
      { name: "setup.exe", content: "TVqQAAMAAAAEAAAA", encoding: "base64" },
      { ok: false, refused: true, reason },
    ),
  );
  expect(await view.findByText("Blocked: Send a file")).toBeTruthy();
  // The sentence names the file, so the line does not say the name twice.
  expect(view.getByText(reason)).toBeTruthy();
  expect(view.queryByRole("figure")).toBeNull();
  // A sent file's Download is a link to the file.
  expect(view.queryByRole("link", { name: /Download/ })).toBeNull();
});
