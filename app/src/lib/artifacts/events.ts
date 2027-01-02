import { fullJitter } from "@openbot/shared/retry-wait";
import { useEffect, useState } from "react";
import { organizationId } from "@/lib/api/request";
import { retryAfterOf, tryClient } from "@/lib/client";
import { TOO_MANY_REQUESTS } from "@/lib/load-failure";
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
 * The answers to asking the socket's address as a plain request that mean asking again is no use:
 * there is no such socket here, or this person may not open it. (A socket that is there answers a
 * plain request 400; a server that is down or restarting answers 5xx, or nothing.)
 */
const NOT_HERE = new Set([401, 403, 404]);

/** The most handshakes in a row that may fail before the viewer stops asking. */
const MAX_FAILED_HANDSHAKES = 10;

export type ArtifactEventsWatch = {
  /** The socket's address. */
  url: string;
  /**
   * What the socket's address answers asked as a plain request: its status, and the wait a 429 asked
   * for (`Retry-After`) when it said one; null for no answer. A browser never tells a page why a
   * handshake failed, so this is how a 404 is told from a blip, and a 429 from a broken socket.
   */
  probe: () => Promise<{ status: number; retryAfterMs?: number } | null>;
  /** The socket opened: whatever was missed while it was closed is read again. */
  onOpen: () => void;
  /** Who may see or edit the artifact changed. */
  onChanged: () => void;
  /** The person's own access ended, with why. Nothing is asked after this. */
  onEnded: (reason: AccessEnded) => void;
  firstRetryMs?: number;
  maxRetryMs?: number;
  maxFailedHandshakes?: number;
  /** A draw in [0, 1) for each wait (`fullJitter`); a test passes its own, so a wait is the same. */
  random?: () => number;
};

/**
 * Holds an artifact's socket open, opening it again when it drops, each time a little later (up to
 * `maxRetryMs`), at a random time under that doubling wait (`fullJitter`): a deploy drops every
 * viewer's socket at once, and they mustn't all come back at once. It stops for good when access ends; when the address isn't there or this person may
 * not open it (`NOT_HERE`, asked after a handshake fails); and after `maxFailedHandshakes` failed
 * handshakes in a row. Before, an address that answered 404 was asked again every 30 seconds for as
 * long as the artifact was open. Answers the function that stops it.
 */
export function watchArtifactEvents(watch: ArtifactEventsWatch): () => void {
  const first = watch.firstRetryMs ?? FIRST_RETRY_MS;
  const most = watch.maxRetryMs ?? MAX_RETRY_MS;
  const allowed = watch.maxFailedHandshakes ?? MAX_FAILED_HANDSHAKES;
  const random = watch.random ?? Math.random;
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let delay = first;
  let failed = 0;
  let stopped = false;
  /** Open it again later: the doubling wait, and never sooner than a 429 asked (`atLeastMs`). */
  const again = (atLeastMs = 0) => {
    if (stopped) return;
    retry = setTimeout(
      connect,
      Math.max(fullJitter(delay, random()), atLeastMs),
    );
    delay = Math.min(delay * 2, most);
  };
  function connect() {
    if (stopped) return;
    let opened = false;
    try {
      socket = new WebSocket(watch.url);
    } catch {
      return;
    }
    socket.onopen = () => {
      opened = true;
      failed = 0;
      delay = first;
      watch.onOpen();
    };
    socket.onmessage = (message) => {
      const event = artifactEventOf(message.data);
      if (!event) return;
      if (event.kind === "ended") {
        stopped = true;
        watch.onEnded(event.reason);
      } else watch.onChanged();
    };
    socket.onclose = (close) => {
      if (stopped || close.code === ACCESS_ENDED_CLOSE) return;
      if (opened) return again();
      failed += 1;
      if (failed >= allowed) {
        stopped = true;
        return;
      }
      void watch.probe().then((answer) => {
        if (answer && NOT_HERE.has(answer.status)) {
          stopped = true;
          return;
        }
        /*
         * A 429 says "not now", not that the socket is broken: it is waited out (never sooner than
         * Retry-After) and not counted toward giving up, as every read waits one out
         * (lib/failure-wait.ts). FOUND IN AN AUDIT OF REFUSED REQUESTS (Jan 2027): a few 429s in a
         * row stopped an open artifact's live updates for good.
         */
        if (answer?.status === TOO_MANY_REQUESTS) {
          failed -= 1;
          again(answer.retryAfterMs);
        } else again();
      });
    };
  }
  connect();
  return () => {
    stopped = true;
    if (retry) clearTimeout(retry);
    socket?.close();
  };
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
    const readAgain = () => {
      void queryClient.invalidateQueries({
        queryKey: artifactKeys.detail(artifactId),
      });
      void queryClient.invalidateQueries({
        queryKey: artifactSharingKeys.sharing(organizationId(), artifactId),
      });
    };
    const path = apiSocketPath(
      `/artifacts/${encodeURIComponent(artifactId)}/events`,
    );
    return watchArtifactEvents({
      url: socketUrl(path),
      probe: () =>
        tryClient(path).then(
          (response) => ({
            status: response.status,
            retryAfterMs: retryAfterOf(response),
          }),
          () => null,
        ),
      onOpen: readAgain,
      onChanged: readAgain,
      onEnded: (reason) => {
        setEnded(reason);
        readAgain();
      },
    });
  }, [artifactId]);
  return ended;
}
