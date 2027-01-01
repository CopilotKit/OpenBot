import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { type BotLook, BotLookProvider } from "@/components/agents/bot-look";
import { ChannelAvatar } from "@/components/channels/avatar";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { SKINS } from "@/skins/registry";
import { settleReactWork } from "./settle-react-work";

/*
 * Bots appear as their orb where the active skin asks for it (`botLook: "orb"`). OpenBot's own look
 * does; a skin that has not opted in keeps the faces it was designed with.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function renderAs(look: BotLook, avatar: ReactNode) {
  const queryClient = new QueryClient();
  // The Bots the conversations show, and a duplicated Bot: a new id, the source's seed.
  queryClient.setQueryData(agentListQueryOptions().queryKey, [
    { id: "knowledge", avatarSeed: "knowledge" },
    { id: "risk-analyst", avatarSeed: "risk-analyst" },
    { id: "knowledge-copy", avatarSeed: "knowledge" },
  ] as never);
  return render(
    <QueryClientProvider client={queryClient}>
      <BotLookProvider value={look}>{avatar}</BotLookProvider>
    </QueryClientProvider>,
  );
}

const avatars = {
  "a Bot's avatar": () => (
    <AbstractAvatar finish={null} name="Knowledge" seed="knowledge" size={32} />
  ),
  "a conversation's avatar": () => (
    <ChannelAvatar participantIds={["knowledge"]} size={32} />
  ),
  "a group conversation's avatar": () => (
    <ChannelAvatar participantIds={["knowledge", "risk-analyst"]} size={32} />
  ),
};

describe.each(Object.entries(avatars))("%s", (_, Avatar) => {
  // Both are drawn in SVG; the orb is the one in a Bot's palette.
  test("is an orb where Bots are orbs", () => {
    const view = renderAs("orb", <Avatar />);
    expect(
      view.container.querySelector(".bot-orb[data-palette]"),
    ).not.toBeNull();
  });

  test("is a face where they are not", () => {
    const view = renderAs("face", <Avatar />);
    expect(view.container.querySelector("svg")).not.toBeNull();
    expect(view.container.querySelector(".bot-orb")).toBeNull();
  });
});

test("OpenBot's own look opts in to orbs and the skins do not", () => {
  expect(SKINS.openbot.botLook).toBe("orb");
  for (const id of ["openduet", "opendots", "openfuse"] as const) {
    expect(SKINS[id].botLook ?? "face").toBe("face");
  }
});

test("a group shows two orbs", () => {
  const view = renderAs(
    "orb",
    <ChannelAvatar
      participantIds={["knowledge", "risk-analyst", "release-notes"]}
      size={32}
    />,
  );
  expect(view.container.querySelectorAll(".bot-orb")).toHaveLength(2);
});

test("a conversation's orb is drawn from the Bot's seed, as its own avatar is", () => {
  const color = (view: ReturnType<typeof render>) =>
    view.container.querySelector<HTMLElement>(".bot-orb")?.dataset.palette;
  const own = color(
    renderAs(
      "orb",
      <AbstractAvatar finish={null} name="Copy" seed="knowledge" size={32} />,
    ),
  );
  cleanup();
  const inSidebar = color(
    renderAs(
      "orb",
      <ChannelAvatar participantIds={["knowledge-copy"]} size={32} />,
    ),
  );
  expect(own).toBeTruthy();
  expect(inSidebar).toBe(own);
});

/*
 * Found in review: a Bot whose record isn't held (not loaded yet, or not the person's to see) was drawn
 * from its id, a colour it doesn't have, which then changed once its record arrived.
 */
test("a Bot no list knows is the neutral orb, or a plain disc for a face, never a colour from its id", () => {
  const orb = renderAs(
    "orb",
    <ChannelAvatar participantIds={["stranger"]} size={32} />,
  );
  expect(
    orb.container.querySelector<HTMLElement>(".bot-orb")?.dataset.palette,
  ).toBe("none");
  cleanup();
  const face = renderAs(
    "face",
    <ChannelAvatar participantIds={["stranger"]} size={32} />,
  );
  expect(face.container.querySelector("svg")).toBeNull();
});

test("a busy conversation keeps its working badge as an orb", () => {
  const view = renderAs(
    "orb",
    <ChannelAvatar participantIds={["knowledge"]} size={32} typing />,
  );
  expect(view.getByText("Working…")).toBeTruthy();
});
