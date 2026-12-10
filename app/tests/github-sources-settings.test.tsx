import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GithubSources } from "@/components/settings/github-sources";
import { desktopConnectionQueryOptions } from "@/lib/desktop/queries";
import {
  installDesktopShell,
  removeDesktopShell,
} from "./desktop-shell.fixture";
import { GITHUB_EVENT_SOURCES_PATH, pathOf } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/** Settings → Connected accounts: the repositories whose events can start a responsibility. */

// Opened at an OpenBot's address in a browser, as a person opens Settings.
beforeAll(() =>
  GlobalRegistrator.register({
    url: "https://openbot.example/settings/connected-accounts",
  }),
);
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const writes: { request: string; body: unknown }[] = [];
function serving(webhookUrl?: string) {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      writes.push({
        request: `${method} ${String(input)}`,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      return Response.json({
        githubEventSource: {
          id: "g2",
          source: "github",
          repository: "acme/web",
          createdAt: "2026-10-09T10:00:00Z",
          webhookPath: "/api/events/github/g2",
        },
      });
    }
    // Anywhere but the API's GitHub event sources, nothing is connected.
    if (pathOf(input) !== GITHUB_EVENT_SOURCES_PATH)
      return Response.json({ error: "not served" }, { status: 404 });
    return Response.json({
      nextCursor: null,
      githubEventSources: [
        {
          id: "g1",
          source: "github",
          repository: "acme/app",
          createdAt: "2026-10-09T10:00:00Z",
          // The server's own address for it, which the screen shows rather than builds from the id.
          webhookPath: "/api/events/github/hook-g1",
          // A server from before `webhookUrl` leaves it out.
          ...(webhookUrl === undefined ? {} : { webhookUrl }),
        },
      ],
    });
  }) as unknown as typeof fetch;
}

function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <GithubSources />
    </QueryClientProvider>,
  );
}

test("a connected repository copies the webhook address the server answers, to paste into GitHub", async () => {
  serving();
  const copied: string[] = [];
  const clipboard = navigator.clipboard;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  });
  try {
    const view = draw();
    expect(await view.findByText("acme/app")).toBeTruthy();
    // The raw address isn't drawn on the row: one press copies it.
    expect(
      view.queryByText(`${window.location.origin}/api/events/github/hook-g1`),
    ).toBeNull();
    fireEvent.click(
      view.getByRole("button", { name: "Copy webhook address for acme/app" }),
    );
    await waitFor(() =>
      expect(copied).toEqual([
        `${window.location.origin}/api/events/github/hook-g1`,
      ]),
    );
    // Said on the button, and to a screen reader: the button's name is its words once copied.
    expect(await view.findByRole("button", { name: "Copied" })).toBeTruthy();
    expect(
      view.container.querySelector("[aria-live=polite]")?.textContent,
    ).toBe("Copied");
    // The row is removed with Remove; Disconnect is the account's.
    expect(view.getByRole("button", { name: "Remove acme/app" })).toBeTruthy();
    expect(view.queryByRole("button", { name: "Disconnect" })).toBeNull();
    // The steps are behind How to set up.
    expect(view.getByRole("button", { name: "How to set up" })).toBeTruthy();
  } finally {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });
  }
});

test("a webhook address that can't be copied is shown, to copy by hand", async () => {
  serving();
  const clipboard = navigator.clipboard;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: undefined,
  });
  try {
    const view = draw();
    await view.findByText("acme/app");
    fireEvent.click(
      view.getByRole("button", { name: "Copy webhook address for acme/app" }),
    );
    // It says the copy failed, and shows the address on a line of its own, to select.
    expect((await view.findByRole("alert")).textContent).toBe(
      "Couldn't copy. Select the address and copy it yourself.",
    );
    const address = view.getByText(
      `${window.location.origin}/api/events/github/hook-g1`,
    );
    expect(address.closest("[data-slot=item-footer]")).toBeTruthy();
    expect(address.className).toContain("select-all");
  } finally {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });
  }
});

test("the webhook address copied is the one the server gives programs, not the app's", async () => {
  // OpenBot Cloud: the app's address checks for bots, so GitHub is given the programs' address.
  serving("https://api.openbot.example.com/api/events/github/hook-g1");
  const copied: string[] = [];
  const clipboard = navigator.clipboard;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  });
  try {
    const view = draw();
    await view.findByText("acme/app");
    fireEvent.click(
      view.getByRole("button", { name: "Copy webhook address for acme/app" }),
    );
    await waitFor(() =>
      expect(copied).toEqual([
        "https://api.openbot.example.com/api/events/github/hook-g1",
      ]),
    );
  } finally {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });
  }
});

/** Moves the page to `url`, as loading it there would. */
function openAt(url: string) {
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL(url);
}

test("in OpenBot Desktop connected to an OpenBot, a server with no programs' address gives GitHub that OpenBot's own, never this computer's", async () => {
  // Desktop serves its window from this computer and relays to the OpenBot it is connected to.
  openAt("http://127.0.0.1:62378/settings/connected-accounts");
  installDesktopShell({
    connection: {
      mode: "connected",
      address: "https://openbot.example",
      organizationId: "org_1",
      moveToCloud: false,
    },
  });
  serving();
  const copied: string[] = [];
  const clipboard = navigator.clipboard;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  });
  try {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    // The app asks Desktop where it is connected as it starts (`holdReadsWhileConnectionLost`).
    await client.prefetchQuery(desktopConnectionQueryOptions());
    const view = render(
      <QueryClientProvider client={client}>
        <GithubSources />
      </QueryClientProvider>,
    );
    await view.findByText("acme/app");
    fireEvent.click(
      view.getByRole("button", { name: "Copy webhook address for acme/app" }),
    );
    await waitFor(() =>
      expect(copied).toEqual([
        "https://openbot.example/api/events/github/hook-g1",
      ]),
    );
  } finally {
    removeDesktopShell();
    openAt("https://openbot.example/settings/connected-accounts");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: clipboard,
    });
  }
});

test("connecting a repository sends it with its secret", async () => {
  serving();
  const view = draw();
  const user = userEvent.setup({ document });
  await view.findByText("acme/app");
  await user.click(view.getByRole("button", { name: "Add a repository" }));
  await user.type(
    await view.findByRole("textbox", { name: "Repository" }),
    "acme/web",
  );
  await user.type(view.getByLabelText("Webhook secret"), "s3cret");
  fireEvent.click(view.getByRole("button", { name: "Connect events" }));
  await waitFor(() =>
    expect(writes).toContainEqual({
      request: `POST ${GITHUB_EVENT_SOURCES_PATH}`,
      body: { repository: "acme/web", secret: "s3cret" },
    }),
  );
});
