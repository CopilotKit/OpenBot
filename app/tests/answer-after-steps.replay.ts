import type { Message } from "@ag-ui/core";

/**
 * A turn that ends on steps, after its answer, as a reload or a replay has it: the calls, their
 * stored answers, and what the Bot said between them.
 *
 * Found in dogfooding: asked to total three receipts with a skill's script, a Bot read the skill,
 * looked for the script, wrote the total and that the script wasn't there, then ran two more
 * commands, said it would look for the script again and read the skill once more. The turn ended
 * there, on a step, with no words after it. The model can't be made to end a turn that way on
 * demand, so this is the turn as it was stored, replayed.
 */

export const ASK =
  "Use my receipt-totaler skill to total these receipts: 12.50, 7.25, 3.10. Run its script and show me exactly what the script printed.";

export const ANSWER_LEAD = "Total: 22.85";
export const ANSWER = `**${ANSWER_LEAD}** (12.50 + 7.25 + 3.10).\n\nThe skill's script wasn't available in the workspace, so I couldn't run it or show its output. I calculated the total separately.`;
export const ON_THE_WAY =
  "I'll run the receipt-totaler script with your three amounts.";
export const LAST_WORDS =
  "I'll look for the script and run it with your amounts.";

type Call = { id: string; name: string; args: unknown; result: string };

const ran = (stdout: string, exitCode = 0, stderr = "") =>
  JSON.stringify({ ok: true, exitCode, stdout, stderr });

const SKILL =
  "# receipt-totaler\n\nTotals a list of amounts. Run `python3 scripts/total.py <amounts>`.";

/** One step: what the Bot said with it (maybe nothing), its calls, and their answers. */
function step(index: number, said: string, calls: Call[]): Message[] {
  return [
    {
      id: `bot-${index}`,
      role: "assistant",
      content: said,
      toolCalls: calls.map(({ id, name, args }) => ({
        id,
        type: "function" as const,
        function: { name, arguments: JSON.stringify(args) },
      })),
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

export const TURN: Message[] = [
  { id: "ask", role: "user", content: ASK },
  ...step(1, "", [
    {
      id: "skill-1",
      name: "read_skill",
      args: { name: "receipt-totaler" },
      result: SKILL,
    },
  ]),
  ...step(2, ON_THE_WAY, [
    {
      id: "list-1",
      name: "computer_list_files",
      args: { path: "." },
      result: JSON.stringify({ ok: true, entries: [] }),
    },
    {
      id: "look-1",
      name: "search_tools",
      args: { query: "receipt totaler script" },
      result: "",
    },
    {
      id: "run-1",
      name: "computer_run_command",
      args: { command: "python3 scripts/total.py 12.50 7.25 3.10" },
      result: ran(
        "",
        2,
        "python3: can't open file 'scripts/total.py': [Errno 2] No such file or directory",
      ),
    },
    {
      id: "run-2",
      name: "computer_run_command",
      args: {
        command:
          "find /workspace -type f \\( -name total.py -o -name total.sh \\) -print 2>/dev/null",
      },
      result: ran(""),
    },
  ]),
  ...step(3, ANSWER, [
    {
      id: "run-3",
      name: "computer_run_command",
      args: { command: "pwd; env | grep -iE 'skill|workspace|home'" },
      result: ran("/workspace\nHOME=/root"),
    },
    {
      id: "run-4",
      name: "computer_run_command",
      args: {
        command:
          "find / -type f \\( -name total.py -o -name total.sh \\) -print 2>/dev/null | head -100",
      },
      result: ran(""),
    },
  ]),
  ...step(4, LAST_WORDS, [
    {
      id: "skill-2",
      name: "read_skill",
      args: { name: "receipt-totaler" },
      result: SKILL,
    },
  ]),
];
