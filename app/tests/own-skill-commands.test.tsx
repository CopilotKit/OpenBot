import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { authKeys } from "@/lib/auth/queries";
import {
  useAnyBotSkillCommands,
  useSkillCommands,
} from "@/lib/plugins/skill-commands";
import { SKILLS_PATH, skillsResponse } from "./skills-api";

/**
 * The `/` menu offers a person's own skills (written, uploaded or imported) with whichever Bot they
 * talk to, as the Skills page says ("Type / and a skill's name"), not only the skills the Bot was
 * given. Somebody else's skill and the organization's ungranted ones are not theirs to pick.
 *
 * Through the generated client, with `fetch` answering as the API does.
 */

const NativeResponse = globalThis.Response;

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

/** The Bot was given one skill; the person owns one they uploaded and gave to no Bot. */
function serve() {
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://openbot.test");
    if (/\/bots\/[^/]+\/grants$/.test(url.pathname))
      return NativeResponse.json({
        grants: url.pathname.includes("/bots/general/")
          ? [
              {
                kind: "skill",
                ref: "standup",
                skill: {
                  slug: "standup",
                  title: "Standup notes",
                  summary: "Turns yesterday's work into an update.",
                },
              },
            ]
          : [],
        nextCursor: null,
      });
    if (url.pathname === SKILLS_PATH)
      return skillsResponse([
        {
          slug: "receipt-totaler",
          title: "Receipt totaler",
          summary: "Totals a receipt's lines.",
          ownerUserId: "me",
          importedFrom: "skill-upload",
        },
        {
          slug: "standup",
          title: "Standup notes",
          summary: "Turns yesterday's work into an update.",
          ownerUserId: "me",
          grantedTo: ["general"],
        },
        { slug: "onboarding", title: "Onboarding", ownerUserId: null },
        { slug: "their-report", title: "Their report", ownerUserId: "oz" },
      ]);
    return NativeResponse.json({}, { status: 404 });
  }) as unknown as typeof fetch;
}

function wrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "me",
    name: "Maya",
    email: "maya@example.test",
    role: "user",
  });
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
}

test("a Bot's / menu offers its skills and the person's own, each once, and nobody else's", async () => {
  serve();
  const { result } = renderHook(() => useSkillCommands("general"), {
    wrapper: wrapper(),
  });
  await waitFor(() => expect(result.current).toHaveLength(2));
  expect(result.current.map((command) => command.id)).toEqual([
    "standup",
    "receipt-totaler",
  ]);
  expect(result.current[1]).toEqual({
    id: "receipt-totaler",
    name: "Receipt totaler",
    description: "Totals a receipt's lines.",
    kind: "chip",
  });
});

test("a Bot given no skills still offers the person's own", async () => {
  serve();
  const { result } = renderHook(() => useSkillCommands("analyst"), {
    wrapper: wrapper(),
  });
  await waitFor(() =>
    expect(result.current.map((command) => command.id)).toEqual([
      "receipt-totaler",
      "standup",
    ]),
  );
});

test("the home page's / menu offers the person's own with every Bot", async () => {
  serve();
  const { result } = renderHook(
    () => useAnyBotSkillCommands(["general", "analyst"]),
    { wrapper: wrapper() },
  );
  await waitFor(() =>
    expect(result.current.commands.map((command) => command.id).sort()).toEqual(
      ["receipt-totaler", "standup"],
    ),
  );
  expect(result.current.botsFor("receipt-totaler")).toEqual([
    "general",
    "analyst",
  ]);
  expect(result.current.botsFor("their-report")).toEqual([]);
});
