/**
 * Ends the process with `code` once everything written to stdout and stderr has been taken.
 *
 * `process.exit()` drops what a pipe has not taken yet: past its first 64 KB, a write to a pipe waits
 * for the reader (nodejs.org/api/process.html, "process.exit([code])" and "A note on process I/O").
 * scripts/guards-on-tip.ts wrote a failed batch's output and exited, so the end could be lost, with
 * the test that failed and bun's closing counts, and scripts/flaky-tests.ts read a run that had
 * stopped short: a failure of a test set aside then failed the check (28 Dec 2026).
 *
 * The streams are ended, not written to once more: in Bun 1.4.4 the callback of an empty write, and
 * `writableLength`, answer before the pipe has taken the writes ahead of them.
 */
export async function exitWritten(code: number): Promise<never> {
  // Set first, so a process that runs out of work before a stream answers still ends with it.
  process.exitCode = code;
  await Promise.all(
    [process.stdout, process.stderr].map(
      (stream) =>
        new Promise<void>((taken) => {
          // A reader that has gone takes nothing more.
          stream.once("error", () => taken());
          stream.end(() => taken());
        }),
    ),
  );
  process.exit(code);
}
