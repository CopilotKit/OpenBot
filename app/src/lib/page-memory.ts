/**
 * WHAT THE PAGE KEEPS IN MEMORY, FORGOTTEN AT ONCE, AS A RELOAD FORGETS IT.
 *
 * Several parts of the app keep things in memory for as long as the page is open: the folds a
 * person opened, the agents of conversations they left, the turns this tab is running, messages
 * queued to send. A reload starts with none of it. Each such store says here how it is forgotten,
 * when its module loads, so whatever forgets the page forgets every store that page has loaded, and
 * a store added later is forgotten with them without anybody having to remember it.
 *
 * A sign-out forgets it too (lib/auth/mutations.ts): much of it is the person's own (their words, a
 * run built for them), and the next person signed in on the tab must find none of it.
 *
 * The tests use it (app/tests/preload.ts): every test of a file runs in one page, and is meant to
 * start as a page just loaded. Without it a fold one test opened was still open in the next, which
 * drew a stored conversation's steps opened, but only when the nightly shuffled run put that test
 * after one that opened it.
 */

const forgetters = new Set<() => void>();

/** A store this page keeps in memory, and how it is forgotten. */
export function keptByThePage(forget: () => void): void {
  forgetters.add(forget);
}

/** Forget everything the page keeps in memory, as a reload would. */
export function forgetThePage(): void {
  for (const forget of forgetters) forget();
}
