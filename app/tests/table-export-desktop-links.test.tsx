import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { deploymentKeys } from "@/lib/deployment/queries";
import { desktopConnectionQueryOptions } from "@/lib/desktop/queries";
import { addressForOutside, appPathOf } from "@/lib/public-address";
import {
  type DesktopShellOptions,
  installDesktopShell,
  removeDesktopShell,
} from "./desktop-shell.fixture";
import { settleReactWork } from "./settle-react-work";

/**
 * A table downloaded or copied in OpenBot Desktop writes a link to a page of the app on the OpenBot's
 * own web address, never on the window's address on this computer.
 *
 * Seen on 2026-12-09 (OpenBot Desktop 1.2.14 on a Mac, connected to OpenBot Cloud): a table held
 * `/routines` and `https://my.open.bot/routines`. Download as CSV and as Markdown wrote the first as
 * `http://127.0.0.1:62378/routines`, the address Desktop serves its window from, and a colleague who
 * opened it landed on their own computer. Copy wrote the same.
 *
 * The window is served from `http://127.0.0.1:62378`, as Desktop's relay serves it; the reply is drawn
 * by the real transcript, and the file is what the table's own Download writes.
 */

const LOCAL = "http://127.0.0.1:62378";
const CLOUD = "https://my.open.bot";
const ON_THE_WEB = `${CLOUD}/routines`;
const ELSEWHERE = "https://github.com/CopilotKit/OpenBot/releases";

const REPLY = [
  "Here are your routines.",
  "",
  "| Where | Link |",
  "|---|---|",
  "| In the app | [Routines](/routines) |",
  `| On the web | [Routines on the web](${ON_THE_WEB}) |`,
  `| Elsewhere | [Releases](${ELSEWHERE}) |`,
].join("\n");

beforeAll(() => {
  GlobalRegistrator.register({ url: `${LOCAL}/channel/abc` });
});

let saved: Blob[] = [];
let copied: Record<string, Blob>[] = [];
const createObjectURL = URL.createObjectURL;
const revokeObjectURL = URL.revokeObjectURL;

/**
 * A browser saves a link with `download` and stays on the page; happy-dom follows it instead, and
 * the window would leave the app's address after the first file.
 */
function staysOnThePage(event: Event) {
  if ((event.target as Element | null)?.closest?.("a[download]"))
    event.preventDefault();
}

beforeAll(() => {
  document.addEventListener("click", staysOnThePage, true);
});

beforeEach(() => {
  saved = [];
  copied = [];
  URL.createObjectURL = (blob: Blob) => {
    saved.push(blob);
    return "blob:saved";
  };
  URL.revokeObjectURL = () => {};
  class ClipboardItemStub {
    constructor(readonly items: Record<string, Blob>) {}
  }
  Object.assign(globalThis, { ClipboardItem: ClipboardItemStub });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      write: async (items: ClipboardItemStub[]) => {
        for (const item of items) copied.push(item.items);
      },
      writeText: async () => {},
    },
  });
});

afterEach(() => {
  cleanup();
  removeDesktopShell();
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** The reply, in the Desktop window, connected as `connection` says. */
async function drawnInDesktop(
  connection: DesktopShellOptions["connection"],
): Promise<void> {
  installDesktopShell({ connection });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // The app asks Desktop where it is connected as it starts (`holdReadsWhileConnectionLost`).
  await client.prefetchQuery(desktopConnectionQueryOptions());
  // What the server says of itself, already read: one older than `appUrl`, so the address comes
  // from where Desktop is connected.
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: false,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team" as const,
  });
  const messages: Message[] = [
    { id: "u1", role: "user", content: "Where are my routines?" },
    { id: "a1", role: "assistant", content: REPLY },
  ];
  const view = render(
    <QueryClientProvider client={client}>
      <ChatTranscript messages={messages} restoring={false} />
    </QueryClientProvider>,
  );
  await waitFor(() => {
    expect(view.container.querySelectorAll("tbody tr")).toHaveLength(3);
  });
  // On screen the app's own link stays a path of the app, opened in the window.
  const link = await within(document.body).findByRole("link", {
    name: "Routines",
  });
  expect(link.getAttribute("href")).toBe("/routines");
}

async function download(format: "Markdown" | "CSV") {
  fireEvent.click(within(document.body).getByTitle("Download table"));
  fireEvent.click(
    await within(document.body).findByRole("button", { name: format }),
  );
  await waitFor(() => expect(saved).toHaveLength(1));
  const text = await (saved[0] as Blob).text();
  saved = [];
  return text;
}

async function copy(format: "Markdown" | "CSV") {
  fireEvent.click(within(document.body).getByTitle("Copy table"));
  fireEvent.click(
    await within(document.body).findByRole("button", { name: format }),
  );
  await waitFor(() => expect(copied).toHaveLength(1));
  const item = copied[0] as Record<string, Blob>;
  copied = [];
  return {
    text: await (item["text/plain"] as Blob).text(),
    html: await (item["text/html"] as Blob).text(),
  };
}

