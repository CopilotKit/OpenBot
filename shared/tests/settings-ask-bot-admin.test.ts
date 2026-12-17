import { expect, test } from "bun:test";
import { approvalPhrase } from "../tool-name";

/**
 * Bot Admin: changing a Bot's INSTRUCTIONS.md or a skill (`edit_bot_determined_file`) and which
 * models people can use with it (`set_bot_models`) say what they do, by the Bot's name, on the
 * app's card, in Slack and on the phone alike: never the tool's own name. Found in the browser check
 * (16 Dec 2026): the approval card read "Edit bot determined file on OpenBot settings".
 */
const asks = (
  tool: string,
  args: Record<string, unknown>,
  change?: Record<string, unknown>,
) =>
  approvalPhrase({
    toolRef: `openbot-settings/${tool}`,
    scope: "openbot-settings",
    args,
    ...(change ? { target: { change } } : {}),
  });

test("a Bot's instructions, skills and allowed models are asked about in words, by the Bot's name", () => {
  const file = (args: Record<string, unknown>, before?: unknown) =>
    asks(
      "edit_bot_determined_file",
      { bot: "Deal Desk", ...args },
      before === undefined ? undefined : { before },
    );
  expect(file({ action: "write", path: "INSTRUCTIONS.md" })).toBe(
    "change Deal Desk's instructions",
  );
  expect(
    file(
      { action: "write", path: "skills/pipeline-review/SKILL.md" },
      { path: "skills/pipeline-review/SKILL.md", text: null },
    ),
  ).toBe("add a skill to Deal Desk");
  expect(
    file(
      { action: "write", path: "skills/redline/template.md" },
      { path: "skills/redline/template.md", text: null },
    ),
  ).toBe("add a file to Deal Desk's skill redline");
  expect(
    file(
      { action: "write", path: "skills/redline/SKILL.md" },
      { path: "skills/redline/SKILL.md", text: "old" },
    ),
  ).toBe("change Deal Desk's skill redline");
  expect(file({ action: "delete", path: "skills/redline/msa.pdf" })).toBe(
    "delete a file from Deal Desk's skills",
  );
  // The preview's Bot wins over the name the call gave.
  expect(
    asks(
      "set_bot_models",
      { bot: "deal", allowed: "some" },
      { bot: { id: "b1", name: "Deal Desk" } },
    ),
  ).toBe("choose which models people can use with Deal Desk");
  for (const tool of ["edit_bot_determined_file", "set_bot_models"])
    expect(asks(tool, {})).not.toMatch(/OpenBot settings|_/);
});
