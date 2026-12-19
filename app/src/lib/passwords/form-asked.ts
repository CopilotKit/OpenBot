/**
 * The private sign-in form asked for again, from outside the card that opens it: the person went back to it from the
 * Bot's browser they took over (`backToSignInForm`). The card in the conversation that asked for this sign-in opens its
 * dialog on it. Nothing listening (a sign-in opened from a link, on the Bot's own page) answers false, and the caller
 * takes the person to the sign-in's own page instead.
 */
const listeners = new Set<(requestId: string) => boolean>();

export function askForPrivateSignIn(requestId: string): boolean {
  let opened = false;
  for (const listener of listeners) opened = listener(requestId) || opened;
  return opened;
}

/** For the card of one sign-in: answer true when it opens its form for this request. */
export function onPrivateSignInAsked(
  listener: (requestId: string) => boolean,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
