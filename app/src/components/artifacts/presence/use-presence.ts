import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { onArtifactActivity, onArtifactResync } from "@/lib/artifacts/activity";
import { collaborationSettingQueryOptions } from "@/lib/artifacts/collaboration-settings/queries";
import {
  joinPresence,
  leavePresence,
} from "@/lib/artifacts/presence/mutations";
import {
  presenceKeys,
  type Viewer,
  viewersQueryOptions,
} from "@/lib/artifacts/presence/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { queryClient } from "@/query-client";

/** How often a viewer says it still has the artifact open. The server lets it go after 60 seconds. */
export const PRESENCE_HEARTBEAT_MS = 20_000;

/**
 * Who has the artifact open, with the person themselves among them, while this viewer is mounted.
 *
 * It says the person has it open as it mounts, again every 20 seconds, and that they closed it as it
 * unmounts or the page goes away (pagehide). Between, the socket's artifactActivity moves the list:
 * whole when the frame carries it, read again when it doesn't, and read again when the socket comes
 * back. While the organization has presence turned off it says and reads nothing, and the list is
 * empty.
 */
export function usePresence(artifactId: string): {
  /** Everybody with it open, longest open first, the person included (`isMe`). */
  viewers: Viewer[];
  /** False while the organization has presence turned off, or before that is known. */
  on: boolean;
} {
  const setting = useQuery(collaborationSettingQueryOptions());
  const on = setting.data?.presence === true;
  const me = useQuery(currentUserQueryOptions()).data?.id;
  const viewers = useQuery({
    ...viewersQueryOptions(artifactId),
    enabled: on,
  });

  useEffect(() => {
    if (!on) return;
    const key = presenceKeys.viewers(artifactId);
    const controller = new AbortController();
    const say = async () => {
      const now = await joinPresence(artifactId, controller.signal);
      if (now && !controller.signal.aborted) queryClient.setQueryData(key, now);
    };
    void say();
    const timer = window.setInterval(() => void say(), PRESENCE_HEARTBEAT_MS);
    const leave = () => void leavePresence(artifactId);
    window.addEventListener("pagehide", leave);
    const stopActivity = onArtifactActivity(artifactId, (activity) => {
      if (!activity.artifactChanged.includes("presence")) return;
      if (activity.viewers)
        queryClient.setQueryData(
          key,
          activity.viewers.map(
            (viewer): Viewer => ({
              ...viewer,
              isMe: viewer.personId === me,
            }),
          ),
        );
      else void queryClient.invalidateQueries({ queryKey: key });
    });
    // Back after a gap: say so again (the server may have let the person go) and read the list.
    const stopResync = onArtifactResync(() => void say());
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("pagehide", leave);
      stopActivity();
      stopResync();
      leave();
    };
  }, [artifactId, on, me]);

  return { viewers: on ? (viewers.data ?? []) : [], on };
}
