import { useRenderTool } from "@copilotkit/react-core/v2";
import {
  GENERATE_IMAGE_TOOL,
  IMAGE_ASPECTS,
  type ImageAspect,
  parseGenerateImageResult,
} from "@openbot/shared/generate-image";
import { useContext } from "react";
import { z } from "zod";
import { GeneratedImageCard } from "@/components/channels/generated-image-card";
import { TurnInFlightContext } from "@/components/gallery/streaming";
import { readOutcome } from "@/lib/computers/activity";

/**
 * How a Bot making a picture reads in the conversation: the picture card (`GeneratedImageCard`).
 *
 * RENDER ONLY. `generate_image` runs on the server for every Bot, built-in or connected over AG-UI,
 * which stores the picture as a file of the conversation and answers with it. Nothing here registers
 * a tool or decides anything; the card is drawn from the call's arguments while it runs and from its
 * stored answer once there is one, so a reload draws the same card.
 */
const parameters = z.object({
  prompt: z.string().optional(),
  aspect: z.enum(["square", "portrait", "landscape"]).optional(),
  editOf: z.string().optional(),
  model: z.string().optional(),
});

/** One call, as its card. A component, so it can read whether its turn is still running. */
export function GenerateImageCall({
  prompt,
  aspect,
  result,
}: {
  prompt?: string;
  aspect?: ImageAspect;
  result?: unknown;
}) {
  const turnRunning = useContext(TurnInFlightContext);
  const parsed = result === undefined ? null : parseGenerateImageResult(result);
  /*
   * An answer that is not this tool's: the runtime closing a call its run ended under, in its own
   * words (`readOutcome` reads those). A stand-in that says the answer is still on its way
   * (`readOutcome` gives null) is no answer yet.
   */
  const outcome = parsed ? null : readOutcome(result);
  const answered = parsed !== null || outcome !== null;
  const closedWith = outcome
    ? (typeof outcome.reason === "string" && outcome.reason.trim()) ||
      "The answer couldn't be read."
    : undefined;
  return (
    <GeneratedImageCard
      aspect={aspect}
      closedWith={closedWith}
      prompt={prompt}
      result={parsed}
      // No answer, and the turn it belongs to is over: none is coming.
      stopped={!answered && !turnRunning}
    />
  );
}

export function GenerateImageTool() {
  useRenderTool({
    name: GENERATE_IMAGE_TOOL,
    parameters,
    render: ({ parameters: given, result }) => {
      const { prompt, aspect } = argumentsSoFar(given);
      return (
        <GenerateImageCall aspect={aspect} prompt={prompt} result={result} />
      );
    },
  });
  return null;
}

/**
 * What a call's arguments say so far, taking only what is already whole and of the right kind.
 *
 * WHILE THEY STREAM THEY ARE ANYTHING. The SDK hands the card whatever has arrived, unchecked: no
 * object yet, a string or a list before the object starts, `"aspect":"squ"` halfway through a word.
 * Read as they came, a half-written aspect named no shape and the card threw on every chunk until
 * the word was whole (found by the end-to-end test). So a prompt is only text, and an aspect only
 * one of the three it can be; anything else is not known yet, and the card is square until it is.
 */
export function argumentsSoFar(given: unknown): {
  prompt?: string;
  aspect?: ImageAspect;
} {
  if (!given || typeof given !== "object" || Array.isArray(given)) return {};
  const { prompt, aspect } = given as Record<string, unknown>;
  return {
    ...(typeof prompt === "string" ? { prompt } : {}),
    ...(IMAGE_ASPECTS.includes(aspect as ImageAspect)
      ? { aspect: aspect as ImageAspect }
      : {}),
  };
}
