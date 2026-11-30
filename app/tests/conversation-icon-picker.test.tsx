import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { type BotLook, BotLookProvider } from "@/components/agents/bot-look";
import {
  ConversationIconPicker,
  currentIconSaid,
} from "@/components/channels/conversation-icon-picker";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import type { ChannelSummary } from "@/lib/channels/queries";
import { EMOJIBASE_URL } from "@/lib/emoji-data";
import { CONVERSATION_ICON_PALETTES, orbPalette } from "@/lib/orb-palette";
import {
  ConversationIconsShownProvider,
  conversationIconsKey,
} from "@/lib/settings/conversation-icons";
import { CONVERSATIONS_PATH, conversationPage } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * The Icon control in a conversation's panel: a preview of the icon its sidebar row shows, the orb
 * palettes, an emoji picker and Reset. The choice is kept on this device, for the person signed in.
 *
 * The emoji picker is frimousse, drawn for real against emojibase's own files served the way the
 * app serves them. happy-dom lays nothing out, so every element measures 0 high and frimousse would
 * draw no rows; these tests give elements a height while they run, which is all it measures.
 */

const emojibase = dirname(
  createRequire(import.meta.url).resolve("emojibase-data/package.json"),
);
const DATA = readFileSync(join(emojibase, "en/data.json"), "utf8");
const MESSAGES = readFileSync(join(emojibase, "en/messages.json"), "utf8");

let restoreHeights = () => {};
beforeAll(() => {
  GlobalRegistrator.register();
  const height = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientHeight",
  );
  const width = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetWidth",
  );
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get: () => 32,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
    configurable: true,
    get: () => 288,
  });
  restoreHeights = () => {
    if (height)
      Object.defineProperty(HTMLElement.prototype, "clientHeight", height);
    if (width)
      Object.defineProperty(HTMLElement.prototype, "offsetWidth", width);
  };
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterAll(async () => {
  await settleReactWork();
  restoreHeights();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const USER = "user-1";

function summary(id: string): ChannelSummary {
  return {
    id,
    name: "Knowledge",
    agentIds: ["knowledge"],
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: null,
    summary: null,
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-10-01T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
  };
}

/** What the browser asked for, by path. */
const asked: string[] = [];

function serving(listed: string[] = ["c1"]) {
  asked.length = 0;
  global.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input).split("?")[0];
    asked.push(path);
    if (path === CONVERSATIONS_PATH)
      return Response.json(conversationPage(listed.map(summary)));
    if (path === `${EMOJIBASE_URL}/en/data.json`)
      return new Response(DATA, {
        headers: { "content-type": "application/json" },
      });
    if (path === `${EMOJIBASE_URL}/en/messages.json`)
      return new Response(MESSAGES, {
        headers: { "content-type": "application/json" },
      });
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
}

function draw(
  look: BotLook = "orb",
  {
    listed = ["c1"],
    shown = true,
  }: { listed?: string[]; shown?: boolean } = {},
) {
  serving(listed);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(currentUserQueryOptions().queryKey, {
    id: USER,
    name: "Ada",
    email: "ada@example.com",
  } as never);
  client.setQueryData(agentListQueryOptions().queryKey, [
    { id: "knowledge", name: "Knowledge", avatarSeed: "knowledge" },
  ] as never);
  return render(
    <QueryClientProvider client={client}>
      <BotLookProvider value={look}>
        <ConversationIconsShownProvider value={shown}>
          <ConversationIconPicker botIds={["knowledge"]} channelId="c1" />
        </ConversationIconsShownProvider>
      </BotLookProvider>
    </QueryClientProvider>,
  );
}

/** The preview of the conversation's icon, as its sidebar row draws it. */
async function preview(container: HTMLElement) {
  return await waitFor(() => {
    const tile = container.querySelector<HTMLElement>("[data-icon-preview]");
    if (!tile?.firstElementChild) throw new Error("No preview yet.");
    return tile;
  });
}

function previewOrb(tile: HTMLElement) {
  return tile.querySelector<HTMLElement>("[data-variant]");
}

function stored() {
  return window.localStorage.getItem(conversationIconsKey(USER));
}

test("shows the Bot's orb and no Reset by default", async () => {
  const view = draw();
  const tile = await preview(view.container);
  expect(previewOrb(tile)?.style.getPropertyValue("--c1")).toBe(
    orbPalette("knowledge").c1,
  );
  expect(view.queryByRole("button", { name: "Reset icon" })).toBeNull();
  for (const swatch of swatches(view)) {
    expect(swatch.getAttribute("aria-pressed")).toBe("false");
  }
});

/** The color swatches, by the names the colors have. */
function swatches(view: ReturnType<typeof draw>) {
  return CONVERSATION_ICON_PALETTES.map(({ name }) =>
    view.getByRole("button", { name }),
  );
}

test("names each color, and marks the chosen one apart from focus", () => {
  const view = draw();
  expect(
    swatches(view).map((swatch) => swatch.getAttribute("aria-label")),
  ).toEqual([
    "Red",
    "Orange",
    "Amber",
    "Lime",
    "Green",
    "Mint",
    "Teal",
    "Sky",
    "Blue",
    "Violet",
    "Pink",
    "Graphite",
  ]);
  // The ring is for focus: chosen is the neutral border.
  for (const swatch of swatches(view)) {
    expect(swatch.className).toContain("aria-pressed:border-primary");
    expect(swatch.className).not.toMatch(/aria-pressed:ring/);
  }
});

test("picking a color colors the tile and offers Reset", async () => {
  const view = draw();
  fireEvent.click(view.getByRole("button", { name: "Green" }));

  expect(
    view.getByRole("button", { name: "Green" }).getAttribute("aria-pressed"),
  ).toBe("true");
  const tile = await preview(view.container);
  expect(previewOrb(tile)?.style.getPropertyValue("--c1")).toBe(
    CONVERSATION_ICON_PALETTES[4].c1,
  );
  expect(view.getByRole("button", { name: "Reset icon" })).toBeTruthy();
  expect(JSON.parse(stored() ?? "{}")).toEqual({ c1: { palette: 4 } });
});

test("picking an emoji replaces the color", async () => {
  window.localStorage.setItem(
    conversationIconsKey(USER),
    JSON.stringify({ c1: { palette: 1 } }),
  );
  const view = draw();
  fireEvent.click(view.getByRole("button", { name: "Choose emoji" }));

  const picker = await view.findByRole("dialog");
  const fire = await within(picker).findByRole(
    "gridcell",
    { name: "Grinning face" },
    { timeout: 3000 },
  );
  fireEvent.click(fire);

  const tile = await preview(view.container);
  await waitFor(() => expect(tile.textContent).toBe("😀"));
  expect(previewOrb(tile)).toBeNull();
  for (const swatch of swatches(view)) {
    expect(swatch.getAttribute("aria-pressed")).toBe("false");
  }
  expect(JSON.parse(stored() ?? "{}")).toEqual({ c1: { emoji: "😀" } });
  // Picking closes the picker.
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  // The emoji came from this app's own address, never a CDN.
  expect(asked).toContain(`${EMOJIBASE_URL}/en/data.json`);
  expect(asked.filter((path) => path.startsWith("http"))).toEqual([]);
});

test("keeps the emoji you used last, for you", async () => {
  const view = draw();
  fireEvent.click(view.getByRole("button", { name: "Choose emoji" }));
  const picker = await view.findByRole("dialog");
  expect(within(picker).queryByText("Recently used")).toBeNull();
  fireEvent.click(
    await within(picker).findByRole(
      "gridcell",
      { name: "Grinning face" },
      { timeout: 3000 },
    ),
  );
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());

  fireEvent.click(view.getByRole("button", { name: "Orange" }));
  fireEvent.click(view.getByRole("button", { name: "Choose emoji" }));
  const again = await view.findByRole("dialog");
  const recent = within(again).getByRole("group", { name: "Recently used" });
  fireEvent.click(within(recent).getByRole("button", { name: "😀" }));

  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(JSON.parse(stored() ?? "{}")).toEqual({ c1: { emoji: "😀" } });
});

