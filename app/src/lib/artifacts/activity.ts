import { currentOrganizationId } from "@/lib/organizations/current";

/**
 * What changed on an artifact this person has open, as the conversation events socket says it: the
 * `artifactActivity` message of api/asyncapi.yaml, sent only to a socket that asked for it with the
 * capability `artifact-activity` (lib/client.ts), and only to the people who have the artifact open.
 *
 * A HINT, NEVER THE DATA, except who has it open: a viewer reads its threads, or a page's shared
 * document, again over REST. Nothing is replayed, so whoever listens reads afresh when the socket
 * opens again (`onArtifactResync`).
 *
 * The socket (lib/channels/use-channel-events.ts) hands each frame to `deliverArtifactActivity`, and
 * the comments panel, the presence avatars and a page's capability host listen with
 * `onArtifactActivity` for the one artifact they show.
 */

export type ArtifactChanged = "comments" | "presence" | "pageData";

export type ArtifactActivityViewer = {
  personId: string;
  name: string | null;
  image: string | null;
  since: string;
};

export type ArtifactActivity = {
  artifactId: string;
  organizationId: string;
  /** What changed. A value this app doesn't know is kept and ignored by every listener. */
  artifactChanged: string[];
  threadId?: string;
  documentKey?: string;
  /** Who has it open now, longest open first; absent when it didn't fit, and then read again. */
  viewers?: ArtifactActivityViewer[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function viewerOf(value: unknown): ArtifactActivityViewer | null {
  if (!isRecord(value) || typeof value.personId !== "string") return null;
  return {
    personId: value.personId,
    name: typeof value.name === "string" ? value.name : null,
    image: typeof value.image === "string" ? value.image : null,
    since: typeof value.since === "string" ? value.since : "",
  };
}

/**
 * One socket frame as an artifact's activity, or null for anything else: a conversation's activity,
 * a resync, a frame for another organization than `organization`, or text that isn't one.
 *
 * Pure, so the socket can ask it first and hand every other frame on to the roster as before: an
 * artifact's activity has no `channelId`, which the roster's own parser drops.
 */
export function parseArtifactActivity(
  data: unknown,
  organization: string | undefined = currentOrganizationId(),
): ArtifactActivity | null {
  if (typeof data !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (
    typeof parsed.artifactId !== "string" ||
    parsed.artifactId === "" ||
    typeof parsed.organizationId !== "string" ||
    !Array.isArray(parsed.artifactChanged)
  )
    return null;
  // A frame about another organization than the one on screen: not this screen's to act on.
  if (organization !== undefined && parsed.organizationId !== organization)
    return null;
  const artifactChanged = parsed.artifactChanged.filter(
    (kind): kind is string => typeof kind === "string" && kind !== "",
  );
  if (artifactChanged.length === 0) return null;
  const viewers = Array.isArray(parsed.viewers)
    ? parsed.viewers
        .map(viewerOf)
        .filter((viewer): viewer is ArtifactActivityViewer => viewer !== null)
    : undefined;
  return {
    artifactId: parsed.artifactId,
    organizationId: parsed.organizationId,
    artifactChanged,
    ...(typeof parsed.threadId === "string"
      ? { threadId: parsed.threadId }
      : {}),
    ...(typeof parsed.documentKey === "string"
      ? { documentKey: parsed.documentKey }
      : {}),
    ...(viewers ? { viewers } : {}),
  };
}

type Listener = (activity: ArtifactActivity) => void;

const listeners = new Map<string, Set<Listener>>();
const resyncs = new Set<() => void>();

/**
 * Listen for what changes on one artifact. Returns the way to stop. A listener that throws is
 * reported and does not keep the others from hearing it.
 */
export function onArtifactActivity(
  artifactId: string,
  listener: Listener,
): () => void {
  const set = listeners.get(artifactId) ?? new Set<Listener>();
  set.add(listener);
  listeners.set(artifactId, set);
  return () => {
    set.delete(listener);
    if (set.size === 0) listeners.delete(artifactId);
  };
}

/**
 * Listen for the socket coming back, or the server saying it may have missed something: whatever an
 * open artifact shows is read again then, since nothing said while it was away is sent again.
 */
export function onArtifactResync(listener: () => void): () => void {
  resyncs.add(listener);
  return () => {
    resyncs.delete(listener);
  };
}

/** Hand one frame to the listeners of its artifact. Called by the socket. */
export function deliverArtifactActivity(activity: ArtifactActivity): void {
  for (const listener of [...(listeners.get(activity.artifactId) ?? [])]) {
    try {
      listener(activity);
    } catch (error) {
      console.error(error);
    }
  }
}

/** Tell every open artifact to read again. Called by the socket on open and on a resync. */
export function resyncArtifacts(): void {
  for (const listener of [...resyncs]) {
    try {
      listener();
    } catch (error) {
      console.error(error);
    }
  }
}
