import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

/**
 * A place in a conversation, in its address: `#message-<id>` names the row a conversation opens
 * on instead of its end.
 *
 * WHY. A screen opened from a reply (Report a problem with this response) went back to the
 * conversation at its end, so a person who reported a reply halfway up a long conversation had to
 * find it again. The way back from that screen now carries the reply in the address
 * (`leaveFor` and `useBackTo` in lib/history-trail.ts), and the transcript lands on it once its
 * history is drawn (`ChatTranscript`). An address, not something kept aside, so a reload lands on it
 * too, as a link to a message does in Slack.
 */
const PREFIX = "message-";

/** The hash that names a message, without its `#`, as a link's `hash` takes it. */
export function messageHash(id: string): string {
  return `${PREFIX}${encodeURIComponent(id)}`;
}

/** The message a hash names, or null when it names none. */
export function messageFromHash(hash: string): string | null {
  const bare = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!bare.startsWith(PREFIX) || bare.length === PREFIX.length) return null;
  try {
    return decodeURIComponent(bare.slice(PREFIX.length));
  } catch {
    return null;
  }
}

/**
 * The message the address names, following the address as it changes. Nothing where no router is
 * drawn (an answer shown on its own).
 */
export function useLandingMessage(): string | null {
  const router = useRouter({ warn: false });
  const [hash, setHash] = useState(() => router?.state.location.hash ?? "");
  useEffect(() => {
    if (!router) return;
    setHash(router.state.location.hash);
    return router.subscribe("onResolved", ({ toLocation }) =>
      setHash(toLocation.hash),
    );
  }, [router]);
  return messageFromHash(hash);
}
