import { signedInPersonId } from "@/lib/auth/signed-in-person";
import { currentOrganizationId } from "@/lib/organizations/current";
import { keptByThePage } from "@/lib/page-memory";

/**
 * WHAT THE PAGE KEEPS OF A PERSON'S OWN, KEPT AS THEIRS: under the person and the organization they
 * work in, never under a conversation or a box alone.
 *
 * A conversation can be shared, and a tab can be signed out of and into by someone else without a
 * reload. A store kept by conversation alone showed the next person to open that conversation in the
 * tab what the last one had queued there, and would have sent it as theirs. Browser storage was
 * already kept this way (`personalKey`); memory was not, one store at a time. So every store of a
 * person's own words, files or sends keeps them here, and nothing here is kept while the person or
 * the organization is unknown: a store with nobody to belong to holds nothing.
 *
 * Every page-kept store is listed in app/tests/page-kept-stores.test.ts: one that keeps a person's
 * own uses this, and one kept with `keptByThePage` alone says why it holds nothing of anyone's.
 */

/**
 * `name` under `prefix`, for this person in this organization; undefined until both are known.
 *
 * The organization is the one the person works in now. A move to another builds every screen again
 * for it (OrganizationBoundary), so a box opened after the move reads, and from then on writes, that
 * organization's draft, and the one left keeps its own for the way back. Who is signed in stays known
 * through the move (`signedInPersonId`): read from the answer the move drops, a box opened at once
 * after it had nowhere to read its draft from or to keep one.
 */
export function personalKey(prefix: string, name: string): string | undefined {
  const organization = currentOrganizationId();
  const person = signedInPersonId();
  if (!organization || !person) return undefined;
  return `${prefix}${encodeURIComponent(organization)}:${encodeURIComponent(person)}:${encodeURIComponent(name)}`;
}

/** A page-kept map of a person's own things, by name (a conversation, a box, a message). */
export type PersonalMemory<V> = {
  /** What the signed-in person keeps under `name`; undefined for anyone else, or nobody known. */
  get(name: string): V | undefined;
  /** Keep `value` under `name` as the signed-in person's. Answers false, keeping nothing, with nobody known. */
  set(name: string, value: V): boolean;
  /** Whether the signed-in person keeps anything under `name`. */
  has(name: string): boolean;
  /** Forget what the signed-in person keeps under `name`. */
  delete(name: string): void;
  /** Everyone's, for letting go of what each holds as the page is forgotten. */
  values(): IterableIterator<V>;
  /** Forget everyone's, as a reload would. */
  clear(): void;
  /** Where the signed-in person's `name` is kept, the same key browser storage uses; undefined with nobody known. */
  keyFor(name: string): string | undefined;
};

/**
 * A page-kept map whose every entry is the signed-in person's own; forgotten with the page, each
 * entry let go of first (`letGo`) when it holds something, such as a lock.
 */
export function personalMemory<V>(
  prefix: string,
  letGo?: (value: V) => void,
): PersonalMemory<V> {
  const kept = new Map<string, V>();
  const keyFor = (name: string) => personalKey(prefix, name);
  const memory: PersonalMemory<V> = {
    get(name) {
      const key = keyFor(name);
      return key === undefined ? undefined : kept.get(key);
    },
    set(name, value) {
      const key = keyFor(name);
      if (key === undefined) return false;
      kept.set(key, value);
      return true;
    },
    has(name) {
      const key = keyFor(name);
      return key !== undefined && kept.has(key);
    },
    delete(name) {
      const key = keyFor(name);
      if (key !== undefined) kept.delete(key);
    },
    values() {
      return kept.values();
    },
    clear() {
      if (letGo) for (const value of [...kept.values()]) letGo(value);
      kept.clear();
    },
    keyFor,
  };
  keptByThePage(memory.clear);
  return memory;
}
