import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  PREVIEW_EDITIONS,
  previewFacts,
  previewStepsFor,
  readPreview,
  writePreview,
} from "@/lib/onboarding/preview";
import {
  aiStepFor,
  type OnboardingFacts,
  setupProgress,
  stepsFor,
} from "@/lib/onboarding/steps";

/**
 * The dev server's preview bar on onboarding: it shows the steps as another edition would see
 * them, from the facts this server gave.
 */

/** What a personal-edition dev server answers for its one person, who already has an AI. */
const fromServer: OnboardingFacts = {
  terms: false,
  edition: "personal",
  inDesktop: false,
  role: "owner",
  localEvaluation: true,
  ai: {
    uses: "personal",
    required: false,
    personalAllowed: true,
    organizationReady: true,
    organizationEditable: true,
  },
  appsToOffer: 3,
  customRules: true,
  notificationsSupported: true,
};

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:57231/" }));
afterAll(() => GlobalRegistrator.unregister());
afterEach(() => sessionStorage.clear());

test("as the server says, the facts are the server's", () => {
  expect(previewFacts(fromServer, { edition: "server", ai: true })).toEqual(
    fromServer,
  );
});

test("OpenBot Cloud starts at the terms, and a member with no AI connects their own", () => {
  const facts = previewFacts(fromServer, {
    edition: "cloud-member",
    ai: false,
  });
  expect(stepsFor(facts)).toEqual([
    "about",
    "ai",
    "apps",
    "preferences",
    "business",
    "task",
  ]);
  expect(aiStepFor(facts)).toBe("personal");
});

test("Cloud Welcome is available in the debugger and counts once", () => {
  for (const edition of ["cloud-admin", "cloud-member"] as const) {
    const facts = previewFacts(fromServer, { edition, ai: false });
    const steps = previewStepsFor(facts);
    expect(steps).toEqual(["welcome", ...stepsFor(facts)]);
    expect(setupProgress(steps, "welcome", facts.terms)).toEqual({
      position: 1,
      total: steps.length,
    });
  }
  expect(previewStepsFor(fromServer)).toEqual(stepsFor(fromServer));
});

test("a Cloud owner with no AI connects it for everyone", () => {
  const facts = previewFacts(fromServer, { edition: "cloud-admin", ai: false });
  expect(aiStepFor(facts)).toBe("organization");
});

test("a self-hosted member who may not connect an AI of their own has no Your AI step", () => {
  const facts = previewFacts(fromServer, { edition: "team-member", ai: false });
  expect(stepsFor(facts)).toEqual([
    "welcome",
    "about",
    "apps",
    "preferences",
    "task",
  ]);
});

test("every edition but a company's own OpenBot is offered OpenBot for Business", () => {
  for (const edition of [
    "cloud-member",
    "cloud-admin",
    "personal",
    "trying-alone",
  ] as const) {
    expect(stepsFor(previewFacts(fromServer, { edition, ai: true }))).toContain(
      "business",
    );
  }
  for (const edition of ["team-admin", "team-member"] as const) {
    expect(
      stepsFor(previewFacts(fromServer, { edition, ai: true })),
    ).not.toContain("business");
  }
});

test("the Desktop preset shows a personal edition with local AI setup", () => {
  const facts = previewFacts(fromServer, { edition: "desktop", ai: false });
  expect(facts.edition).toBe("personal");
  expect(aiStepFor(facts)).toBe("desktop");
  expect(stepsFor(facts)).toContain("ai");
  expect(stepsFor(facts)).toContain("business");
});

test("AI connected takes Your AI away in every edition", () => {
  for (const { id } of PREVIEW_EDITIONS) {
    if (id === "server") continue;
    const facts = previewFacts(fromServer, { edition: id, ai: true });
    expect(aiStepFor(facts)).toBeNull();
  }
});

test("the choice is kept in this tab, and nothing is read before one is made", () => {
  expect(readPreview()).toBeNull();
  writePreview({ edition: "cloud-member", ai: false });
  expect(readPreview()).toEqual({ edition: "cloud-member", ai: false });
  writePreview(null);
  expect(readPreview()).toBeNull();
});

test("a stored choice that isn't one of the editions is ignored", () => {
  sessionStorage.setItem(
    "openbot:onboarding-preview",
    JSON.stringify({ edition: "enterprise", ai: true }),
  );
  expect(readPreview()).toBeNull();
});
