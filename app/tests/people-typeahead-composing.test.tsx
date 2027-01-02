import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PeopleTypeahead } from "@/components/teams/people-typeahead";
import type { OrganizationMember } from "@/lib/api/generated/model";
import { ListOrganizationMembersResponse } from "@/lib/api/generated/organizations/organizations.zod";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { organizationMember } from "./organizations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * The keys an input method uses to build a character do not drive the box that picks a person.
 *
 * Japanese, Chinese and Korean are typed through an input method, and Enter confirms the character
 * being built while the arrows move through its candidates. Those presses still arrive as keydowns:
 * Chromium marks them `isComposing`, and WebKit sends the confirming Enter after `compositionend`
 * with the key code 229. The box must leave them to the input method: not add the highlighted
 * person, and not move its own highlight.
 */

const MEMBERS: OrganizationMember[] = [
  organizationMember("Priya Raman", "priya@acme.test", "member"),
  organizationMember("Sam Ortiz", "sam@acme.test", "member"),
];

const originalFetch = globalThis.fetch;

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
beforeEach(() => {
  queryClient.clear();
  setCurrentOrganization("default");
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(String(input), "http://openbot.invalid");
      if (url.pathname === "/api/v2/organizations/default/members") {
        const search = url.searchParams.get("search")?.toLowerCase() ?? "";
        return Response.json(
          ListOrganizationMembersResponse.parse({
            members: MEMBERS.filter((one) =>
              `${one.name} ${one.email}`.toLowerCase().includes(search),
            ),
            nextCursor: null,
          }),
        );
      }
      return Response.json({ detail: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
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

test("the box that picks a person leaves the keys of a composing character to the input method", async () => {
  const chosen: string[] = [];
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <PeopleTypeahead
          label="People to add to Sales"
          onChoose={(person) => chosen.push(person.email)}
          unavailable={() => null}
        />
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );

  const box = await view.findByRole("combobox", { name: "Name or email" });
  await userEvent.setup({ document }).type(box, "a");
  await view.findByRole("option", { name: "Priya Raman, priya@acme.test" });
  const highlighted = () =>
    view
      .getAllByRole("option")
      .find((option) => option.getAttribute("aria-selected") === "true")
      ?.textContent;
  const first = highlighted();
  expect(first).toBeTruthy();

  // Both shapes of a composing press: Chromium's, then WebKit's. None is taken by the box, so
  // none has its default prevented.
  for (const init of [
    { isComposing: true },
    { keyCode: 229 },
  ] as KeyboardEventInit[]) {
    await act(async () => {
      expect(fireEvent.keyDown(box, { key: "ArrowDown", ...init })).toBe(true);
      expect(fireEvent.keyDown(box, { key: "Enter", ...init })).toBe(true);
    });
  }
  expect(chosen).toEqual([]);
  expect(highlighted()).toBe(first);

  // Escape cancels the composition, so the list stays open.
  await act(async () => {
    expect(fireEvent.keyDown(box, { key: "Escape", isComposing: true })).toBe(
      true,
    );
  });
  expect(box.getAttribute("aria-expanded")).toBe("true");

  // An ordinary Enter still chooses the highlighted person.
  await act(async () => {
    fireEvent.keyDown(box, { key: "Enter", keyCode: 13 });
  });
  expect(chosen).toEqual(["priya@acme.test"]);
});
