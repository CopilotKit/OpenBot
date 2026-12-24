import type {
  AiConnectionLogin,
  AiConnectionProvider,
  OnboardingEvent,
  OnboardingEventAction,
  OnboardingEventConnects,
  OnboardingEventProperties,
  OnboardingEventStep,
} from "@/lib/api/generated/model";
import { recordOnboardingEvent } from "@/lib/api/generated/product-events/product-events";
import { idempotencyKey } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { type DesktopUsageData, invokeDesktop } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { organizationId } from "@/lib/organizations/current";
import {
  currentOnboardingAttempt,
  ONBOARDING_VERSION,
  type OnboardingAttempt,
  touchOnboardingAttempt,
} from "./attempt";

export type OnboardingStep = OnboardingEventStep;
export type OnboardingStepProperties = OnboardingEventProperties;

/**
 * What the person did on a step of onboarding (`recordOnboardingEvent`), so PostHog shows where
 * people stop, go back or run into trouble. The server sends each report as
 * `onboarding_<step>_<action>` with its properties; docs/TELEMETRY.md lists every one the app sends.
 *
 * Every step is `shown` when it comes on screen and `left` when the person leaves it (the route
 * sends both). Your AI's `viewed` and `provider_clicked` are the first two steps of the "Connect
 * your AI" funnel: the providers shown, and a provider chosen (again with its way in, once one is
 * chosen). The funnel's last step, that the AI connected, is the server's own: it counts a
 * connection only once its own check with the provider passed, never on this page's word.
 *
 * NOTHING THE PERSON TYPED, EVER. Every action and property is one the spec lists: a value from a
 * closed list, a bounded number, a yes or no, or a key from the code (`gmail`).
 *
 * The request names nobody: OpenBot reads the person from the session, and which app it was from
 * the `OpenBot-Client` header. Where OpenBot has product telemetry off it is accepted and dropped.
 * Inside the Desktop window the person's Share usage data decides too, as for the app opening
 * (lib/app-opened.ts): nothing is sent unless it is on.
 */

/** What the page does, kept here so a test can stand in for Desktop. */
export const onboardingTelemetryDeps = {
  inDesktop: (): boolean => desktopShell() !== null,
  usageData: (): Promise<DesktopUsageData> =>
    invokeDesktop<DesktopUsageData>("usage_data"),
};

/** A key from the code as a property carries it (`app`, `suggestion`): lowercase words joined by underscores. */
export const asValue = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, "_")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 64);

export async function sharesOnboardingData(): Promise<boolean> {
  if (!onboardingTelemetryDeps.inDesktop()) return true;
  try {
    return (await onboardingTelemetryDeps.usageData()).shared === true;
  } catch {
    return false;
  }
}

async function send(
  body: OnboardingEvent,
  attempt = currentOnboardingAttempt(),
): Promise<void> {
  try {
    const organization = attempt?.organization ?? organizationId();
    if (attempt) touchOnboardingAttempt(attempt);
    if (!(await sharesOnboardingData())) return;
    body.properties = {
      ...body.properties,
      ...(attempt ? { onboardingAttemptId: attempt.id } : {}),
      onboardingVersion: ONBOARDING_VERSION,
    };
    await recordOnboardingEvent(
      organization,
      body,
      { "Idempotency-Key": idempotencyKey() },
      // A refusal asking for the hosted sign-in to be renewed starts no renewal here.
      { keepalive: true, renew: false },
    );
  } catch (error) {
    if (error instanceof ClientError)
      console.warn("Onboarding telemetry was not accepted.", error.status);
    else console.warn("Onboarding telemetry could not be delivered.");
  }
}

/** Your AI's own fields, on its reports alone: whose AI, and the provider and way in where known. */
export type AiFields = {
  connects?: OnboardingEventConnects;
  provider?: AiConnectionProvider | null;
  login?: AiConnectionLogin | null;
};

/**
 * Report one thing done on a step of onboarding: the step, the action and the facts the spec names
 * for it (`OnboardingEventProperties`). Best effort: a new Idempotency-Key, no retry, with keepalive
 * so it still leaves if the page moves on, and never throws.
 */
export function trackOnboarding(
  step: OnboardingEventStep,
  action: OnboardingEventAction,
  properties?: OnboardingEventProperties,
  ai?: AiFields,
  attempt?: OnboardingAttempt,
): Promise<void> {
  const facts = Object.fromEntries(
    Object.entries(properties ?? {}).filter(([, value]) => value !== undefined),
  ) as OnboardingEventProperties;
  return send(
    {
      step,
      action,
      ...(Object.keys(facts).length ? { properties: facts } : {}),
      ...(ai?.connects ? { connects: ai.connects } : {}),
      ...(ai?.provider ? { provider: ai.provider } : {}),
      ...(ai?.login ? { login: ai.login } : {}),
    },
    attempt,
  );
}

export type AiStepReport =
  | { action: "viewed"; connects: OnboardingEventConnects }
  | {
      action: "provider_clicked";
      connects: OnboardingEventConnects;
      provider: AiConnectionProvider;
      login: AiConnectionLogin | null;
    };

/** Report one thing done on Your AI's funnel, as {@link trackOnboarding} does. */
export function reportAiStep(report: AiStepReport): Promise<void> {
  return send(
    report.action === "viewed"
      ? { step: "ai", action: "viewed", connects: report.connects }
      : {
          step: "ai",
          action: "provider_clicked",
          connects: report.connects,
          provider: report.provider,
          ...(report.login ? { login: report.login } : {}),
        },
  );
}
