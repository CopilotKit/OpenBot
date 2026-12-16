import { sessionStore } from "@openbot/shared/browser-storage";
import { type OnboardingFacts, type StepId, stepsFor } from "./steps";

/**
 * THE DEV SERVER'S PREVIEW OF ONBOARDING. The bar at the top of `/onboarding` shows the steps as
 * another edition would see them: it lays an edition over the facts this server gave, and the
 * steps are decided from that. Only the dev server has it (`previewAvailable`), so no build a
 * person runs reads any of this.
 *
 * It changes which steps there are and what each is told. Steps use this server's data. The AI
 * step can also show a read-only example with provider sign-in.
 */

export type PreviewEditionId =
  | "server"
  | "cloud-member"
  | "cloud-admin"
  | "team-admin"
  | "team-member"
  | "desktop"
  | "personal"
  | "trying-alone";

export type Preview = {
  edition: PreviewEditionId;
  /** The person's runs already have an AI. */
  ai: boolean;
  /** Show the connection form with sample provider sign-ins. */
  signIn?: boolean;
};

type Edition = Omit<
  OnboardingFacts,
  "ai" | "appsToOffer" | "customRules" | "notificationsSupported"
> & {
  personalAllowed: boolean;
  /** Without an AI, the server holds the person until they connect one (only Cloud). */
  required: boolean;
};

export const PREVIEW_EDITIONS: {
  id: PreviewEditionId;
  label: string;
  facts?: Edition;
}[] = [
  { id: "server", label: "As this server says" },
  {
    id: "cloud-member",
    label: "Cloud, member",
    facts: {
      terms: true,
      edition: "team",
      inDesktop: false,
      role: "member",
      localEvaluation: false,
      personalAllowed: true,
      required: true,
    },
  },
  {
    id: "cloud-admin",
    label: "Cloud, owner",
    facts: {
      terms: true,
      edition: "team",
      inDesktop: false,
      role: "owner",
      localEvaluation: false,
      personalAllowed: true,
      required: true,
    },
  },
  {
    id: "team-admin",
    label: "Self-hosted, admin",
    facts: {
      terms: false,
      edition: "team",
      inDesktop: false,
      role: "admin",
      localEvaluation: false,
      personalAllowed: false,
      required: false,
    },
  },
  {
    id: "team-member",
    label: "Self-hosted, member",
    facts: {
      terms: false,
      edition: "team",
      inDesktop: false,
      role: "member",
      localEvaluation: false,
      personalAllowed: false,
      required: false,
    },
  },
  {
    id: "desktop",
    label: "OpenBot Desktop",
    facts: {
      terms: false,
      edition: "personal",
      inDesktop: true,
      role: "owner",
      localEvaluation: false,
      personalAllowed: false,
      required: false,
    },
  },
  {
    id: "personal",
    label: "Personal",
    facts: {
      terms: false,
      edition: "personal",
      inDesktop: false,
      role: "owner",
      localEvaluation: false,
      personalAllowed: true,
      required: false,
    },
  },
  {
    id: "trying-alone",
    label: "Trying it alone",
    facts: {
      terms: false,
      edition: "personal",
      inDesktop: false,
      role: "owner",
      localEvaluation: true,
      personalAllowed: true,
      required: false,
    },
  },
];

/** True on the dev server only. Vite sets it; a build and the tests leave it false. */
export const previewAvailable = import.meta.env?.DEV === true;

/** The facts as the chosen edition would give them, keeping this browser's and server's lists. */
export function previewFacts(
  facts: OnboardingFacts,
  preview: Preview,
): OnboardingFacts {
  const edition = PREVIEW_EDITIONS.find(
    ({ id }) => id === preview.edition,
  )?.facts;
  if (!edition) return facts;
  const { personalAllowed, required, ...rest } = edition;
  const admin = rest.role !== "member";
  return {
    ...facts,
    ...rest,
    ai: {
      uses: preview.ai ? (admin ? "organization" : "personal") : "none",
      required,
      personalAllowed,
      organizationReady: preview.ai,
      organizationEditable: admin,
    },
  };
}

/** The debugger shows Cloud's Welcome alongside the steps after the real terms route. */
export function previewStepsFor(facts: OnboardingFacts): StepId[] {
  const steps = stepsFor(facts);
  return facts.terms ? ["welcome", ...steps] : steps;
}

const KEY = "openbot:onboarding-preview";

/** The choice kept in this tab, or null when none was made. */
export function readPreview(): Preview | null {
  try {
    const raw = sessionStore().getItem(KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<Preview>;
    if (!PREVIEW_EDITIONS.some(({ id }) => id === value.edition)) return null;
    return {
      edition: value.edition as PreviewEditionId,
      ai: value.ai === true,
      ...(value.signIn === true ? { signIn: true } : {}),
    };
  } catch {
    return null;
  }
}

export function writePreview(preview: Preview | null) {
  try {
    if (preview) sessionStore().setItem(KEY, JSON.stringify(preview));
    else sessionStore().removeItem(KEY);
  } catch {
    // A tab that keeps nothing previews until it reloads.
  }
}
