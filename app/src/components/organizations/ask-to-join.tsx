import { useMutation } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { requestToJoinOrganizationMutationOptions } from "@/lib/organizations/mutations";

/** Where asking to join stands on the access-lost page: not asked, writing the ask, or sent. */
export type AskPhase = "closed" | "writing" | "sent";

/**
 * ASKING TO JOIN THE ORGANIZATION A LINK NAMES, from the access-lost page, in either design: Request
 * access opens the ask in place (an optional message, then Send request), as Google Drive's "You need
 * access" page and Figma's Ask to join do. Once sent, the page says so and nothing about the
 * organization: the server answers the same whatever it knows. Asking again later is fine; the server
 * keeps the one request. A refusal (more than 10 asks an hour) stays under the message in the server's
 * own words, with the message still typed.
 *
 * Opened, the message field has the focus, where the person starts; once sent, the heading does, so
 * a screen reader hears where the page now is. A link to another organization starts again from the
 * top: the page is keyed by the link's organization (`OtherOrganizationGate`).
 */
export function useAskToJoin(linked: string | undefined) {
  const [phase, setPhase] = useState<AskPhase>("closed");
  const [message, setMessage] = useState("");
  const ask = useMutation(requestToJoinOrganizationMutationOptions());
  const { reset } = ask;
  useEffect(() => {
    if (phase === "closed") return;
    document
      .querySelector<HTMLElement>(
        phase === "writing"
          ? "[data-ask-message]"
          : "#first-visit-heading, [data-ask-heading]",
      )
      ?.focus();
  }, [phase]);
  return {
    phase,
    message,
    pending: ask.isPending,
    error: ask.error,
    /** Only where the link names one: a page with no organization in its address has nothing to ask. */
    offered: linked !== undefined,
    open: () => {
      reset();
      setPhase("writing");
    },
    cancel: () => {
      reset();
      setPhase("closed");
    },
    type: (next: string) => {
      setMessage(next);
      if (ask.error) reset();
    },
    send: () => {
      if (linked === undefined || ask.isPending) return;
      ask.mutate(
        { organizationId: linked, message },
        { onSuccess: () => setPhase("sent") },
      );
    },
  };
}

export type AskToJoin = ReturnType<typeof useAskToJoin>;
