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

export const DECK_FILE = {
  attachmentId: "ee539643-73a5-464d-b7a1-eb74cbb0c727",
  name: "Board update U18.pptx",
  mimeType:
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  sizeBytes: 184_374,
  url: "/api/attachments/ee539643-73a5-464d-b7a1-eb74cbb0c727",
};

export const DECK_MISSING =
  "There's no file at work/Board update U18.pptx in the workspace. Nothing was sent.";

/**
 * The turn of a staging run (task PX-18) that found a miss standing on its own, with the arguments
 * and answers it stored: asked to copy a deck and add five images, the Bot built the deck with its
 * commands, said so, asked to send it from the top of its workspace, was told there was no file
 * there, and sent it from the folder its shell was in two seconds later. Its words sit between its
 * commands and the miss, so the miss has no work beside it to fold into. `mended: false` is the same
 * turn with no second send: the deck never arrived.
 */
export function deckTurn({
  mended = true,
}: {
  mended?: boolean;
} = {}): unknown[] {
  made = 0;
  return [
    {
      id: "u1",
      role: "user",
      content:
        "Make a copy of my Board update deck called Board update U18 and add the five images, one per slide.",
    },
    ...step(
      "computer_run_command",
      { command: "pwd; ls -la; find / -name orig.pptx 2>/dev/null | head" },
      {
        ok: true,
        exitCode: 0,
        stdout:
          "/workspace/computers/agent_8549eb89/dt/work\norig.pptx\n/workspace/computers/agent_8549eb89/dt/work/orig.pptx\n",
        stderr: "",
      },
    ),
    ...step(
      "computer_run_command",
      { command: "python3 add_slides.py" },
      {
        ok: true,
        exitCode: 0,
        stdout:
          "PX-18-slide-image-1.png 1600 900\nPX-18-slide-image-2.png 1600 900\n8\n",
        stderr: "",
      },
    ),
    {
      id: "built",
      role: "assistant",
      content:
        "The 8-slide copy is built (your 3 original slides plus images 1–5, one per slide). Next I'll upload it to the same Drive folder as a Google Slides deck.",
    },
    ...step(
      SEND_FILE_TOOL,
      { path: "work/Board update U18.pptx" },
      { ok: false, reason: DECK_MISSING },
    ),
    ...(mended
      ? step(
          SEND_FILE_TOOL,
          { path: "dt/work/Board update U18.pptx" },
          { ok: true, file: DECK_FILE },
        )
      : []),
    {
      id: "done",
      role: "assistant",
      content: mended
        ? "Done. **Board update U18** has your three original slides and then images 1 to 5, one per slide."
        : "I couldn't send the deck.",
    },
  ];
}
