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
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  adminSections,
  ORGANIZATION_INSTRUCTIONS_PATH,
} from "@/components/admin/admin-sections";
import { StandingInstructionsRow } from "@/components/settings/standing-instructions";
import { deploymentKeys } from "@/lib/deployment/queries";
import { settingsKeys } from "@/lib/settings/queries";
import { queryClient } from "@/query-client";
import { Route as InstructionsRoute } from "@/routes/_authed/admin/instructions";
import { settleReactWork } from "./settle-react-work";

/**
 * Admin's Instructions for every Bot: an admin writes what every Bot in the organization is told,
 * counted in characters as the server counts them, and saved by Save with a key the server takes
 * once. Every person sees them, read-only, under their own Standing instructions. Admin lists the
 * screen, and a person's dialog asks for them, only where the server says it keeps them.
 *
 * The server is a fake answering as the real route does in the server's tests: trimmed on save,
 * 400 without an Idempotency-Key.
 */

beforeAll(() => GlobalRegistrator.register());
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const PATH = "/api/v2/organizations/default/instructions";
const ACME = "Always sign off with 'Regards, Acme'.";
const originalFetch = global.fetch;
let stored = "";
let asked = 0;
const sent: { method: string; key: string | null; body: unknown }[] = [];

const serves = (organizationInstructions: boolean) =>
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition: "team",
    organizationInstructions,
  } as never);

beforeEach(() => {
  queryClient.clear();
  stored = "";
  asked = 0;
  sent.length = 0;
  global.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const address = new URL(String(input), "http://openbot.test").pathname;
      const method = init?.method ?? "GET";
      if (address === PATH) {
        if (method === "GET") {
          asked += 1;
          return Response.json({ instructions: stored });
        }
        const key = new Headers(init?.headers).get("idempotency-key");
        const body = JSON.parse(String(init?.body));
        sent.push({ method, key, body });
        if (!key)
          return Response.json(
            { code: "VALIDATION_ERROR", detail: "Needs an Idempotency-Key." },
            { status: 400 },
          );
        stored = String(body.instructions).trim();
        return Response.json({ instructions: stored });
      }
      if (address.endsWith("/me/instructions"))
        return Response.json({ instructions: "" });
      return new Response(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
});

function openScreen() {
  serves(true);
  const root = createRootRoute({ component: Outlet });
  const admin = createRoute({
    path: "/admin",
    getParentRoute: () => root,
    component: () => null,
  });
  const screen = (
    InstructionsRoute as unknown as { update: (options: unknown) => never }
  ).update({
    id: ORGANIZATION_INSTRUCTIONS_PATH,
    path: ORGANIZATION_INSTRUCTIONS_PATH,
    getParentRoute: () => root,
  });
  const router = createRouter({
    routeTree: root.addChildren([admin, screen]),
    history: createMemoryHistory({
      initialEntries: [ORGANIZATION_INSTRUCTIONS_PATH],
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, user: userEvent.setup({ document }) };
}

test("an admin writes them, sees the count as the server counts it, and saves them once with Save", async () => {
  const { view, user } = openScreen();
  const box = (await view.findByLabelText(
    "Instructions",
  )) as HTMLTextAreaElement;
  const save = view.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  expect(box.value).toBe("");
  // Nothing to save until something changes.
  expect(save.disabled).toBe(true);
  expect(view.getByText("0 of 3,000 characters")).toBeTruthy();

  /*
   * Pasted, then the last character typed: happy-dom's paste changes the box without the input
   * event React listens for, and the keystroke after it carries the whole text to React.
   */
  const write = async (text: string) => {
    const characters = [...text];
    await user.clear(box);
    await user.click(box);
    await user.paste(characters.slice(0, -1).join(""));
    await user.type(box, characters.at(-1) ?? "");
  };
  // Past the cap, counted in characters: Save waits.
  await write("a".repeat(3001));
  expect(await view.findByText("3,001 of 3,000 characters")).toBeTruthy();
  expect(save.disabled).toBe(true);
  // An emoji is one character, as the server counts it, so 3,000 of them fit.
  await write("😀".repeat(3000));
  expect(await view.findByText("3,000 of 3,000 characters")).toBeTruthy();
  expect(save.disabled).toBe(false);

  await write(`  ${ACME}  `);
  await user.click(save);
  expect(await view.findByText("Saved")).toBeTruthy();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.method).toBe("PATCH");
  expect(sent[0]?.key).toBeTruthy();
  expect(sent[0]?.body).toEqual({ instructions: `  ${ACME}  ` });
  // The box settles to what the server kept, with nothing left to save.
  expect(box.value).toBe(ACME);
  expect(save.disabled).toBe(true);
});

test("Admin lists the screen after Permissions only where the server keeps them", () => {
  const organization = (shown: boolean) =>
    adminSections(false, false, false, true, shown)
      .find((section) => section.title === "Organization")
      ?.items.map((entry) => entry.title);
  expect(organization(false)).not.toContain("Instructions for every Bot");
  const titles = organization(true) ?? [];
  expect(titles.indexOf("Instructions for every Bot")).toBe(
    titles.indexOf("Permissions") + 1,
  );
});

function openStandingInstructions() {
  queryClient.setQueryData(settingsKeys.instructions(), "");
  const view = render(
    <QueryClientProvider client={queryClient}>
      <StandingInstructionsRow />
    </QueryClientProvider>,
  );
  return view;
}

test("a person sees the organization's instructions, read-only, under their own", async () => {
  stored = ACME;
  serves(true);
  const view = openStandingInstructions();
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: /Standing instructions/ }));
  const dialog = await view.findByRole("dialog");
  const from = await within(dialog).findByRole("region", {
    name: "From your organization",
  });
  expect(within(from).getByText(ACME)).toBeTruthy();
  // Read-only: the only box is the person's own.
  expect(within(dialog).getAllByRole("textbox")).toHaveLength(1);
});

test("a server that doesn't keep them is never asked, and the dialog shows only the person's own", async () => {
  stored = ACME;
  serves(false);
  const view = openStandingInstructions();
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: /Standing instructions/ }));
  const dialog = await view.findByRole("dialog");
  await within(dialog).findByRole("textbox", { name: "Standing instructions" });
  expect(
    within(dialog).queryByRole("region", { name: "From your organization" }),
  ).toBeNull();
  expect(asked).toBe(0);
});
