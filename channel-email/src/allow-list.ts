/**
 * Sender allow-list for the email front. Only addresses that linked (or were
 * named at connect time) may drive a Bot turn. Stored lower-case.
 */

export function createAllowList(seed: Iterable<string> = []) {
  const set = new Set(
    [...seed].map((address) => address.trim().toLowerCase()).filter(Boolean),
  );

  return {
    add(address: string) {
      const key = address.trim().toLowerCase();
      if (key) set.add(key);
    },
    has(address: string) {
      return set.has(address.trim().toLowerCase());
    },
    size() {
      return set.size;
    },
    values() {
      return [...set];
    },
  };
}
