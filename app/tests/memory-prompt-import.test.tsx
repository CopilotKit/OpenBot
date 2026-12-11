import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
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
import userEvent from "@testing-library/user-event";
import {
  MEMORY_PROMPT,
  MemoryPromptSourceSteps,
} from "@/components/imports/sources/memory-prompt";
import { deploymentKeys } from "@/lib/deployment/queries";
import { memoryKeys } from "@/lib/memory";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import {
  type ApiRequest,
  MEMORY,
  memoryBody,
  memoryContract,
  noContent,
  ORGANIZATION,
  page,
  requestOf,
  served,
} from "./learning-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Bringing memory over from another assistant (`MemoryPromptSourceSteps`): the prompt to copy, the
 * pasted answer sent whole with the assistant it came from, and what was added listed straight after
 * with Forget on each, as Claude's and Gemini's imports do. Where OpenBot keeps no memory (OpenBot
 * Desktop), the button and the result say the answer went into standing instructions.
 */

beforeAll(() =>
  GlobalRegistrator.register({ url: "http://openbot.invalid/memory/import" }),
);
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const IMPORTS = `${ORGANIZATION}/people/me/memory-imports`;
const ANSWER =
  "```\n## Instructions\n- Always answer in British English.\n\n## Memories\n- I have a dog called Biscuit.\n- I'm learning Portuguese.\n```";

const biscuit = memoryBody({
  id: "m1",
  content: "I have a dog called Biscuit.",
  provenance: "Imported from ChatGPT",
  formedBy: "import",
  sourceApp: "ChatGPT",
});
const portuguese = memoryBody({
  id: "m2",
  content: "I'm learning Portuguese.",
  provenance: "Imported from ChatGPT",
  formedBy: "import",
  sourceApp: "ChatGPT",
});

/** The server: what the import answers, the memory list after it, and a forget. */
function serving(keptIn: "memory" | "instructions") {
  const sent: ApiRequest[] = [];
  let live = [biscuit, portuguese];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = requestOf(input, init);
    sent.push(request);
    if (request.path === IMPORTS && request.method === "POST")
      return served(memoryContract.ImportMemoriesResponse, {
        keptIn,
        memories: keptIn === "memory" ? live : [],
        added: 2,
        unchanged: 0,
        skipped: 0,
        instructions: "added",
        notes: [],
      });
    if (request.path === MEMORY.memories)
      return page(memoryContract.ListMemoriesResponse, "memories", live);
    if (request.path === MEMORY.memory("m1") && request.method === "DELETE") {
      live = live.filter((memory) => memory !== biscuit);
      return noContent();
    }
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
  return sent;
}

function draw(edition: "team" | "personal") {
  setCurrentOrganization("default");
  queryClient.setDefaultOptions({ queries: { retry: false } });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: edition === "personal",
    edition,
  });
  const root = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/memory/import"] }),
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/memory/import",
        component: MemoryPromptSourceSteps,
      }),
      createRoute({
        getParentRoute: () => root,
        path: "/settings",
        component: () => <p>Settings</p>,
      }),
    ]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the pasted answer is sent whole, and what was added is listed with Forget", async () => {
  const sent = serving("memory");
  const screen = draw("team");
  const prompt = await screen.findByLabelText("The memory prompt");
  expect(prompt.textContent).toBe(MEMORY_PROMPT);
  screen.getByRole("button", { name: "Copy the prompt" });

  const add = screen.getByRole("button", { name: "Add to memory" });
  // Nothing pasted, nothing to add.
  expect(add.hasAttribute("disabled")).toBe(true);
  // Typed, not set: React here reads keystrokes, and a dispatched change leaves its state as it was.
  await userEvent.type(screen.getByLabelText("Answer"), ANSWER);
  fireEvent.submit(add.closest("form") as HTMLFormElement);

  const added = await screen.findByText("Added to memory");
  const imported = sent.filter((request) => request.path === IMPORTS);
  expect(imported).toHaveLength(1);
  expect(imported[0]?.body).toEqual({ answer: ANSWER });
  expect(imported[0]?.idempotencyKey).toBeTruthy();
  const section = added.closest("section") as HTMLElement;
  within(section).getByText(
    "2 memories: 2 new. Its instructions are in your standing instructions now.",
  );
  within(section).getByText("I have a dog called Biscuit.");
  within(section).getByText("I'm learning Portuguese.");
  // The box is clear for the next answer.
  expect((screen.getByLabelText("Answer") as HTMLTextAreaElement).value).toBe(
    "",
  );

  /*
   * The live list has answered: the rows are drawn from the import's own answer until it does, and a
   * forget pressed while it is still on its way is answered by the read that left before it.
   */
  await waitFor(() =>
    expect(
      queryClient.getQueryState(memoryKeys.all)?.dataUpdatedAt,
    ).toBeGreaterThan(0),
  );

  // Forgetting one here takes it out of the list.
  const row = within(section)
    .getByText("I have a dog called Biscuit.")
    .closest("[data-slot=item]") as HTMLElement;
  fireEvent.click(within(row).getByRole("button", { name: "Forget" }));
  await waitFor(() =>
    expect(within(section).queryByText("I have a dog called Biscuit.")).toBe(
      null,
    ),
  );
  within(section).getByText("I'm learning Portuguese.");
});

test("where OpenBot keeps no memory, it says the answer went into standing instructions", async () => {
  serving("instructions");
  const screen = draw("personal");
  const add = await screen.findByRole("button", {
    name: "Add to standing instructions",
  });
  // Typed, not set: React here reads keystrokes, and a dispatched change leaves its state as it was.
  await userEvent.type(screen.getByLabelText("Answer"), ANSWER);
  fireEvent.submit(add.closest("form") as HTMLFormElement);
  await screen.findByText("Added to standing instructions");
  screen.getByText(
    "2 facts about you: 2 new. Its instructions are in your standing instructions now.",
  );
  // And leads to them, on Settings.
  expect(
    screen
      .getByText("See standing instructions")
      .closest("a")
      ?.getAttribute("href"),
  ).toBe("/settings");
  // No memory list is read where there is none.
  expect(screen.queryByText("I have a dog called Biscuit.")).toBe(null);
});
