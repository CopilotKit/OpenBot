import { useEffect, useState } from "react";
import { organizationId } from "@/lib/api/request";
import { apiSocketPath, socketUrl } from "@/lib/socket-url";
import { queryClient } from "@/query-client";
import { artifactKeys } from "./queries";
import { artifactSharingKeys } from "./sharing/queries";

/** Why the person can no longer view an artifact, as the artifact's socket says (artifactAccessEnded). */
export type AccessEnded = "unshared" | "deleted" | "policy" | "signedOut";

/** The socket's close code when the viewer's access ended: it is not opened again. */
const ACCESS_ENDED_CLOSE = 4403;

const FIRST_RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;

/**
 * What one message on an artifact's socket (api/asyncapi.yaml, artifactEvents) is: the viewer's
 * access ended, with why; who may see it changed; or nothing this app reads.
 */
export function artifactEventOf(
  data: unknown,
): { kind: "ended"; reason: AccessEnded } | { kind: "changed" } | null {
  let value: unknown = data;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  const message = value as Record<string, unknown>;
  if (typeof message.artifactId !== "string") return null;
  if (typeof message.reason === "string") {
    const known = ["unshared", "deleted", "policy", "signedOut"];
    // A reason this app doesn't know is read as unshared, as the API asks.
    return {
      kind: "ended",
      reason: (known.includes(message.reason)
        ? message.reason
        : "unshared") as AccessEnded,
    };
  }
  return { kind: "changed" };
}

/** What the viewer says when the person's access to an artifact ended while it was open. */
export function accessEndedSentence(reason: AccessEnded): string {
  switch (reason) {
    case "deleted":
      return "This artifact was deleted.";
    case "policy":
      return "An admin changed who can open artifacts, so this one isn't open to you any more.";
    case "signedOut":
      return "You were signed out. Sign in again to open this artifact.";
    default:
      return "This artifact isn't shared with you any more.";
  }
}

/**
 * Keeps an open artifact in step with who may see it, over its socket: when who may see or edit it
 * changes, its record and sharing are read again (an editor made a viewer stops offering to edit);
 * when the person's own access ends, the viewer is told why and closes it. Read afresh on every
 * (re)connect, since nothing is replayed.
 */
export function useArtifactEvents(artifactId: string): AccessEnded | null {
  const [ended, setEnded] = useState<AccessEnded | null>(null);
  useEffect(() => {
    setEnded(null);
    let socket: WebSocket | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let delay = FIRST_RETRY_MS;
    let stopped = false;
    const readAgain = () => {
      void queryClient.invalidateQueries({
        queryKey: artifactKeys.detail(artifactId),
      });
      void queryClient.invalidateQueries({
        queryKey: artifactSharingKeys.sharing(organizationId(), artifactId),
      });
    };
    const connect = () => {
      if (stopped) return;
      try {
        socket = new WebSocket(
          socketUrl(
            apiSocketPath(
              `/artifacts/${encodeURIComponent(artifactId)}/events`,
            ),
          ),
        );
      } catch {
        return;
      }
      socket.onopen = () => {
        delay = FIRST_RETRY_MS;
        readAgain();
      };
      socket.onmessage = (message) => {
        const event = artifactEventOf(message.data);
        if (!event) return;
        if (event.kind === "ended") {
          stopped = true;
          setEnded(event.reason);
        }
        readAgain();
      };
      socket.onclose = (close) => {
        if (stopped || close.code === ACCESS_ENDED_CLOSE) return;
        retry = setTimeout(connect, delay);
        delay = Math.min(delay * 2, MAX_RETRY_MS);
      };
    };
    connect();
    return () => {
      stopped = true;
      if (retry) clearTimeout(retry);
      socket?.close();
    };
  }, [artifactId]);
  return ended;
}
