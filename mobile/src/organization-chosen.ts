/**
 * The person picked another of their organizations to work in (src/api/request.ts, `chooseOrganization`). Every
 * request after that goes to the new one, and what the screens already hold is the old one's. So the pick is said
 * here, and every screen's reads start again at once (./use-load.ts). Without it a screen went on showing the old
 * organization's conversations until its next read, up to ten seconds later.
 *
 * It imports nothing, so it can be tested without a phone.
 */

type Listener = () => void;
const listeners = new Set<Listener>();
let times = 0;

/** The person works in another organization from now on. */
export function reportOrganizationChosen(): void {
  times += 1;
  for (const listener of [...listeners]) listener();
}

/**
 * How often an organization was picked since the app started. A read that was asked at one count and answered at
 * another is the old organization's, and is dropped.
 */
export function organizationChosenTimes(): number {
  return times;
}

/** Hear each pick. Returns how to stop hearing. */
export function onOrganizationChosen(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
