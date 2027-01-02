/**
 * The line the phone draws for what started a turn nobody typed, held to the web app's (`TurnOriginLine` in
 * app/src/components/channels/chat-transcript.tsx), and the Bot a task's line says it was sent from, held to the web
 * app's rule for who sent it (app/src/lib/tasks/opened-by.ts).
 *
 * The web app's words are written inside its component, so they are read from its source: every fixed word the phone
 * says must be there, and the way a goal's trigger is said must be the same function on both.
 *
 * Where the phone differs from the web app today, the case is `test.failing`: the web app is the reference.
 */
import { describe, expect, test } from "bun:test";
import { helperSender } from "../../app/src/lib/tasks/opened-by";
import type { TurnOrigin } from "../src/api/generated/model";
import { originLine, sentFrom } from "../src/turn-origin-line";

const transcript = await Bun.file(
  new URL(
    "../../app/src/components/channels/chat-transcript.tsx",
    import.meta.url,
  ),
).text();
const phoneSource = await Bun.file(
  new URL("../src/turn-origin-line.ts", import.meta.url),
).text();

/** A function's whole text, from its declaration to the closing brace at the start of a line. */
function functionText(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf("\n}\n", start);
  return start < 0 || end < 0 ? "" : source.slice(start, end + 2);
}

const origin = (value: Record<string, unknown>) => value as TurnOrigin;

describe("what started a turn", () => {
  const cases: { origin: TurnOrigin; words: string[] }[] = [
    {
      origin: origin({ kind: "item", title: "Flight prices fell" }),
      words: ["You asked it to work on"],
    },
    {
      origin: origin({ kind: "routine", instruction: "Check the inbox." }),
      words: ["Routine ran."],
    },
    {
      origin: origin({ kind: "task", title: "Book the hotel" }),
      words: ["Handed off from your conversation"],
    },
    {
      origin: origin({ kind: "handoff", from: "Research", task: "Sum it up" }),
      words: ["asked for this on your behalf"],
    },
    {
      origin: origin({ kind: "follow-up", reason: "No reply yet." }),
      words: ["Follow-up ran."],
    },
    {
      origin: origin({
        kind: "goal",
        instruction: "Keep the board tidy.",
        trigger: "gmail/new_email",
      }),
      words: ["Worked on a goal.", "Trigger: "],
    },
    {
      origin: origin({ kind: "passed-on", message: "Please chase it." }),
      words: ["Passed on from your conversation"],
    },
    {
      origin: origin({ kind: "carried-on", why: "app-ready", app: "Gmail" }),
      words: [
        " is ready for this Bot.",
        "The task carries on from the step that needed it.",
      ],
    },
    {
      origin: origin({ kind: "carried-on", why: "handed-back" }),
      words: [
        "You handed the Bot's browser back.",
        "The task carries on from the page as it is now.",
      ],
    },
    {
      origin: origin({ kind: "carried-on", why: "declined" }),
      words: [
        "You chose not to take over the Bot's browser.",
        "The task carries on without it.",
      ],
    },
    {
      origin: origin({ kind: "carried-on", why: "typed-secret" }),
      words: [
        "You typed what it asked for into the page.",
        "The task carries on from the page as it is now.",
      ],
    },
  ];

  for (const { origin: start, words } of cases)
    test(`${start.kind}${"why" in start ? ` (${start.why})` : ""}: the phone's words are the web app's`, () => {
      const line = originLine(start);
      expect(line).not.toBeNull();
      const said =
        line?.kind === "chip" ? `${line.label} ${line.text}` : line?.text;
      for (const word of words) {
        expect(said).toContain(word);
        expect(transcript).toContain(word);
      }
    });

  test("a goal's trigger is said the same way on both", () => {
    const web = functionText(transcript, "describeTrigger");
    expect(web).not.toBe("");
    expect(functionText(phoneSource, "describeTrigger")).toBe(web);
  });

  // Known difference: the web is the reference; see the phonecopies report
  test.failing("an app ready, with no app named, is said as the web app says it", () => {
    const line = originLine(origin({ kind: "carried-on", why: "app-ready" }));
    expect(line?.kind === "event" ? line.text : null).toContain(
      "The connector is ready for this Bot.",
    );
  });
});

describe("which Bot sent a task", () => {
  const bots = [
    { id: "research", name: "Research" },
    { id: "writer", name: "Writer" },
  ];
  test("the Bot the web app says sent it, and where it goes back to", () => {
    for (const task of [
      { botId: "research", originConversationId: "c1" },
      { botId: "writer", originConversationId: null },
    ]) {
      const sender = helperSender({ agentId: task.botId });
      const name = bots.find((bot) => bot.id === sender)?.name;
      expect(sentFrom(task, bots)).toEqual({
        label: `Sent from ${name}`,
        conversationId: task.originConversationId,
      });
    }
    expect(sentFrom(undefined, bots).label).toBe("Sent from your Bot");
  });
});
