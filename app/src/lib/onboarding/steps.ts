/**
 * Which onboarding steps a person has. One rule per step, here and nowhere else. The route reads
 * the facts once, on arrival, and asks `stepsFor`.
 */

export type StepId =
  | "welcome"
  | "about"
  | "ai"
  | "apps"
  | "preferences"
  | "business"
  | "task";

/**
 * The number `advanceOnboarding` stores for each step. Numbers are ids, not places: OpenBot for
 * Business comes before First task with a number added after it. The old wizard used 1 to 4, so a
 * person stored there starts again.
 */
export const STEP_NUMBER: Record<StepId, number> = {
  welcome: 10,
  about: 11,
  ai: 12,
  apps: 13,
  preferences: 14,
  task: 15,
  business: 16,
};

export const STEP_ORDER: StepId[] = [
  "welcome",
  "about",
  "ai",
  "apps",
  "preferences",
  "business",
  "task",
];

/**
 * OpenBot for Business, for everybody but a company's own OpenBot (`selfHosted`), which already
 * runs it. Off, the step is left out for everyone and nothing else changes. A constant, not a setting: the build-time config carries only the
 * brand, and a server setting would be an API change.
 */
export const BUSINESS_STEP = true;

export type OnboardingFacts = {
  /** This OpenBot has terms to agree to (Cloud), so the `/terms` page comes first, not Welcome. */
  terms: boolean;
  edition: "team" | "personal";
  /** Running inside OpenBot Desktop's window. */
  inDesktop: boolean;
  role: "owner" | "admin" | "member";
  /** Single-user mode: someone trying OpenBot alone on their own computer. */
  localEvaluation: boolean;
  ai: {
    /** Whose AI this person's runs use now. */
    uses: "personal" | "organization" | "none";
    /** The server holds someone with no AI (only Cloud answers true). */
    required: boolean;
    /** This person may connect an AI of their own. */
    personalAllowed: boolean;
    /** The organization's AI works. */
    organizationReady: boolean;
    /** This person can set the organization's AI. */
    organizationEditable: boolean;
  };
  /** How many apps Your apps would offer. */
  appsToOffer: number;
  /** The person may set their own rules (Ask before). */
  customRules: boolean;
  /** This browser or window can notify. */
  notificationsSupported: boolean;
};

/**
 * A company's own OpenBot: the team edition with no terms to agree to. OpenBot Cloud has terms, and
 * OpenBot Desktop, the personal edition and somebody trying OpenBot alone aren't a company's.
 */
export function selfHosted(facts: OnboardingFacts): boolean {
  return facts.edition === "team" && !facts.terms && !facts.localEvaluation;
}

export type AiStepKind = "organization" | "personal" | "desktop";

/** What Your AI connects, or null when the step is skipped. The first rule that fits decides. */
export function aiStepFor(facts: OnboardingFacts): AiStepKind | null {
  const { ai } = facts;
  // 1. The person's runs already have an AI that works.
  if (ai.uses !== "none" || ai.organizationReady) return null;
  // 4. Desktop on this computer: the organization's AI, through the Desktop window.
  if (
    facts.edition === "personal" &&
    facts.inDesktop &&
    ai.organizationEditable
  ) {
    return "desktop";
  }
  // 2. An owner or admin who can set the organization's AI: for everyone.
  if (facts.role !== "member" && ai.organizationEditable) return "organization";
  // 3. Anybody else: their own, if they may have one.
  return ai.personalAllowed ? "personal" : null;
}

/** Continue waits for a connection only where the server requires one and the person has none. */
export function aiHoldsBack(facts: OnboardingFacts): boolean {
  return facts.ai.required && facts.ai.uses === "none";
}

export function stepsFor(
  facts: OnboardingFacts,
  { business = BUSINESS_STEP }: { business?: boolean } = {},
): StepId[] {
  const has: Record<StepId, boolean> = {
    welcome: !facts.terms,
    about: true,
    ai: aiStepFor(facts) !== null,
    apps: facts.appsToOffer > 0,
    preferences: facts.customRules || facts.notificationsSupported,
    business: business && !selfHosted(facts),
    task: true,
  };
  return STEP_ORDER.filter((step) => has[step]);
}

/** The step a stored number names, or null for an old (1 to 4) or unknown number. */
export function stepForNumber(step: number | undefined): StepId | null {
  if (step === undefined) return null;
  return STEP_ORDER.find((id) => STEP_NUMBER[id] === step) ?? null;
}

/**
 * Where the terms page stands in setup's dashes: the first, of the steps onboarding will have after
 * it, plus itself, so the count the person sees there is the count they see on every step after.
 */
export function termsProgress(facts: OnboardingFacts) {
  return setupProgress(["welcome", ...stepsFor(facts)], "welcome", false);
}

/** The agreement lives on its own route but accounts for Welcome in the progress dashes. */
export function setupProgress(
  ids: readonly StepId[],
  step: StepId,
  terms: boolean,
) {
  const offset = Number(terms && !ids.includes("welcome"));
  return {
    position: ids.indexOf(step) + 1 + offset,
    total: ids.length + offset,
  };
}
