import { embedConfig } from "@/lib/embed/config";
import { currentOnboardingAttempt } from "@/lib/onboarding/attempt";
import { sharesOnboardingData } from "@/lib/onboarding/telemetry";

/**
 * Which try at connecting an AI a request is part of, so a sign-in that ran out of time, was declined
 * or failed can be told from somebody who left (docs/TELEMETRY.md, "Connect your AI"). In onboarding
 * the ID is the one its reports already carry. Anywhere else it is a random one, for as long as the
 * chooser is open, so trying a second provider is the same try.
 */
export type ConnectAttempt = { from: "onboarding" | "settings"; id: string };

/** The attempt the chooser is part of: onboarding's own, or `opened`, the ID of this opening of it. */
export function connectAttempt(
  onboarding: boolean,
  opened: string,
): ConnectAttempt | undefined {
  if (!onboarding) return { from: "settings", id: opened };
  const attempt = currentOnboardingAttempt();
  return attempt && { from: "onboarding", id: attempt.id };
}

/**
 * The attempt as the request's header, or nothing: inside OpenBot Desktop unless the person shares
 * usage data, as every report from onboarding; and in an app embedded in another site, where a server
 * from before this header would have the browser block the request itself.
 */
export async function attemptHeader(
  attempt: ConnectAttempt | undefined,
): Promise<{ "OpenBot-Connect-Attempt"?: string }> {
  if (!attempt || embedConfig() || !(await sharesOnboardingData())) return {};
  return { "OpenBot-Connect-Attempt": `${attempt.from}/${attempt.id}` };
}
