import { clearToSend, pageEra } from "@/lib/page-person";

/**
 * THE ONE WAY A BOT'S RUN IS STARTED, AS THE PERSON WHO ASKED FOR IT.
 *
 * A run goes to the runtime with the SDK's own request, not through lib/client.ts, and it carries the
 * person's words. So it waits, as every request the client sends does, while a renewal is finding
 * out whose the new session is, and it is not started once the page is another person's than the
 * one who asked (lib/page-person.ts). Then it throws a `NotSentError`, and the words stay in the box.
 *
 * `askedIn`: the page's era when the person asked for the turn (`turnAsked`), noted before anything
 * the turn waits on. app/tests/runs-start-one-way.test.ts holds every run to this function.
 */
export async function startRun<Input, Result>(
  copilotkit: { runAgent(input: Input): Promise<Result> },
  input: Input,
  askedIn: number,
): Promise<Result> {
  await clearToSend(askedIn);
  return copilotkit.runAgent(input);
}

/** The page's era as a turn is asked for: pass it to {@link startRun}. */
export function turnAsked(): number {
  return pageEra();
}
