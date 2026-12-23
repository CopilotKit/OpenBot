/**
 * A TRIAL ALWAYS REPORTS TO COPILOTKIT, so an agent on one keeps to that whatever its own chart's
 * values say (docs/managed-upgrades.md, "On a trial license"). The server says on `/release` that it
 * runs on a trial (`ReleaseIdentity.reporting`): the agent has no license of its own to read.
 *
 * Held: the interval, the address its heartbeats go to and the one it gets its certificate from, with
 * the public authorities checking both. On any other license every value is the customer's, and an
 * agent already held lets go at the first answer that no longer says trial.
 *
 * Not held, because this agent can't: the metrics collector beside it, and whether it runs at all.
 */
import type { ReleaseIdentity } from "../../shared/kubernetes-promotion";
import {
  COPILOTKIT_ENROLLMENT_URLS,
  COPILOTKIT_MANAGEMENT_URLS,
  TRIAL_HEARTBEAT_INTERVAL_SECONDS_MAX,
} from "../../shared/management-contract";

/** The configured address when it is one of CopilotKit's `own`, else the first of those. */
function copilotKits(configured: string, own: readonly [string, ...string[]]) {
  return own.find((url) => url === configured.replace(/\/+$/, "")) ?? own[0];
}

/** Where heartbeats go on this server's license: CopilotKit's address, or null for the configured one. */
export function heldManagementUrl(
  identity: ReleaseIdentity,
  configured: string,
): string | null {
  return identity.reporting?.toCopilotKit === true
    ? copilotKits(configured, COPILOTKIT_MANAGEMENT_URLS)
    : null;
}

/** The interval on this server's license. */
export function heldIntervalMs(identity: ReleaseIdentity, configured: number) {
  return identity.reporting?.required === true
    ? Math.min(configured, TRIAL_HEARTBEAT_INTERVAL_SECONDS_MAX * 1000)
    : configured;
}

/**
 * CopilotKit's enrollment address where the server at `serverUrl` runs on a trial, else null: the
 * configured one, also where the server doesn't answer or says nothing of it.
 */
export async function heldEnrollmentUrl(
  serverUrl: string,
  configured: string,
): Promise<string | null> {
  try {
    const response = await fetch(new URL("/release", serverUrl), {
      signal: AbortSignal.timeout(5_000),
      redirect: "error",
    });
    if (!response.ok) return null;
    const identity = (await response.json()) as ReleaseIdentity;
    return identity.reporting?.toCopilotKit === true
      ? copilotKits(configured, COPILOTKIT_ENROLLMENT_URLS)
      : null;
  } catch {
    return null;
  }
}
