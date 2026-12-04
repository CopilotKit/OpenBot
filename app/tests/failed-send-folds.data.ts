import {
  SEND_FILE_CONTENTS_TOOL,
  SEND_FILE_TOOL,
} from "@openbot/shared/send-file";

/**
 * The turn that found it, in the history store's own dialect: a Bot asked for a picture drew one
 * with code, sent it twice before it was a file in the workspace, wrote it and sent it. Shared by
 * failed-send-folds.test.tsx and failed-send-browser.fixture.tsx.
 */

export const KITE_FILE = {
  attachmentId: "5b8e0c2a-7d41-4f3e-9a6b-1c2d3e4f5a6b",
  name: "purple_kite.png",
  mimeType: "image/png",
  sizeBytes: 125_952,
  url: "/api/attachments/5b8e0c2a-7d41-4f3e-9a6b-1c2d3e4f5a6b",
};

const ASK =
  "Make me an image of a purple kite swooping in and holding out its ribbon tail like a hand.";
const DRAW = "python3 draw_kite.py";

let made = 0;
function step(name: string, args: unknown, answer?: unknown): unknown[] {
  made += 1;
  const id = `call_${made}`;
  return [
    {
      id: `a_${made}`,
      role: "assistant",
      content: null,
      toolCalls: [{ id, name, args }],
    },
    ...(answer === undefined
      ? []
      : [
          {
            id: `r_${made}`,
            role: "tool",
            toolCallId: id,
            content: JSON.stringify(answer),
          },
        ]),
  ];
}

/** The two misses, by the tool that made them, as the server answers each. */
function misses(tool: string): unknown[] {
  if (tool === SEND_FILE_CONTENTS_TOOL)
    return [
      ...step(
        tool,
        { name: "purple_kite.png", content: "not base64 at all" },
        {
          ok: false,
          refused: true,
          reason:
            "purple_kite.png couldn't be read as base64. Nothing was sent.",
        },
      ),
      ...step(
        tool,
        { name: "purple_kite.png", content: "<svg/>", encoding: "text" },
        {
          ok: false,
          refused: true,
          reason:
            'purple_kite.png isn\'t a text file. Send its bytes in base64, with encoding "base64". Nothing was sent.',
        },
      ),
    ];
  return [
    ...step(
      tool,
      { path: "out/purple_kite.png" },
      {
        ok: false,
        reason:
          "There's no file at out/purple_kite.png in the workspace. Nothing was sent.",
      },
    ),
    ...step(
      tool,
      { path: "/app/out/purple_kite.png" },
      {
        ok: false,
        refused: true,
        reason:
          "/app/out/purple_kite.png isn't a file in the workspace. Nothing was sent.",
      },
    ),
  ];
}

export function kiteTurn({
  tool = SEND_FILE_TOOL,
  onlyTheMiss = false,
}: {
  tool?: string;
  onlyTheMiss?: boolean;
} = {}): unknown[] {
  made = 0;
  const ask = { id: "u1", role: "user", content: ASK };
  if (onlyTheMiss)
    return [
      ask,
      ...(misses(tool).slice(0, 2) as unknown[]),
      {
        id: "said",
        role: "assistant",
        content: "I couldn't find the file to send.",
      },
    ];
  return [
    ask,
    {
      id: "intro",
      role: "assistant",
      content: "I'll draw this myself as an illustration.",
    },
    ...step(
      "computer_read_file",
      { path: "notes.md" },
      { ok: true, path: "notes.md", contents: "# Notes\n" },
    ),
    ...step(
      "computer_run_command",
      { command: DRAW },
      {
        ok: true,
        exitCode: 1,
        stdout: "",
        stderr: "ModuleNotFoundError: No module named 'cairo'",
      },
    ),
    ...misses(tool),
    ...step(
      "computer_run_command",
      { command: "pip install pycairo" },
      { ok: true, exitCode: 0, stdout: "Successfully installed pycairo" },
    ),
    ...step(
      "computer_run_command",
      { command: DRAW },
      { ok: true, exitCode: 0, stdout: "Saved out/purple_kite.png" },
    ),
    ...step(
      tool,
      tool === SEND_FILE_CONTENTS_TOOL
        ? {
            name: "purple_kite.png",
            content:
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk",
            encoding: "base64",
          }
        : { path: "out/purple_kite.png" },
      { ok: true, file: KITE_FILE },
    ),
    {
      id: "done",
      role: "assistant",
      content: "I've drawn the purple kite and sent it as purple_kite.png.",
    },
  ];
}

export const KITE_TURN = kiteTurn();
