/**
 * The two launch checks (is this app new enough for its OpenBot: ./version-gate.tsx; is it above the security floor:
 * ./floor-gate.tsx) never hold the app while the network answers. The last answer is kept on the phone, and the app
 * opens on it, checking again behind it. Coming back to the front checks again only when the last check is older than
 * {@link RECHECK_EVERY_MS}. It imports nothing from the phone, so it can be tested without one.
 */
import type { VersionVerdict } from "./client-version";

/** Coming back to the front checks again at most this often. */
export const RECHECK_EVERY_MS = 15 * 60_000;

/** Whether a check that last ran at `lastAt` (ms since the epoch, 0 for never) is due again at `now`. */
export function recheckDue(lastAt: number, now: number): boolean {
  return lastAt === 0 || now - lastAt >= RECHECK_EVERY_MS || now < lastAt;
}

/** The version check's answer as kept: for this build only, since a new build is a new question. */
export function keptVerdictText(
  verdict: VersionVerdict,
  release: string | undefined,
): string {
  return JSON.stringify({ release: release ?? null, verdict });
}

/** The kept answer, when it was kept by this build and still reads as one; otherwise none. */
export function readKeptVerdict(
  text: string | null | undefined,
  release: string | undefined,
): VersionVerdict | undefined {
  if (!text) return undefined;
  let kept: unknown;
  try {
    kept = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!kept || typeof kept !== "object") return undefined;
  const { release: keptRelease, verdict } = kept as {
    release?: unknown;
    verdict?: unknown;
  };
  if (keptRelease !== (release ?? null)) return undefined;
  if (!verdict || typeof verdict !== "object") return undefined;
  const { kind, detail, security } = verdict as Record<string, unknown>;
  if (kind === "ok") return { kind: "ok" };
  if (kind === "app" && typeof detail === "string")
    return security === true
      ? { kind: "app", detail, security: true }
      : { kind: "app", detail };
  return undefined;
}
