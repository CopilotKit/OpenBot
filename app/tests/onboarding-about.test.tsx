import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { queryClient } from "@/query-client";
import { serveOnboarding } from "./onboarding-api";
import { atStep, type OnboardingView, openOnboarding } from "./onboarding-open";
import { settleReactWork } from "./settle-react-work";

/**
 * About you: the person on a business card, their name under it, and the organization's name where
 * there is one. The card shows what is typed as it is typed. Continue saves what changed.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost:3010" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = globalThis.fetch;
const defaults = queryClient.getDefaultOptions();
beforeEach(() => {
  queryClient.clear();
  queryClient.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retry: false },
    mutations: { ...defaults.mutations, retry: false },
  });
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  queryClient.setDefaultOptions(defaults);
});

const nameField = (view: OnboardingView) =>
  view.findByRole("textbox", {
    name: "Your name",
  }) as Promise<HTMLInputElement>;
const organizationField = (view: OnboardingView) =>
  view.findByRole("textbox", {
    name: "Organization",
  }) as Promise<HTMLInputElement>;
const card = (view: OnboardingView) =>
  waitFor(() => {
    const found = view.container.querySelector<HTMLElement>(
      "[data-business-card]",
    );
    if (!found) throw new Error("no business card");
    return found;
  });
/** Typed as a person types: the box is a Base UI input, which reads keystrokes, not `change`. */
async function typeInto(field: HTMLInputElement, text: string) {
  const user = userEvent.setup({ document: field.ownerDocument });
  // Over what is there, as selecting it all and typing does.
  await user.type(field, text, {
    initialSelectionStart: 0,
    initialSelectionEnd: field.value.length,
  });
}
const continueButton = (view: OnboardingView) =>
  view.findByRole("button", { name: "Continue" }) as Promise<HTMLButtonElement>;

test("the heading, and the name filled in from the person", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=about");
  const title = await view.findByRole("heading", {
    level: 1,
    name: "Tell us about yourself",
  });
  // The prototype's size for every step's heading: a line of text, not a page title.
  expect(title.className).toContain("text-xl");
  expect(title.className).not.toMatch(/text-[34]xl/);
  expect((await nameField(view)).value).toBe("Maya Lopez");
});

test("a name still to be given, or one that is the email, starts empty", async () => {
  serveOnboarding("cloud-member", {
    user: { name: "maya@example.com", needsName: true },
  });
  const view = openOnboarding("/onboarding?step=about");
  expect((await nameField(view)).value).toBe("");
  cleanup();
  queryClient.clear();
  serveOnboarding("cloud-member", {
    user: { name: "maya@example.com", needsName: false },
  });
  const again = openOnboarding("/onboarding?step=about");
  expect((await nameField(again)).value).toBe("");
});

test("what is typed shows on the card at once", async () => {
  serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=about");
  await typeInto(await nameField(view), "Maya L. Lopez");
  await typeInto(await organizationField(view), "Acme Labs");
  const shown = await card(view);
  expect(shown.textContent).toContain("Maya L. Lopez");
  expect(shown.textContent).toContain("Acme Labs");
  expect(shown.textContent).toContain("maya@example.com");
});

test("an owner's organization can be renamed, and Continue saves it once", async () => {
  const server = serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=about");
  const organization = await organizationField(view);
  await waitFor(() => expect(organization.value).toBe("Acme"));
  expect(organization.readOnly).toBe(false);
  await typeInto(organization, "Acme Labs");
  fireEvent.click(await continueButton(view));
  await atStep(view, "ai");
  expect(server.renames).toEqual(["Acme Labs"]);
});

test("an unchanged name and organization are not saved again", async () => {
  const server = serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=about");
  await waitFor(async () =>
    expect((await organizationField(view)).value).toBe("Acme"),
  );
  fireEvent.click(await continueButton(view));
  await atStep(view, "ai");
  expect(server.names).toEqual([]);
  expect(server.renames).toEqual([]);
});

test("a changed name is saved on Continue", async () => {
  const server = serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=about");
  await typeInto(await nameField(view), "Maya Lopez-Ruiz");
  fireEvent.click(await continueButton(view));
  await atStep(view, "apps");
  expect(server.names).toEqual(["Maya Lopez-Ruiz"]);
});

test("a member's organization is locked, and says they are joining it", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=about");
  const organization = await organizationField(view);
  await waitFor(() => expect(organization.value).toBe("Acme"));
  expect(organization.readOnly).toBe(true);
  await view.findByText("You're joining Acme.");
});

test("the personal edition has no organization", async () => {
  serveOnboarding("desktop");
  const view = openOnboarding("/onboarding?step=about");
  await nameField(view);
  expect(view.queryByRole("textbox", { name: "Organization" })).toBeNull();
  expect((await card(view)).textContent).toContain("maya@example.com");
});

test("an empty card says what goes where, as the prototype's does", async () => {
  serveOnboarding("cloud-owner", {
    user: { name: "maya@example.com", needsName: true },
  });
  const view = openOnboarding("/onboarding?step=about");
  const field = await organizationField(view);
  // Cleared once the organization's own name is in, as a person would.
  await waitFor(() => expect(field.value).not.toBe(""));
  await typeInto(field, "  ");
  const shown = await card(view);
  expect(shown.textContent).toContain("Your name");
  expect(shown.textContent).toContain("Your organization");
  // The organization's tile waits, outlined, for a name to take its letter from.
  expect(shown.querySelector("[data-card-logo][data-empty]")).not.toBeNull();
  await typeInto(await organizationField(view), "Acme Labs");
  expect(shown.textContent).not.toContain("Your organization");
  expect(shown.querySelector("[data-card-logo]")?.textContent).toBe("A");
  expect(shown.querySelector("[data-card-logo][data-empty]")).toBeNull();
});

test("Continue waits for a name", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=about");
  await typeInto(await nameField(view), "  ");
  expect((await continueButton(view)).disabled).toBe(true);
});
