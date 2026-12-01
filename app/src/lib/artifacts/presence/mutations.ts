import {
  joinArtifactPresence,
  leaveArtifactPresence,
} from "@/lib/api/generated/artifact-presence/artifact-presence";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import type { Viewer } from "./queries";

/**
 * Saying the person has an artifact open, and that they closed it. Plain functions, not mutation
 * factories: a viewer sends them by itself on a timer and as it closes, nobody presses anything, and
 * nothing is invalidated: the answer is put in the cache by the hook that sent it.
 *
 * Both fail closed and return a value. Presence is a courtesy: a missed heartbeat only lets the
 * person drop off the others' avatars for a moment, and must never break the viewer.
 */

/** Say the person has the artifact open. The people who have it open now, or null when it failed. */
export async function joinPresence(
  artifactId: string,
  signal?: AbortSignal,
): Promise<Viewer[] | null> {
  try {
    return (
      await joinArtifactPresence(
        organizationId(),
        artifactId,
        { "Idempotency-Key": idempotencyKey() },
        { signal },
      )
    ).viewers;
  } catch {
    return null;
  }
}

/**
 * Say the person closed it. `keepalive` so it still goes when the page itself is closing (pagehide):
 * a request a closing page started is otherwise dropped.
 */
export async function leavePresence(artifactId: string): Promise<void> {
  try {
    await leaveArtifactPresence(
      organizationId(),
      artifactId,
      { "Idempotency-Key": idempotencyKey() },
      { keepalive: true },
    );
  } catch {
    // The server lets the person go by itself 60 seconds after their last heartbeat.
  }
}
