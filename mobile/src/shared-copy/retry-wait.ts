/**
 * Written by scripts/generate-mobile-shared.ts from shared/retry-wait.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * EVERY RETRY WAITS A RANDOM TIME: the one way the web app, OpenBot Mobile (a word-for-word copy,
 * scripts/generate-mobile-shared.ts), OpenBot Desktop's window and our scripts draw a wait before they
 * try again.
 *
 * A wait that doubles on a fixed beat (1, 2, 4 s), or steps through a fixed table, sends every open
 * page and phone back to the server in the same second after the same outage: the server comes back
 * up to a crowd. Drawn at random, they come back spread over the wait. As the leaders do: the AWS
 * Builders' Library's "full jitter" draws each wait anywhere up to the doubling ceiling
 * (aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter); gRPC spreads each
 * reconnect by a fifth either way (github.com/grpc/grpc/blob/master/doc/connection-backoff.md); the
 * Anthropic and OpenAI SDKs scale each wait by a random 0.75 to 1.
 *
 * Each caller keeps its own first wait, doubling, cap and number of tries; only the wait inside that
 * ceiling is drawn, so no wait is ever longer than it was. A wait the server asked for (Retry-After) is kept as it is: it is the server's own
 * spreading. `random` is a draw in [0, 1), passed in by tests so a wait is the same every run.
 *
 * Imports nothing, so OpenBot Mobile's copy is this file word for word.
 */

/**
 * Full jitter: anywhere from nothing up to `ceilingMs`, the wait that spreads a crowd the most. For a
 * retry after a failure, where trying again at once is fine for the one that draws it.
 */
export function fullJitter(
  ceilingMs: number,
  random: number = Math.random(),
): number {
  return Math.round(ceilingMs * random);
}

/**
 * Equal jitter: half of `ceilingMs`, and anywhere up to the other half at random. For a wait where
 * none at all would be wrong: asking again for what the server said it is still busy with, or a poll
 * that must not run as fast as the server answers.
 */
export function equalJitter(
  ceilingMs: number,
  random: number = Math.random(),
): number {
  return Math.round(ceilingMs / 2 + (ceilingMs / 2) * random);
}

/**
 * A poll's wait, spread: between three quarters of `everyMs` and all of it, as the Anthropic and
 * OpenAI SDKs scale each wait. For a read asked again and again on a pace, where drawing lower would
 * ask the server much more often than the pace says: pages that opened together, or reconnected
 * after the same deploy, drift apart rather than ask on the same beat for as long as they are open.
 */
export function pollJitter(
  everyMs: number,
  random: number = Math.random(),
): number {
  return Math.round(everyMs * (0.75 + 0.25 * random));
}
