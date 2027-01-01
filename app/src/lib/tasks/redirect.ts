import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "@/components/ui/toast";
import { idempotencyKey } from "@/lib/api/request";
import { useTaskRedirect } from "@/lib/deployment/queries";
import { failureToastType, loadFailureText } from "@/lib/load-failure";
import type { RedirectTarget } from "@/lib/requests/drawn-once";
import { queryClient } from "@/query-client";
import { redirectTaskMutationOptions } from "./mutations";

/*
 * REDIRECT: THE MESSAGE BOX TELLS A WORKING PIECE OF WORK MORE.
 *
 * The design's Redirect on a work item (`threadReply` → `enterReply`, prototype `mainActions.menu`):
 * the conversation's own message box is turned to that work for one message. It says which work
 * ("Redirecting {title}"), keeps its own draft apart from the conversation's, and Send gives the
 * person's words to the work, where it carries on with them without being stopped (`redirectTask`),
 * as Cursor's follow-up reaches a running agent. It reaches the work at its next step, as VS Code's
 * Steer with Message and Claude Code's message typed mid-task do; a turn that ends first runs it as a
 * turn of its own. Close leaves the draft where it is, for the next Redirect to the same work.
 *
 * Offered only where the server takes it (`useTaskRedirect`). A Bot does the same through
 * manage_tasks_list's redirect, on the person's word.
 */

/** The draft a Redirect to one piece of work keeps, apart from the conversation's own. */
export const redirectDraftKey = (taskId: string) => `redirect:${taskId}`;

export type RedirectScope = {
  /** The work the box is turned to, or null while it writes to the conversation. */
  target: RedirectTarget | null;
  /** Turn the box to one piece of work. Absent where the server doesn't take a Redirect. */
  start: ((work: RedirectTarget) => void) | undefined;
  /** Turn it back to the conversation, the draft kept. */
  close: () => void;
  /** Send the words to the work, once; the box turns back once the server has them. */
  send: (text: string) => Promise<void>;
};

export function useRedirectScope(): RedirectScope {
  const offered = useTaskRedirect();
  const [target, setTarget] = useState<RedirectTarget | null>(null);
  const redirect = useMutation(redirectTaskMutationOptions(queryClient));
  return {
    target,
    start: offered ? setTarget : undefined,
    close: () => setTarget(null),
    send: async (text) => {
      if (!target) return;
      try {
        await redirect.mutateAsync({
          id: target.taskId,
          text,
          key: idempotencyKey(),
        });
      } catch (error) {
        const failed =
          error instanceof Error ? error : new Error(String(error));
        toast.add({
          type: failureToastType(failed),
          description: loadFailureText(failed, failed.message),
        });
        // The words come back to the box (composer.tsx), for the person to send again.
        throw failed;
      }
      setTarget(null);
    },
  };
}