test("Reset brings the orb back", async () => {
  window.localStorage.setItem(
    conversationIconsKey(USER),
    JSON.stringify({ c1: { emoji: "🔥" } }),
  );
  const view = draw();
  const tile = await preview(view.container);
  expect(tile.textContent).toBe("🔥");

  fireEvent.click(view.getByRole("button", { name: "Reset icon" }));

  await waitFor(() =>
    expect(previewOrb(tile)?.style.getPropertyValue("--c1")).toBe(
      orbPalette("knowledge").c1,
    ),
  );
  expect(view.queryByRole("button", { name: "Reset icon" })).toBeNull();
  expect(JSON.parse(stored() ?? "{}")).toEqual({});
});

test("offers no colors where Bots are faces", async () => {
  const view = draw("face");
  await preview(view.container);
  for (const { name } of CONVERSATION_ICON_PALETTES) {
    expect(view.queryByRole("button", { name })).toBeNull();
  }
  expect(view.getByRole("button", { name: "Choose emoji" })).toBeTruthy();
});

test("is not offered where the conversation list draws no icon", () => {
  const view = draw("face", { shown: false });
  expect(view.queryByRole("group", { name: "Icon" })).toBeNull();
  expect(view.queryByRole("button", { name: "Choose emoji" })).toBeNull();
});

test("shows the preview when the conversation isn't in the loaded list", async () => {
  const view = draw("orb", { listed: [] });
  const tile = await preview(view.container);
  expect(previewOrb(tile)?.style.getPropertyValue("--c1")).toBe(
    orbPalette("knowledge").c1,
  );
});

test("says what the icon is now, to a screen reader", async () => {
  const view = draw();
  const group = view.getByRole("group", { name: "Icon" });
  const said = () => {
    const id = group.getAttribute("aria-describedby") ?? "";
    return document.getElementById(id)?.textContent;
  };
  expect(said()).toBe("Showing the Bot's orb.");
  expect(
    view
      .getByRole("button", { name: "Choose emoji" })
      .getAttribute("aria-describedby"),
  ).toBe(group.getAttribute("aria-describedby"));

  fireEvent.click(view.getByRole("button", { name: "Sky" }));
  await waitFor(() => expect(said()).toBe("Showing the Bot's orb in sky."));

  fireEvent.click(view.getByRole("button", { name: "Reset icon" }));
  await waitFor(() => expect(said()).toBe("Showing the Bot's orb."));
});

test("says an emoji, a color and a face", () => {
  expect(currentIconSaid({ emoji: "🔥" }, true, false)).toBe(
    "Showing the 🔥 emoji.",
  );
  expect(currentIconSaid({ palette: 0 }, true, false)).toBe(
    "Showing the Bot's orb in red.",
  );
  // A color shows only on an orb.
  expect(currentIconSaid({ palette: 0 }, false, false)).toBe(
    "Showing the Bot's face.",
  );
  expect(currentIconSaid(null, true, true)).toBe("Showing the Bots' orbs.");
});
