import { expect, test } from "bun:test";
import {
  aiHoldsBack,
  aiStepFor,
  type OnboardingFacts,
  STEP_NUMBER,
  STEP_ORDER,
  selfHosted,
  stepForNumber,
  stepsFor,
} from "@/lib/onboarding/steps";

/**
 * Who has which onboarding step. One rule per step, in one place; the route asks this module and
 * nothing else.
 */

type FactsInput = Partial<Omit<OnboardingFacts, "ai">> & {
  ai?: Partial<OnboardingFacts["ai"]>;
};

/** A Cloud owner whose organization has no AI yet, with everything else on. */
function facts(input: FactsInput = {}): OnboardingFacts {
  const { ai, ...rest } = input;
  return {
    terms: true,
    edition: "team",
    inDesktop: false,
    role: "owner",
    localEvaluation: false,
    appsToOffer: 4,
    customRules: true,
    notificationsSupported: true,
    ...rest,
    ai: {
      uses: "none",
      required: true,
      personalAllowed: true,
      organizationReady: false,
      organizationEditable: true,
      ...ai,
    },
  };
}

test("a member whose organization has an AI skips Your AI", () => {
  expect(
    aiStepFor(facts({ role: "member", ai: { uses: "organization" } })),
  ).toBeNull();
});

test("someone with their own AI skips Your AI", () => {
  expect(
    aiStepFor(facts({ role: "owner", ai: { uses: "personal" } })),
  ).toBeNull();
});

test("an AI from the server's configuration skips Your AI", () => {
  expect(
    aiStepFor(
      facts({
        role: "admin",
        ai: {
          uses: "organization",
          organizationReady: true,
          organizationEditable: false,
        },
      }),
    ),
  ).toBeNull();
});

test("an owner with no AI they can set connects it for everyone", () => {
  expect(
    aiStepFor(
      facts({
        role: "owner",
        ai: { uses: "none", organizationEditable: true },
      }),
    ),
  ).toBe("organization");
});

test("an admin with no AI they can set connects it for everyone", () => {
  expect(
    aiStepFor(
      facts({
        role: "admin",
        ai: { uses: "none", organizationEditable: true },
      }),
    ),
  ).toBe("organization");
});

test("an admin who cannot set the organization's AI connects their own", () => {
  expect(
    aiStepFor(
      facts({
        role: "admin",
        ai: { uses: "none", organizationEditable: false },
      }),
    ),
  ).toBe("personal");
});

test("a member with no AI connects their own", () => {
  expect(aiStepFor(facts({ role: "member", ai: { uses: "none" } }))).toBe(
    "personal",
  );
});

test("a member who can connect nothing skips Your AI", () => {
  expect(
    aiStepFor(
      facts({ role: "member", ai: { uses: "none", personalAllowed: false } }),
    ),
  ).toBeNull();
});

test("Desktop on this computer connects for this computer", () => {
  expect(
    aiStepFor(
      facts({
        edition: "personal",
        inDesktop: true,
        role: "owner",
        ai: { uses: "none", organizationEditable: true },
      }),
    ),
  ).toBe("desktop");
});

test("only Cloud holds someone on Your AI", () => {
  expect(aiHoldsBack(facts({ ai: { required: true, uses: "none" } }))).toBe(
    true,
  );
  expect(aiHoldsBack(facts({ ai: { required: false, uses: "none" } }))).toBe(
    false,
  );
  expect(
    aiHoldsBack(facts({ ai: { required: true, uses: "organization" } })),
  ).toBe(false);
});

test("Welcome only where there are no terms", () => {
  expect(stepsFor(facts({ terms: true }))).not.toContain("welcome");
  expect(stepsFor(facts({ terms: false }))[0]).toBe("welcome");
});

test("About you and First task are always there", () => {
  const fewest = stepsFor(
    facts({
      ai: { uses: "organization" },
      appsToOffer: 0,
      customRules: false,
      notificationsSupported: false,
    }),
    { business: false },
  );
  expect(fewest).toEqual(["about", "task"]);
});

test("no apps to offer skips Your apps; no rows skips Your preferences", () => {
  expect(stepsFor(facts({ appsToOffer: 0 }))).not.toContain("apps");
  expect(
    stepsFor(facts({ customRules: false, notificationsSupported: false })),
  ).not.toContain("preferences");
  expect(
    stepsFor(facts({ customRules: false, notificationsSupported: true })),
  ).toContain("preferences");
});

test("OpenBot for Business for everybody but a company's own OpenBot, before First task", () => {
  // OpenBot Cloud, an owner and a member.
  expect(stepsFor(facts()).slice(-2)).toEqual(["business", "task"]);
  expect(stepsFor(facts({ role: "member" }))).toContain("business");
  // OpenBot Desktop and the personal edition.
  expect(
    stepsFor(facts({ terms: false, edition: "personal", inDesktop: true })),
  ).toContain("business");
  expect(stepsFor(facts({ terms: false, edition: "personal" }))).toContain(
    "business",
  );
  // Somebody trying OpenBot alone.
  expect(stepsFor(facts({ terms: false, localEvaluation: true }))).toContain(
    "business",
  );
  // A company's own OpenBot, an admin and a member.
  expect(stepsFor(facts({ terms: false }))).not.toContain("business");
  expect(stepsFor(facts({ terms: false, role: "member" }))).not.toContain(
    "business",
  );
});

test("a company's own OpenBot is the team edition with no terms", () => {
  expect(selfHosted(facts({ terms: false }))).toBe(true);
  expect(selfHosted(facts())).toBe(false);
  expect(selfHosted(facts({ terms: false, edition: "personal" }))).toBe(false);
  expect(selfHosted(facts({ terms: false, localEvaluation: true }))).toBe(
    false,
  );
});

test("OpenBot for Business is left out for everyone when it is turned off", () => {
  expect(stepsFor(facts(), { business: false })).not.toContain("business");
});

test("the steps keep the fixed order", () => {
  expect(stepsFor(facts({ terms: false, localEvaluation: true }))).toEqual([
    "welcome",
    "about",
    "ai",
    "apps",
    "preferences",
    "business",
    "task",
  ]);
  expect(STEP_ORDER).toEqual([
    "welcome",
    "about",
    "ai",
    "apps",
    "preferences",
    "business",
    "task",
  ]);
});

test("each step has its own number, from 10 up", () => {
  expect(STEP_NUMBER).toEqual({
    welcome: 10,
    about: 11,
    ai: 12,
    apps: 13,
    preferences: 14,
    task: 15,
    business: 16,
  });
});

test("old step numbers start again", () => {
  for (const old of [1, 2, 3, 4]) expect(stepForNumber(old)).toBeNull();
  expect(stepForNumber(undefined)).toBeNull();
  expect(stepForNumber(99)).toBeNull();
  expect(stepForNumber(13)).toBe("apps");
  expect(stepForNumber(16)).toBe("business");
});