describe("OpenBot Desktop connected to OpenBot Cloud", () => {
  const cloud = {
    mode: "connected" as const,
    address: CLOUD,
    organizationId: "org_1",
    moveToCloud: false,
  };

  test("Download as Markdown and CSV write the app's link on my.open.bot", async () => {
    await drawnInDesktop(cloud);
    const markdown = await download("Markdown");
    expect(markdown).toBe(
      [
        "| Where | Link |",
        "| --- | --- |",
        `| In the app | [Routines](${CLOUD}/routines) |`,
        `| On the web | [Routines on the web](${ON_THE_WEB}) |`,
        `| Elsewhere | [Releases](${ELSEWHERE}) |`,
      ].join("\n"),
    );
    const csv = await download("CSV");
    expect(csv).toContain(`In the app,Routines (${CLOUD}/routines)`);
    expect(csv).toContain(`On the web,Routines on the web (${ON_THE_WEB})`);
    expect(csv).toContain(`Elsewhere,Releases (${ELSEWHERE})`);
    expect(markdown + csv).not.toContain("127.0.0.1");
  });

  test("Copy writes it there too, in the text and in the rich copy", async () => {
    await drawnInDesktop(cloud);
    const { text, html } = await copy("Markdown");
    expect(text).toContain(`| In the app | [Routines](${CLOUD}/routines) |`);
    expect(html).toContain(`href="${CLOUD}/routines"`);
    expect(html).toContain(`href="${ON_THE_WEB}"`);
    expect(text + html).not.toContain("127.0.0.1");
    // The table on screen keeps its path: only what leaves the app changes.
    expect(
      within(document.body)
        .getByRole("link", { name: "Routines" })
        .getAttribute("href"),
    ).toBe("/routines");
  });
});

describe("OpenBot Desktop running OpenBot on this computer", () => {
  test("a link to the app stays a path: nobody else can open this computer's address", async () => {
    await drawnInDesktop({
      mode: "local",
      address: null,
      organizationId: null,
      moveToCloud: false,
    });
    const markdown = await download("Markdown");
    expect(markdown).toContain("| In the app | [Routines](/routines) |");
    expect(markdown).toContain(`[Routines on the web](${ON_THE_WEB})`);
    expect(markdown).not.toContain("127.0.0.1");
    const { html } = await copy("CSV");
    expect(html).toContain('href="/routines"');
    expect(html).not.toContain("127.0.0.1");
  });
});

describe("the rule, on the addresses people paste", () => {
  const page = `${LOCAL}/channel/abc`;
  test("a page of the app goes on the public address, query and fragment kept", () => {
    expect(addressForOutside("/routines", CLOUD, page)).toBe(
      `${CLOUD}/routines`,
    );
    expect(addressForOutside("/channel/new?agent=bot_1#top", CLOUD, page)).toBe(
      `${CLOUD}/channel/new?agent=bot_1#top`,
    );
    expect(addressForOutside(`${LOCAL}/settings`, CLOUD, page)).toBe(
      `${CLOUD}/settings`,
    );
    expect(addressForOutside("/api/github/webhook/x", CLOUD, page)).toBe(
      `${CLOUD}/api/github/webhook/x`,
    );
  });
  test("a link already elsewhere is left as it is", () => {
    for (const href of [
      ON_THE_WEB,
      ELSEWHERE,
      "mailto:someone@example.com",
      "https://docs.example.com/guide_(beta)",
    ])
      expect(addressForOutside(href, CLOUD, page)).toBe(href);
  });
  test("with no public address, a page of the app stays a path", () => {
    expect(addressForOutside(`${LOCAL}/routines?x=1`, null, page)).toBe(
      "/routines?x=1",
    );
  });
  test("in a browser the public address is the page's own", () => {
    expect(addressForOutside("/routines", CLOUD, `${CLOUD}/channel/abc`)).toBe(
      `${CLOUD}/routines`,
    );
  });
});

describe("a link the server sends opens in the app when it is a page of the app", () => {
  // OpenBot Desktop's window is on this computer; the server writes its links on my.open.bot.
  const page = `${LOCAL}/inbox`;
  test("a path, the window's own address, and the public address all open in place", () => {
    expect(appPathOf("/inbox?entry=e_1", CLOUD, page)).toBe("/inbox?entry=e_1");
    expect(appPathOf(`${LOCAL}/routines#top`, CLOUD, page)).toBe(
      "/routines#top",
    );
    expect(appPathOf(`${CLOUD}/inbox/findings/f_1`, CLOUD, page)).toBe(
      "/inbox/findings/f_1",
    );
  });
  test("another site's link, or a mail link, is not a page of the app", () => {
    for (const href of [
      ELSEWHERE,
      "mailto:someone@example.com",
      "https://docs.example.com/guide_(beta)",
    ])
      expect({ href, path: appPathOf(href, CLOUD, page) }).toEqual({
        href,
        path: null,
      });
  });
  test("with no public address, only the window's own address is the app", () => {
    expect(appPathOf(`${CLOUD}/inbox`, null, page)).toBeNull();
    expect(appPathOf(`${LOCAL}/inbox`, null, page)).toBe("/inbox");
  });
});
