import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { type BotLook, BotLookProvider } from "@/components/agents/bot-look";
import { ChannelAvatar } from "@/components/channels/avatar";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { CONVERSATION_ICON_PALETTES, orbPalette } from "@/lib/orb-palette";
import { settleReactWork } from "./settle-react-work";

/*
 * A conversation's own icon, as its row in the sidebar draws it: the Bot's orb, the orb in a color
 * the person picked, or an emoji in place of the orb.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function renderAs(look: BotLook, avatar: ReactNode) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(agentListQueryOptions().queryKey, [
    { id: "knowledge", name: "Knowledge", avatarSeed: "knowledge" },
    { id: "risk-analyst", name: "Risk Analyst", avatarSeed: "risk-analyst" },
  ] as never);
  return render(
    <QueryClientProvider client={queryClient}>
      <BotLookProvider value={look}>{avatar}</BotLookProvider>
    </QueryClientProvider>,
  );
}

function orbs(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>("[data-variant]")];
}

test("draws the Bot's orb by default", () => {
  const view = renderAs(
    "orb",
    <ChannelAvatar participantIds={["knowledge"]} />,
  );
  const [orb, ...rest] = orbs(view.container);
  expect(rest).toHaveLength(0);
  expect(orb.dataset.variant).toBe("static");
  expect(orb.style.getPropertyValue("--c1")).toBe(orbPalette("knowledge").c1);
});

test("draws the orb in the chosen color, from the icon colors", () => {
  const view = renderAs(
    "orb",
    <ChannelAvatar icon={{ palette: 11 }} participantIds={["knowledge"]} />,
  );
  const [orb, ...rest] = orbs(view.container);
  expect(rest).toHaveLength(0);
  expect(orb.style.getPropertyValue("--c1")).toBe(
    CONVERSATION_ICON_PALETTES[11].c1,
  );
});

test("draws an emoji in place of the orb", () => {
  const view = renderAs(
    "orb",
    <ChannelAvatar icon={{ emoji: "🔥" }} participantIds={["knowledge"]} />,
  );
  expect(view.container.textContent).toBe("🔥");
  expect(orbs(view.container)).toHaveLength(0);
});

test("an icon replaces a group's orbs", () => {
  const group = ["knowledge", "risk-analyst"];
  const emoji = renderAs(
    "orb",
    <ChannelAvatar icon={{ emoji: "🔥" }} participantIds={group} />,
  );
  expect(emoji.container.textContent).toBe("🔥");
  expect(orbs(emoji.container)).toHaveLength(0);
  cleanup();

  const palette = renderAs(
    "orb",
    <ChannelAvatar icon={{ palette: 1 }} participantIds={group} />,
  );
  const drawn = orbs(palette.container);
  expect(drawn).toHaveLength(1);
  expect(drawn[0].style.getPropertyValue("--c1")).toBe(
    CONVERSATION_ICON_PALETTES[1].c1,
  );
});

test("a color is ignored where Bots are faces", () => {
  const palette = renderAs(
    "face",
    <ChannelAvatar icon={{ palette: 1 }} participantIds={["knowledge"]} />,
  );
  expect(orbs(palette.container)).toHaveLength(0);
  expect(palette.container.querySelector("svg")).not.toBeNull();
  cleanup();

  const emoji = renderAs(
    "face",
    <ChannelAvatar icon={{ emoji: "🔥" }} participantIds={["knowledge"]} />,
  );
  expect(emoji.container.textContent).toBe("🔥");
  // No face behind it: the only drawing is the emoji's own.
  expect(emoji.container.querySelector("svg:not([data-emoji])")).toBeNull();
});

/*
 * The emoji's middle is the square's middle at every size, by construction: the browser's line
 * box no longer places it, so neither the app font's metrics nor rounding move it up or down.
 * Measured in the workbench, it is within half a pixel of the middle of a 20px and a 32px square.
 */
test.each([20, 32])("centers the emoji in a %ipx square", (size) => {
  const view = renderAs(
    "orb",
    <ChannelAvatar
      icon={{ emoji: "🔥" }}
      participantIds={["knowledge"]}
      size={size}
    />,
  );
  const svg = view.container.querySelector<SVGElement>("svg[data-emoji]");
  expect(svg?.getAttribute("width")).toBe(String(size));
  expect(svg?.getAttribute("height")).toBe(String(size));
  expect(svg?.getAttribute("viewBox")).toBe("0 0 100 100");
  // Sized by the avatar, not by a row's icon size.
  expect(svg?.getAttribute("class")).toContain("size-full");
  const text = svg?.querySelector("text");
  expect(text?.getAttribute("x")).toBe("50");
  expect(text?.getAttribute("y")).toBe("50");
  expect(text?.getAttribute("text-anchor")).toBe("middle");
  expect(text?.getAttribute("dominant-baseline")).toBe("central");
  expect(text?.textContent).toBe("🔥");
});

test("keeps the working badge", () => {
  const view = renderAs(
    "orb",
    <ChannelAvatar
      icon={{ emoji: "🔥" }}
      participantIds={["knowledge"]}
      typing
    />,
  );
  expect(view.getByText("Working…")).toBeTruthy();
  expect(view.container.textContent).toContain("🔥");
});
