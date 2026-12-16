import { recordOnboardingEvent } from "@/lib/api/generated/product-events/product-events";
import type {
  AiConnectionLogin,
  AiConnectionProvider,
  OnboardingEventConnects,
} from "@/lib/api/generated/model";
import { idempotencyKey } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { type DesktopUsageData, invokeDesktop } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { organizationId } from "@/lib/organizations/current";

/**
 * What the person did on onboarding's Your AI step (`recordOnboardingEvent`), the first two steps
 * of the "Connect your AI" funnel: the providers shown, and a provider chosen (again with its way
 * in, once one is chosen). The last step, that the AI connected, is the server's own: it counts a
 * connection only once its own check with the provider passed, never on this page's word.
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

export type AiStepReport =
  | { action: "viewed"; connects: OnboardingEventConnects }
  | {
      action: "provider_clicked";
      connects: OnboardingEventConnects;
      provider: AiConnectionProvider;
      login: AiConnectionLogin | null;
    };

/**
 * Report one thing done on Your AI. Best effort: a new Idempotency-Key, no retry, with keepalive so
 * it still leaves if the page moves on, and never throws.
 */
export async function reportAiStep(report: AiStepReport): Promise<void> {
  if (onboardingTelemetryDeps.inDesktop()) {
    let shared = false;
    try {
      shared = (await onboardingTelemetryDeps.usageData()).shared === true;
    } catch {
      shared = false;
    }
    if (!shared) return;
  }
  const body =
    report.action === "viewed"
      ? {
          step: "ai" as const,
          action: "viewed" as const,
          connects: report.connects,
        }
      : {
          step: "ai" as const,
          action: "provider_clicked" as const,
          connects: report.connects,
          provider: report.provider,
          ...(report.login ? { login: report.login } : {}),
        };
  try {
    await recordOnboardingEvent(
      organizationId(),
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
