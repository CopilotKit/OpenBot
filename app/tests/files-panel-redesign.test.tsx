import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { Composer } from "@/components/channels/composer/composer";
import { openFilesPanel } from "@/components/channels/files-side-panel";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { ConversationFileItem } from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * A CONVERSATION'S FILES AND LINKS IN THE NEW DESIGN'S SIDE PANEL (prototype `filesPanel`,
 * `filePanel`), through the real panel, the real message box and the conversation's files as the
 * API lists them:
 * - the list, in the design's words, with the rows after it: Attach a file (which opens the box's
 *   own file picker), All artifacts;
 * - a file opens as a page of the panel: its kind and size, a table capped at 500 rows and 50
 *   columns with the design's note, Download, Show in conversation, and Back to the list;
 * - a file that can no longer be read offers Attach again in Download's place;
 * - an empty conversation says so in the design's words, with the rows after it.
 */

const CHAT = "chat-files";
const FILES = `/api/v2/organizations/default/conversations/${CHAT}/files`;
const WIDE = "wide-table";
const GONE = "gone-notes";

/** A CSV with 60 columns and 510 rows under its heading row: past both of the preview's caps. */
const WIDE_CSV = Array.from({ length: 511 }, (_, row) =>
  Array.from({ length: 60 }, (_, column) =>
    row === 0 ? `c${column}` : `${row}-${column}`,
  ).join(","),
).join("\n");

function file(
  id: string,
  name: string,
  mimeType: string,
  producer: string,
): ConversationFileItem {
  return {
    id,
    kind: "file",
    title: name,
    createdAt: "2026-12-30T10:00:00.000Z",
    messageId: `message-${id}`,
    botId: null,
    file: {
      attachmentId: id,
      name,
      mimeType,
      sizeBytes: 2048,
      producer,
      url: `/api/attachments/${id}`,
    },
  };
}

const LINK: ConversationFileItem = {
  id: "link-1",
  kind: "link",
  title: "Close calendar",
  createdAt: "2026-12-30T09:00:00.000Z",
  messageId: "message-link",
  botId: null,
  link: {
    url: "https://example.com/close",
    host: "example.com",
    count: 1,
    lastSeenAt: "2026-12-30T09:00:00.000Z",
  },
};

let items: ConversationFileItem[] = [];
const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
  document.documentElement.setAttribute("data-redesign", "");
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function serve() {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    ).pathname;
    if (path === FILES) return Response.json({ items, nextCursor: null });
    if (path === `/api/v2/organizations/default/attachments/${WIDE}`)
      return new Response(WIDE_CSV, {
        headers: { "content-type": "text/csv" },
      });
    // A file no longer kept: the server no longer has it.
    if (path === `/api/v2/organizations/default/attachments/${GONE}`)
      return Response.json(
        { status: 404, title: "Not Found", detail: "That file is gone." },
        { status: 404 },
      );
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
}

function Opener() {
  const panel = useSidePanel();
  return (
    <button onClick={() => openFilesPanel(panel, { chat: CHAT })} type="button">
      Open files
    </button>
  );
}

function draw() {
  queryClient.setQueryData(deploymentKeys.redesign("default"), true);
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <TooltipProvider>
            <Opener />
            {/* The conversation's own box, which takes files. */}
            <Composer
              channelId={CHAT}
              onSubmit={async () => {}}
              takesPageTyping
            />
            <SidePanelHost />
          </TooltipProvider>
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

async function openList(view: ReturnType<typeof render>) {
  fireEvent.click(await view.findByRole("button", { name: "Open files" }));
  return view.findByRole("complementary", { name: "Files and links" });
}

test("the list is in the design's words, Attach a file opens the box's own picker, and links copy", async () => {
  items = [
    file(WIDE, "ledger.csv", "text/csv", "bot"),
    file(GONE, "notes.txt", "text/plain", "person"),
    LINK,
  ];
  serve();
  const view = draw();
  const list = await openList(view);

  await within(list).findByRole("heading", {
    name: /Made in this conversation/,
  });
  within(list).getByRole("button", { name: "Show ledger.csv in conversation" });
  within(list).getByRole("button", { name: "Copy link to Close calendar" });
  within(list).getByRole("link", { name: "All artifacts" });

  // Attach a file opens the message box's own file picker.
  const input = document.querySelector<HTMLInputElement>("input[type=file]");
  expect(input).not.toBeNull();
  let picked = 0;
  input?.addEventListener("click", () => {
    picked += 1;
  });
  fireEvent.click(within(list).getByRole("button", { name: "Attach a file" }));
  expect(picked).toBe(1);
});

test("a file opens as a page of the panel: kind and size, a capped table, Download, Show in conversation, and Back", async () => {
  items = [file(WIDE, "ledger.csv", "text/csv", "bot")];
  serve();
  const view = draw();
  const list = await openList(view);

  fireEvent.click(
    await within(list).findByRole("button", { name: /^ledger\.csv/ }),
  );
  const page = await view.findByRole("complementary", { name: "ledger.csv" });
  const table = await within(page).findByRole("table", { name: "ledger.csv" });
  // 50 columns of 60, 500 rows of 510, and the design's note that says so.
  expect(table.querySelectorAll("thead th").length).toBe(50);
  expect(table.querySelectorAll("tbody tr").length).toBe(500);
  expect(page.querySelector("[data-slot=table-cut]")).not.toBeNull();
  expect(page.querySelector("[data-slot=file-meta]")?.textContent).toContain(
    "2 KB",
  );
  within(page).getByRole("link", { name: "Download ledger.csv" });
  within(page).getByRole("button", { name: "Show in conversation" });

  fireEvent.click(within(page).getByRole("button", { name: "Back" }));
  await view.findByRole("complementary", { name: "Files and links" });
});

test("a file that can no longer be read offers Attach again in Download's place", async () => {
  items = [file(GONE, "notes.txt", "text/plain", "person")];
  serve();
  const view = draw();
  const list = await openList(view);

  fireEvent.click(
    await within(list).findByRole("button", { name: /^notes\.txt/ }),
  );
  const page = await view.findByRole("complementary", { name: "notes.txt" });
  await within(page).findByRole("button", { name: "Attach again" });
  expect(within(page).queryByRole("link", { name: /Download/ })).toBeNull();
});

test("an empty conversation says so in the design's words, with the rows after it", async () => {
  items = [];
  serve();
  const view = draw();
  const list = await openList(view);

  await waitFor(() =>
    expect(list.querySelector("[data-slot=files-empty]")).not.toBeNull(),
  );
  within(list).getByRole("button", { name: "Attach a file" });
  within(list).getByRole("link", { name: "All artifacts" });
});
