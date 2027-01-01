/**
 * Written by scripts/generate-mobile-shared.ts from shared/sign-in-wait.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * WAITING FOR SOMEBODY TO APPROVE A SIGN-IN: the one way the web app and OpenBot Mobile (a word-for-word
 * copy, scripts/generate-mobile-shared.ts) read where a sign-in to an AI provider stands until it is over.
 *
 * The person is on the provider's page, often on another device, for minutes. A read that gets no
 * answer in that time (the connection dropped, the server restarting) says nothing about their
 * approval, so it never ends the sign-in: it is read again, less often each time, as RFC 8628 section
 * 3.5 has a client do. The sign-in ends when the server says it did, when the server refuses the
 * read, or after a quarter of an hour without one answer.
 */

/** The longest wait between two reads that got no answer, in seconds, unless the server asked for longer. */
const MOST_BETWEEN_SECONDS = 30;
/** How long reads may go without one answer before the sign-in is given up, in seconds. */
const MOST_UNANSWERED_SECONDS = 15 * 60;

const OVER = new Set(["approved", "failed", "expired"]);

/**
 * Read a sign-in until it is over: its last status, or null once nobody waits for it any more.
 * Throws a read's own error when it can't pass, or when reads have gone unanswered for too long.
 */
export async function readUntilOver<
  Status extends { status: string; interval: number },
>(options: {
  /** Seconds before the first read, as the sign-in's start answered. */
  interval: number;
  read: () => Promise<Status>;
  wait: (seconds: number) => Promise<unknown>;
  /** Whether the person still waits here: false once they left or started another. */
  wanted: () => boolean;
  /** Whether a read that failed may succeed sent again: no answer, a 5xx, a 429. Never a refusal. */
  mayPass: (error: unknown) => boolean;
  /** A draw in [0, 1), passed in by tests so a wait is the same every run. */
  random?: () => number;
}): Promise<Status | null> {
  const { read, wait, wanted, mayPass, random = Math.random } = options;
  let interval = options.interval;
  let unanswered = 0;
  for (;;) {
    await wait(interval);
    if (!wanted()) return null;
    let status: Status;
    try {
      status = await read();
    } catch (error) {
      if (!wanted()) return null;
      unanswered += interval;
      if (!mayPass(error) || unanswered >= MOST_UNANSWERED_SECONDS) throw error;
      // Twice as long, and up to a fifth more at random, so screens cut off together don't all
      // come back together. Never sooner than the server asked for.
      interval = Math.max(
        interval,
        Math.min(MOST_BETWEEN_SECONDS, interval * 2 * (1 + 0.2 * random())),
      );
      continue;
    }
    if (!wanted()) return null;
    if (OVER.has(status.status)) return status;
    unanswered = 0;
    interval = status.interval;
  }
}
