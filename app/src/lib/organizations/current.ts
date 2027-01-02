/**
 * The organization the person is working in, held in one place for the whole app.
 *
 * A person can belong to several organizations. Which one they are working in is the server's
 * answer: the active one in the list of their own (lib/organizations/queries.ts). Reading that list
 * is what sets it here, and switching (lib/organizations/mutations.ts) is what changes it. Every
 * request the API addresses by organization reads it from here, and the query client keeps each
 * organization's answers apart with it (query-client.ts).
 *
 * UNKNOWN UNTIL THE LIST HAS ANSWERED. There is no default: {@link organizationId} throws when asked
 * too early, so a request is never sent to a guessed organization. The signed-in gate reads the list
 * before any screen draws (lib/auth/queries.ts, `signedInUser`).
 *
 * A module and not a query's data, because a cache key has to be written before a request is made,
 * and because the query client itself reads it. No imports from the app, so anything may import it.
 */
import { CancelledError } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

type Listener = (
  next: string | undefined,
  previous: string | undefined,
) => void;

let current: string | undefined;
let visit = new AbortController();
const listeners = new Set<Listener>();

/** The organization the person is working in, or undefined until their organizations have been read. */
export function currentOrganizationId(): string | undefined {
  return current;
}

/**
 * Capture at the press, before awaiting anything. Leaving the organization retires the visit even
 * on a trip straight back to it. Check it before a later step, cache write, notice or navigation.
 * Giving up the reply cannot undo a write the server has already taken.
 */
export function organizationSignal(): AbortSignal {
  return visit.signal;
}

/**
 * The organization a request is addressed to. Throws before the person's organizations have been
 * read: nothing may be asked of an organization the server has not named.
 */
export function organizationId(): string {
  if (current === undefined) {
    throw new Error(
      "The organization is not known yet. Read the person's organizations first (signedInUser).",
    );
  }
  return current;
}

/** Work in `id` from now on. Tells every listener when it changed. Undefined is for a test to start from nothing. */
export function setCurrentOrganization(id: string | undefined): void {
  if (id === current) return;
  const previous = current;
  const left = visit;
  visit = new AbortController();
  current = id;
  left.abort(new CancelledError({ silent: true }));
  for (const listener of [...listeners]) listener(id, previous);
}

/** Hear each change of organization. Returns how to stop hearing. */
export function onOrganizationChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The header that names the organization a request is for, where its address names none. */
export const ORGANIZATION_HEADER = "OpenBot-Organization";

/**
 * The header naming `organization`, for the runtime's addresses (/api/copilotkit), which name no
 * organization in their path. Without it the runtime works where the session works, and a tab left
 * in one organization after a switch in another tab wrote its message in one and ran its Bot in the
 * other, where there is no such Bot. Empty while the organization is not known yet.
 */
export function organizationHeaders(
  organization: string | undefined,
): Record<string, string> {
  return organization === undefined
    ? {}
    : { [ORGANIZATION_HEADER]: organization };
}

/** The current organization for a component, which redraws when it changes. */
export function useCurrentOrganizationId(): string | undefined {
  return useSyncExternalStore(
    onOrganizationChange,
    currentOrganizationId,
    currentOrganizationId,
  );
}
