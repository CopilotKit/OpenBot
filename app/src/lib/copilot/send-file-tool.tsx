import { useRenderTool } from "@copilotkit/react-core/v2";
import { outcomeForPerson } from "@openbot/shared/approval-outcomes";
import { SEND_FILE_CONTENTS_TOOL } from "@openbot/shared/send-file";
import { useContext } from "react";
import { z } from "zod";
import { SentFileCard } from "@/components/channels/sent-file-card";
import { ToolLine } from "@/components/channels/tool-line";
import { TurnInFlightContext } from "@/components/gallery/streaming";
import { readOutcome } from "@/lib/computers/activity";
import { sentFileOf } from "@/lib/computers/sent-file";

/**
 * How a Bot sending a file with its contents (`send_file`) reads in the conversation: the same file
 * card a file from the Bot's computer draws (`SentFileCard`), from the stored answer, so a reload
 * draws the same card.
 *
 * RENDER ONLY. `send_file` runs on the server for every Bot, built-in or connected over AG-UI, which
 * checks the bytes as it checks an upload, stores them as a file of the conversation and answers with
 * it. Nothing here registers a tool or decides anything.
 *
 * NEVER THE CONTENTS. The arguments carry the whole file while they stream; the line names the file
 * and nothing else.
 */
const parameters = z.object({
  name: z.string().optional(),
  content: z.string().optional(),
  encoding: z.string().optional(),
});

/** One call, as its card or its line. A component, so it can read whether its turn is running. */
export function SendFileCall({
  name,
  result,
}: {
  name?: string;
  result?: unknown;
}) {
  const turnRunning = useContext(TurnInFlightContext);
  const outcome = readOutcome(result);
  const sent = sentFileOf(outcome);
  if (sent) return <SentFileCard file={sent} />;
  const answered = outcome !== null;
  const refused = outcome?.refused === true;
  const failed = answered && outcome?.ok === false && !refused;
  const reason = outcomeForPerson(String(outcome?.reason ?? ""));
  return (
    <ToolLine
      attempted="Send a file"
      // The server's sentence already names the file ("notes.exe can't be sent. ..."), so the line
      // leads with it rather than saying the name twice in a narrow column.
      detail={
        refused || failed
          ? name && !reason.includes(name)
            ? [name, reason].filter(Boolean).join(" · ")
            : reason || name
          : name
      }
      failed={failed}
      // Not "Sent a file, didn't work": nothing arrived, so the line says so.
      failedLabel="Didn't send a file"
      // No answer, and the turn it belongs to is over: none is coming.
      interrupted={!answered && !turnRunning}
      label={answered ? "Sent a file" : "Sending a file"}
      refused={refused}
      running={!answered && turnRunning}
    />
  );
}

export function SendFileTool() {
  useRenderTool({
    name: SEND_FILE_CONTENTS_TOOL,
    parameters,
    render: ({ parameters: given, result }) => (
      <SendFileCall name={nameSoFar(given)} result={result} />
    ),
  });
  return null;
}

/**
 * The file's name from the call's arguments, once it is whole text. While they stream they are
 * anything (see `argumentsSoFar` in generate-image-tool.tsx), and the contents are never read here.
 */
export function nameSoFar(given: unknown): string | undefined {
  if (!given || typeof given !== "object" || Array.isArray(given))
    return undefined;
  const { name } = given as Record<string, unknown>;
  if (typeof name !== "string" || !name.trim()) return undefined;
  return name.trim().split(/[\\/]/).pop() || undefined;
}
