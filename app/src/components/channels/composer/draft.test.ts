import { describe, expect, test } from "bun:test";
import type { Attachment } from "@copilotkit/react-core/v2";
import { chip, type Segment, text } from "prompt-area/helpers";
import {
  applyCommandChips,
  type CommandOption,
  canSendDraft,
  enforceSingleAgent,
  toDraft,
  wordsToSegments,
} from "./draft";

function agent(id: string, name: string) {
  return chip({ trigger: "@", value: id, displayText: name });
}

function command(id: string, name: string) {
  return chip({ trigger: "/", value: id, displayText: name });
}

function attachment(status: Attachment["status"]): Attachment {
  return {
    id: status,
    type: "image",
    source: { type: "url", value: "https://example.com/a.png" },
    status,
  };
}

describe("toDraft", () => {
  test("flattens chips back into the plain text sent to the runtime", () => {
    const draft = toDraft([
      agent("knowledge", "Knowledge"),
      text(" what changed last week?"),
    ]);

    expect(draft.text).toBe("@Knowledge what changed last week?");
    expect(draft.agentId).toBe("knowledge");
    expect(draft.isEmpty).toBe(false);
  });

  /*
   * Seen on staging, 31 Dec: picking "@General Assistant" put a space after the chip, the person typed
   * their own, and the group read "@General Assistant  plan the whole offsite".
   */
  test("one space after a picked name, however many the person typed, and none before punctuation", () => {
    expect(
      toDraft([
        agent("general", "General Assistant"),
        text("  plan the whole offsite, day by day"),
      ]).text,
    ).toBe("@General Assistant plan the whole offsite, day by day");
    expect(
      toDraft([agent("sales", "Sales"), text(" , can you check?")]).text,
    ).toBe("@Sales, can you check?");
    expect(
      toDraft([
        text("Ask "),
        agent("sales", "Sales"),
        text(" and "),
        agent("ops", "Operations"),
        text("   now.  Thanks"),
      ]).text,
    ).toBe("Ask @Sales and @Operations now.  Thanks");
  });

  test("in the new design a picked Bot goes by its id, a person by name, and both come back as chips", () => {
    const segments = [
      text("Ask "),
      agent("bot-sales-mine", "Sales"),
      text(" and "),
      chip({ trigger: "@", value: "person:u1", displayText: "Ines" }),
      text(" now"),
    ];
    const sent = toDraft(segments, [], { botTags: true }).text;
    expect(sent).toBe(
      "Ask [@Sales](openbot://bot/bot-sales-mine) and @Ines now",
    );
    // Today's design sends the name, as it always has.
    expect(toDraft(segments).text).toBe("Ask @Sales and @Ines now");
    // A failed send puts the Bot's chip back, still naming the Bot picked.
    expect(wordsToSegments(sent)).toEqual([
      text("Ask "),
      agent("bot-sales-mine", "Sales"),
      text(" and @Ines now"),
    ]);
    expect(wordsToSegments("plain words")).toEqual([text("plain words")]);
  });

  test("reports no agent when the message does not address one", () => {
    expect(toDraft([text("hello")]).agentId).toBeNull();
  });

  test("collects command chips in the order they were typed", () => {
    const draft = toDraft([
      command("search", "search"),
      text(" "),
      command("summarize", "summarize"),
    ]);

    expect(draft.commandIds).toEqual(["search", "summarize"]);
  });

  test("a skill chip shows its name but sends its command", () => {
    const draft = toDraft([
      command("standup", "Standup notes"),
      text(" for the design team"),
    ]);

    expect(draft.text).toBe("/standup for the design team");
    expect(draft.commandIds).toEqual(["standup"]);
  });

  test("treats whitespace-only content as empty", () => {
    expect(toDraft([text("   ")]).isEmpty).toBe(true);
    expect(toDraft([]).isEmpty).toBe(true);
  });

  test("defaults attachments to empty when called with one argument", () => {
    expect(toDraft([text("hello")]).attachments).toEqual([]);
  });
});

