import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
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
      "[data-workspace-preview]",
    );
    if (!found) throw new Error("no workspace preview");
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
    name: "What should we call you?",
  });
  expect(title.parentElement?.textContent).toContain("in this organization");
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

test("what is typed shows in the preview at once", async () => {
  serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=about");
  await typeInto(await nameField(view), "Ari Lopez");
  await typeInto(await organizationField(view), "Acme Labs");
  const shown = await card(view);
  const preview = within(shown);
  const person = preview.getByText("Ari Lopez").parentElement;
  expect(person?.querySelector('[aria-hidden="true"]')?.textContent).toBe("AL");
  expect(
    preview.getByText("Your AI").querySelector(".icon-brain"),
  ).not.toBeNull();
  expect(
    preview.getByText("First connector").querySelector(".icon-apps"),
  ).not.toBeNull();
  expect(shown.textContent).toContain("Acme Labs");
  expect(shown.textContent).not.toContain("maya@example.com");
});

test("the preview shows initials beside the person's name without a profile image", async () => {
  serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=about");
  const preview = within(await card(view));
  const person = preview.getByText("Maya Lopez").parentElement;
  expect(
    person?.querySelector('[data-slot="avatar-fallback"]')?.textContent,
  ).toBe("ML");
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

/*
 * FOUND ON STAGING (first run, 1 Jan 2027): a new person's own organization showed here as it is
 * stored, "Finn Tester's organization", and from the next step on every screen called it "Personal",
 * so the name on this screen looked lost. The box and the card show what every screen will show.
 */
test("the person's own organization reads as every screen shows it, and is saved only when named", async () => {
  const server = serveOnboarding("cloud-owner", {
    organizationName: "Maya Lopez's organization",
    organizationPersonal: true,
  });
  const view = openOnboarding("/onboarding?step=about");
  const shown = await card(view);
  await waitFor(() => expect(shown.textContent).toContain("Personal"));
  expect(shown.textContent).not.toContain("Maya Lopez's organization");
  const organization = await organizationField(view);
  expect(organization.value).toBe("");
  expect(organization.placeholder).toBe("Personal");
  fireEvent.click(await continueButton(view));
  await atStep(view, "ai");
  expect(server.renames).toEqual([]);
});

test("a name typed for the person's own organization is saved, and shows beside Personal", async () => {
  const server = serveOnboarding("cloud-owner", {
    organizationName: "Maya Lopez's organization",
    organizationPersonal: true,
  });
  const view = openOnboarding("/onboarding?step=about");
  const shown = await card(view);
  await waitFor(() => expect(shown.textContent).toContain("Personal"));
  await typeInto(await organizationField(view), "Northwind");
  await waitFor(() =>
    expect(shown.textContent).toContain("Personal · Northwind"),
  );
  fireEvent.click(await continueButton(view));
  await atStep(view, "ai");
  expect(server.renames).toEqual(["Northwind"]);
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
  expect((await card(view)).textContent).toContain("Maya Lopez");
});

test("unsaved identity does not change the saved activity", async () => {
  serveOnboarding("cloud-owner");
  const view = openOnboarding("/onboarding?step=about");
  const field = await organizationField(view);
  await waitFor(() => expect(field.value).toBe("Acme"));
  await typeInto(field, "Acme Labs");
  const shown = await card(view);
  expect(shown.querySelector("ul")?.textContent).toContain("Acme");
  expect(shown.querySelector("ul")?.textContent).not.toContain("Acme Labs");
});

test("Continue waits for a name", async () => {
  serveOnboarding("cloud-member");
  const view = openOnboarding("/onboarding?step=about");
  await typeInto(await nameField(view), "  ");
  expect((await continueButton(view)).disabled).toBe(true);
});
