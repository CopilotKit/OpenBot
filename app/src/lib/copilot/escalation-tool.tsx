import { useRenderTool } from "@copilotkit/react-core/v2";
import { z } from "zod";
import {
  askStoppedByYou,
  STOPPED_ASK_SENTENCE,
  useCutOffWord,
} from "@/components/channels/cut-off-word";
import { ToolLine } from "@/components/channels/tool-line";
import { GalleryMarkdown } from "@/components/gallery/markdown";
import { FileRequestCard } from "@/components/requests/file-request";
import { NOT_ASKED, PUT_TO } from "@/lib/copilot/markers";
import { plainMarkdown } from "@/lib/plain-markdown";
import {
  asText,
  flaggedFailure,
  refusalOf,
  saidItWentAhead,
} from "@/lib/plugins/tool-result";

/**
 * How a Bot stopping to ask a person reads in the transcript.
 *
 * RENDER ONLY, for the same reason as the handoff beside it: `ask_person` runs on the server, where
 * the route and the audit row are. What this adds is that the choice is legible. A Bot which decided
 * it could not settle something on its own, and said so rather than guessing, has done the right
 * thing; drawn as a raw `ask_person` call with its arguments as JSON it reads as a malfunction.
 */
const parameters = z.object({
  question: z.string().optional(),
  why: z.string().optional(),
  /** The Bot needs a file only the person has: answered through the private picker. */
  file: z.boolean().optional(),
  parts: z
    .array(
      z.object({
        header: z.string().optional(),
        question: z.string().optional(),
        options: z.array(z.string()).optional(),
      }),
    )
    .optional(),
});

/**
 * Whether the question reached anybody.
 *
 * Decoded first, because a server-side tool's result arrives as a JSON-encoded string and a prefix
 * matched against the raw value never matches: that mistake drew every successful handoff as
 * Blocked. A route that could not reach a person is the case worth drawing differently, because the
 * Bot has stopped and nobody has been asked.
 */
function reached(result: unknown): boolean {
  return saidItWentAhead(result, PUT_TO);
}

/**
 * Whether the question was put to nobody because the Bot could settle it itself: a choice that is
 * easy to undo, or something its tools can find. The Bot then chooses and says which in its reply,
 * so the call is drawn as nothing at all. Drawn as "Asked you" and Blocked, it read as a question
 * the person had missed, about a choice they were never meant to make.
 */
export function settledInstead(result: unknown): boolean {
  if (result === undefined) return false;
  if (saidItWentAhead(result, NOT_ASKED)) return true;
  /*
   * As the server sent it until 2026-12-05, and as conversations from then keep it: every Bot's
   * question went through the one path connected Bots use, which marked anything but "Put to" a
   * refusal, so a settled question arrived as "Refused. Not asked: ...", wrapped as a failure by the
   * Claude Agent SDK harness. Drawn as "Asked you" and Blocked, it read as a question the platform
   * had stopped (PX-12 on staging).
   */
  const text = asText(result);
  const reason = refusalOf(flaggedFailure(text) ?? text);
  return reason?.startsWith(NOT_ASKED.trim()) ?? false;
}

export function EscalationTool() {
  useRenderTool({
    name: "ask_person",
    parameters,
    render: ({ parameters: given, result, status, toolCallId }) => (
      <AskPerson
        given={given}
        result={result}
        status={status}
        toolCallId={toolCallId}
      />
    ),
  });

  return null;
}

/** One `ask_person` call, as its line or its file card. */
function AskPerson({
  given,
  result,
  status,
  toolCallId,
}: {
  given: Partial<z.infer<typeof parameters>> | undefined;
  result: unknown;
  status: string;
  toolCallId: unknown;
}) {
  // A question the person's Stop ended unanswered reads Stopped, with nothing to answer.
  const cutOffWord = useCutOffWord();
  if (settledInstead(result)) return null;
  const running = status !== "complete" && result === undefined;
  const stopped =
    !running &&
    reached(result) &&
    askStoppedByYou("ask_person", result, cutOffWord);
  /*
   * A CALL FOR A FILE (`file: true`) draws its own card, from the request the server keeps for
   * it: waiting with Add a source, the file given, or answered without one. A call that reached
   * nobody stays the refused line below. One the person's Stop ended is the stopped line.
   */
  if (given?.file === true && !stopped && (running || reached(result)))
    return (
      <FileRequestCard
        question={given.question ?? ""}
        running={running}
        toolCallId={typeof toolCallId === "string" ? toolCallId : undefined}
      />
    );
  return (
    <ToolLine
      label="Asked you"
      // The line names the question in one line, in its plain words; it opens onto it in full.
      detail={plainMarkdown(given?.question) || undefined}
      running={running}
      refused={!running && !reached(result)}
      interrupted={stopped}
    >
      <div className="space-y-1 text-sm">
        {/* The Bot's own words, drawn as its reply is: line breaks, lists and bold kept. */}
        <GalleryMarkdown className="card-words">
          {given?.question}
        </GalleryMarkdown>
        {/*
         * Why it stopped, which is the half a person is owed. "I need a decision only you can
         * make" and "I could not find the answer" look the same from the outside and are not.
         */}
        <GalleryMarkdown className="card-words text-muted-foreground">
          {given?.why}
        </GalleryMarkdown>
        {/*
         * Numbered when there are several, so "the second one" means something. One decision
         * is just the question, and a list of one numbered "1." reads as if more were missing.
         */}
        {given?.parts?.length ? (
          <ol
            className={
              given.parts.length > 1
                ? "list-decimal space-y-0.5 pl-5"
                : "list-none"
            }
          >
            {given.parts.map((part, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the parts arrive as one list and never reorder
              <li key={index}>
                {part.header ? (
                  <span className="font-medium">{part.header}: </span>
                ) : null}
                {part.question}
                {part.options?.length ? (
                  <span className="text-muted-foreground">
                    {" "}
                    ({part.options.join(", ")})
                  </span>
                ) : null}
              </li>
            ))}
          </ol>
        ) : null}
        {stopped ? (
          <p className="text-muted-foreground">{STOPPED_ASK_SENTENCE}</p>
        ) : null}
      </div>
    </ToolLine>
  );
}