describe("canSendDraft", () => {
  test("holds while an attachment is still uploading", () => {
    const draft = toDraft([text("hi")], [attachment("uploading")]);
    expect(canSendDraft(draft)).toBe(false);
  });

  test("releases once every attachment is ready", () => {
    const draft = toDraft([text("hi")], [attachment("ready")]);
    expect(canSendDraft(draft)).toBe(true);
  });

  test("allows a ready attachment alone, with no text typed", () => {
    const draft = toDraft([], [attachment("ready")]);
    expect(canSendDraft(draft)).toBe(true);
  });

  test("blocks an empty draft with no attachments", () => {
    const draft = toDraft([]);
    expect(canSendDraft(draft)).toBe(false);
  });
});

describe("enforceSingleAgent", () => {
  test("keeps the most recent mention when a second agent is added", () => {
    const segments: Segment[] = [
      agent("knowledge", "Knowledge"),
      text(" and "),
      agent("computer", "Computer"),
      text(" check this"),
    ];

    const result = enforceSingleAgent(segments);

    expect(toDraft(result).agentId).toBe("computer");
    expect(toDraft(result).text).toBe("and @Computer check this");
  });

  test("returns the same array when there is nothing to collapse", () => {
    const segments: Segment[] = [agent("knowledge", "Knowledge"), text(" hi")];
    expect(enforceSingleAgent(segments)).toBe(segments);
  });
});

describe("applyCommandChips", () => {
  const commands: CommandOption[] = [
    { id: "search", name: "search", kind: "chip" },
    {
      id: "summarize",
      name: "summarize",
      kind: "prompt",
      prompt: "Summarize this channel.",
    },
    { id: "clear", name: "clear", kind: "action" },
  ];

  test("expands a prompt command into editable text", () => {
    const { segments, actions } = applyCommandChips(
      [command("summarize", "summarize")],
      commands,
    );

    expect(toDraft(segments).text).toBe("Summarize this channel.");
    expect(toDraft(segments).commandIds).toEqual([]);
    expect(actions).toHaveLength(0);
  });

  test("removes an action command and defers its side effect", () => {
    let ran = false;
    const { segments, actions } = applyCommandChips(
      [command("clear", "clear")],
      commands.map((entry) =>
        entry.id === "clear" ? { ...entry, run: () => (ran = true) } : entry,
      ),
    );

    expect(toDraft(segments).isEmpty).toBe(true);
    expect(actions).toHaveLength(1);
    expect(ran).toBe(false);

    for (const action of actions) {
      action();
    }
    expect(ran).toBe(true);
  });

  test("leaves chip commands alone and returns the same array", () => {
    const segments: Segment[] = [
      command("search", "search"),
      text(" invoices"),
    ];
    const result = applyCommandChips(segments, commands);

    expect(result.segments).toBe(segments);
    expect(result.actions).toHaveLength(0);
  });

  test("keeps a chip for a command that is no longer registered", () => {
    const { segments } = applyCommandChips([command("search", "search")], []);
    expect(toDraft(segments).commandIds).toEqual(["search"]);
  });
});

describe("several Bots named in one message", () => {
  test("every Bot chip is listed, in the order written, each once", () => {
    const draft = toDraft([
      agent("grace", "Grace"),
      text(" "),
      agent("ada", "Ada"),
      text(" and "),
      agent("grace", "Grace"),
      text(" compare notes"),
    ]);
    expect(draft.agentIds).toEqual(["grace", "ada"]);
  });

  test("a message with no chip names nobody, even when its text has a Bot's name", () => {
    expect(toDraft([text("@Ada what do you think")]).agentIds).toEqual([]);
  });

  test("where several may be named, every chip is kept", () => {
    const segments = [agent("grace", "Grace"), text(" "), agent("ada", "Ada")];
    expect(enforceSingleAgent(segments, { several: true })).toEqual(segments);
    expect(
      enforceSingleAgent(segments).filter((segment) => segment.type === "chip"),
    ).toHaveLength(1);
  });
});
