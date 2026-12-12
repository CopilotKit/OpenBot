import type { Message } from "@ag-ui/core";
import { frameBrief } from "@openbot/shared/orchestration";

/**
 * A turn that answers, takes one more step, and ends on a short correction, as a reload has it.
 *
 * Found in the parity runs (EA PX-01, 12 Dec 2026): asked how to keep a password manager safe against
 * quantum attacks, with sources, a Bot searched, wrote its whole answer, read one source again, and
 * ended with a one-paragraph "Correction: …". The conversation took the correction for the answer and
 * folded the whole answer into "Worked through 12 steps", so the person saw only the correction.
 *
 * And EB PX-01, the same day: the correction linked BSI's guidance at an address holding
 * `?__blob=publicationFile`, and the finished reply was drawn ending on a stray "__", where the
 * renderer's repair of half-written markdown took that `__` for an unclosed bold and closed it.
 */

export const ASK =
  "What should I do to make the passwords in my password manager safe against quantum attacks? Use sources from the last 12 months and link each one.";

export const ANSWER_LEAD = "Short answer: your vault is already in good shape";
export const ANSWER = `${ANSWER_LEAD}. Use a long, unique master password, turn on multi-factor authentication, and keep your apps up to date.\n\n1. **Use a long master password.** NIST's post-quantum guidance keeps symmetric encryption with long keys safe.\n2. **Turn on MFA.**\n3. **Update your apps and browsers.**`;
/** The correction's first words, drawn as one run of text. */
export const CORRECTION =
  "Correction: The complete LastPass source is “Embracing Post-Quantum Security,” December 4, 2026.";
/** Its last words, a link whose address holds `__`, as EB PX-01's did. */
export const CORRECTION_LINK = "BSI’s January 23, 2026 guidance";
const CORRECTION_WORDS = `${CORRECTION} The technical advice comes from [${CORRECTION_LINK}](https://www.bsi.bund.de/SharedDocs/Downloads/EN/BSI/Publications/TechGuidelines/TG02102/BSI-TR-02102-1.pdf?__blob=publicationFile).`;

type Call = { id: string; name: string; args: unknown; result: string };

/** One step: what the Bot said with it (maybe nothing), its calls, and their answers. */
function step(index: number, said: string, calls: Call[]): Message[] {
  return [
    {
      id: `bot-${index}`,
      role: "assistant",
      content: said,
      ...(calls.length > 0
        ? {
            toolCalls: calls.map(({ id, name, args }) => ({
              id,
              type: "function" as const,
              function: { name, arguments: JSON.stringify(args) },
            })),
          }
        : {}),
    },
    ...calls.map(
      ({ id, result }): Message => ({
        id: `result-${id}`,
        role: "tool",
        toolCallId: id,
        content: result,
      }),
    ),
  ];
}

const page = (title: string) =>
  JSON.stringify({
    title,
    text: `${title}. ${"Post-quantum guidance. ".repeat(20)}`,
  });

export const TURN: Message[] = [
  { id: "ask", role: "user", content: ASK },
  ...step(1, "", [
    {
      id: "search-1",
      name: "web_search",
      args: { query: "post-quantum password manager 2026" },
      result: JSON.stringify({
        results: [{ title: "NIST PQC", url: "https://csrc.nist.gov/pqc" }],
      }),
    },
    {
      id: "search-2",
      name: "web_search",
      args: { query: "LastPass post-quantum" },
      result: JSON.stringify({
        results: [{ title: "LastPass", url: "https://blog.lastpass.com/pq" }],
      }),
    },
  ]),
  ...step(2, ANSWER, [
    {
      id: "fetch-1",
      name: "web_fetch",
      args: { url: "https://blog.lastpass.com/pq" },
      result: page("Embracing Post-Quantum Security"),
    },
  ]),
  ...step(3, CORRECTION_WORDS, []),
];

/** The same turn in a task's thread, which opens with the Bot's brief: the same rule holds there. */
export const TASK_TURN: Message[] = [
  { id: "ask", role: "user", content: frameBrief(ASK) },
  ...TURN.slice(1),
];
