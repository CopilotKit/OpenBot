import { localStore } from "@openbot/shared/browser-storage";

/**
 * THE LAST ANSWER ON THE NEW DESIGN, KEPT IN THIS BROWSER FOR THE PERSON AND THE ORGANIZATION, so a
 * page opened again is drawn in its design at once instead of waiting for the server to say which.
 *
 * Whether a person gets the new design is the server's answer (`redesign` on getDeployment), and the
 * app draws neither design until it has one (lib/deployment/queries.ts `useRedesignAnswer`). So each
 * load a returning person saw today's frame's placeholder, or nothing, while it was asked. Feature
 * switch services start the same way this does: LaunchDarkly caches each context's flags in
 * `localStorage` and reads them before any request, fetching fresher ones behind them
 * (launchdarkly.com/docs/sdk/features/local-storage); Statsig keeps each user's values and uses them
 * at start until the network's replace them (docs.statsig.com/client/concepts/initialize); and a
 * page's look is read synchronously before its first paint, never in an effect, as next-themes does
 * (nextjs.org/docs/app/guides/preventing-flash-before-hydration). So it is `localStorage`, read as
 * the page draws, and the live answer always wins: the same one redraws nothing, a different one
 * redraws once, to it.
 *
 * Kept as the other things this browser keeps for a person are (composer drafts, the decision dock),
 * under the organization and the person: `openbot:design:<organization>:<person>`, `new` or `today`.
 * Another person or organization never reads it. Beside it, `openbot:design-last` names the
 * organization and person the last answer was for: before the signed-in check knows who this is,
 * the frame's placeholder is drawn from that one (`rememberedDesign` with nobody named).
 *
 * A few bytes, written only when the answer differs from the one kept (lib/local-storage-writes).
 * Forgotten with the rest of what draws the frame early (`forgetSignedIn`): signing out, a sign-in
 * that ended, an account deleted.
 */

const PREFIX = "openbot:design:";
const LAST = "openbot:design-last";
const NEW = "new";
const TODAY = "today";

/** Who an answer is for. Either may be unknown: before the signed-in check, both are. */
export type DesignFor = { organization?: string; person?: string };

/** Where the answer for `organization` and `person` is kept. */
export function designKey(organization: string, person: string): string {
  return `${PREFIX}${encodeURIComponent(organization)}:${encodeURIComponent(person)}`;
}

function pointer(organization: string, person: string): string {
  return `${encodeURIComponent(organization)}:${encodeURIComponent(person)}`;
}

/**
 * THE RULE: which kept answer applies to `who`, read through `read` (a storage's `getItem`).
 *
 * Both known: that organization and person's own answer, or none. Either unknown: the answer kept
 * last, and only if it was for whichever of the two is known. An answer for anybody else, or a value
 * that is neither `new` nor `today`, is none: wait for the server.
 */
export function rememberedAnswer(
  read: (key: string) => string | null,
  who: DesignFor,
): boolean | undefined {
  let { organization, person } = who;
  if (organization === undefined || person === undefined) {
    const last = read(LAST)?.split(":");
    if (last?.length !== 2) return undefined;
    let kept: [string, string];
    try {
      kept = [decodeURIComponent(last[0]), decodeURIComponent(last[1])];
    } catch {
      return undefined;
    }
    if (organization !== undefined && kept[0] !== organization)
      return undefined;
    if (person !== undefined && kept[1] !== person) return undefined;
    [organization, person] = kept;
  }
  const value = read(designKey(organization, person));
  if (value === NEW) return true;
  if (value === TODAY) return false;
  return undefined;
}

/**
 * The person this browser keeps answers for: the one the signed-in check found, until the frame's
 * memory is forgotten. A module and not a query's answer, as the organization is
 * (lib/organizations/current.ts), because a query's first answer is built from it before any
 * component draws.
 */
let signedIn: string | undefined;

/** Keep answers for `person` from now on: the signed-in check found them. */
export function designMemoryFor(person: string): void {
  signedIn = person;
}

/** The answer kept for the person signed in, in `organization`; with none given, the last one kept. */
export function rememberedDesign(organization?: string): boolean | undefined {
  try {
    const store = localStore();
    return rememberedAnswer((key) => store.getItem(key), {
      organization,
      person: signedIn,
    });
  } catch {
    // No storage here: nothing kept, so the app waits for the server as it always did.
    return undefined;
  }
}

/** Keep the server's answer for the person signed in, in `organization`. Writes only what changed. */
export function rememberDesign(organization: string, offered: boolean): void {
  if (signedIn === undefined) return;
  try {
    const store = localStore();
    const key = designKey(organization, signedIn);
    const value = offered ? NEW : TODAY;
    const last = pointer(organization, signedIn);
    for (const [name, wanted] of [
      [key, value],
      [LAST, last],
    ] as const)
      if (store.getItem(name) !== wanted) store.setItem(name, wanted);
  } catch {
    // No storage here: the next visit waits for the server, as it always did.
  }
}

/** Forget every answer kept in this browser, whoever's, and whose they were. */
export function forgetRememberedDesigns(): void {
  signedIn = undefined;
  try {
    const store = localStore();
    for (let index = store.length - 1; index >= 0; index -= 1) {
      const key = store.key(index);
      if (key === LAST || key?.startsWith(PREFIX)) store.removeItem(key);
    }
  } catch {
    // No storage here: there is nothing kept.
  }
}
