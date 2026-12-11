/**
 * A Bot making a picture in the conversation.
 *
 * `generate_image` is a tool the server holds and answers, offered to every Bot the same way (built-in
 * Bots through the runtime, connected AG-UI Bots in `RunAgentInput.tools`) and only while the
 * organization can reach an image model (`ModelCatalogue.imageModels` in the API spec). The server
 * calls the model, keeps the bytes as returned, and stores the picture as an attachment of the
 * conversation, as `computer_send_file` stores a file (send-file.ts). The answer carries the stored
 * picture, and the conversation draws it as a card any member can open, from the stored answer alone,
 * so a reopened conversation shows the same card.
 *
 * The name, the description, the arguments and the answer are the server's too: change them together.
 */
import { z } from "zod";
import { attachmentUrl } from "./attachments";

export const GENERATE_IMAGE_TOOL = "generate_image";

export const GENERATE_IMAGE_TOOL_DESCRIPTION =
  "Make a picture and show it to the person in this conversation, where everyone in it can open it full screen and download it. Use this whenever they ask you to draw, design, illustrate or make an image: a logo, an icon, an illustration, a poster, a photo-like scene. Each call makes one picture; to give them several, call it once for each. Describe the picture fully in prompt: the subject, the style, the colours, the composition, and any words it should show, spelled exactly. Set aspect to square (the default), portrait or landscape. To change a picture, an earlier one you made or one the person attached, pass its attachmentId as editOf and describe the change in prompt; the earlier picture stays in the conversation. Leave model out and OpenBot picks one; pass model only when the person names one, such as GPT Image 2 or Nano Banana. The picture already shows as a card, so don't paste its url or describe it back at length. To save or send the picture with an app, such as a Drive upload or an email attachment, pass its attachmentId where that app's action takes a file: its url opens only inside OpenBot, so no app or website can fetch it. If the answer is not ok, tell the person plainly what its message says, with the link to fix it when it gives one, and never say you made a picture you didn't. After a refusal, don't send the same prompt again unless they change it.";

/** The picture's shape. Square unless the call says otherwise. */
export type ImageAspect = "square" | "portrait" | "landscape";

export const IMAGE_ASPECTS: readonly ImageAspect[] = [
  "square",
  "portrait",
  "landscape",
];

/** What a Bot sends. */
export interface GenerateImageArgs {
  prompt: string;
  /** Square when absent. */
  aspect?: ImageAspect;
  /** The attachmentId of an earlier picture, or of an image the person attached, to change. */
  editOf?: string;
  /** An `ImageModelOption` id or label, only when the person asked for one by name. */
  model?: string;
}

/** The stored picture, in the same form `computer_send_file` answers a stored file. */
export interface GeneratedImage {
  attachmentId: string;
  /** The file's name, from the prompt, which Download saves it as. */
  name: string;
  /** The type the server found in the bytes, which it serves the picture as. */
  mimeType: string;
  sizeBytes: number;
  /** The stored form every message uses, `/api/attachments/<id>` (attachments.ts `attachmentUrl`). */
  url: string;
  width?: number;
  height?: number;
}

/**
 * Why no picture was made.
 *
 * - `no_image_model`: nothing the organization can reach makes pictures.
 * - `unknown_model`: the person named a model the organization can't reach.
 * - `refused`: the provider refused the prompt.
 * - `needs_verification`: the provider asks the organization to verify itself first (`fixUrl`).
 * - `limit_reached`: the account has made as many pictures as its plan allows for now (`resetsAt`
 *   when the provider says when that ends, `fixUrl` for the plan's upgrade page).
 * - `too_large`: the picture is bigger than OpenBot stores.
 * - `failed`: anything else.
 */
export type GenerateImageFailure =
  | "no_image_model"
  | "unknown_model"
  | "refused"
  | "needs_verification"
  | "limit_reached"
  | "too_large"
  | "failed";

export const GENERATE_IMAGE_FAILURES: readonly GenerateImageFailure[] = [
  "no_image_model",
  "unknown_model",
  "refused",
  "needs_verification",
  "limit_reached",
  "too_large",
  "failed",
];

/** What the tool answers. */
export type GenerateImageResult =
  | {
      ok: true;
      image: GeneratedImage;
      /** The model that made it, which the card names. */
      model: { id: string; label: string; vendor: string };
      prompt: string;
      /**
       * The other image models the person could ask for by name. Only on the person's first picture,
       * and only when there are any: absent otherwise.
       */
      otherModels?: { id: string; label: string }[];
    }
  | {
      ok: false;
      reason: GenerateImageFailure;
      /** What the person reads, in plain words. */
      message: string;
      /** Where to fix it, such as the provider's verification page or the plan's upgrade page. */
      fixUrl?: string;
      /**
       * When the limit ends, as an ISO 8601 date and time. Only with `limit_reached`, and only when
       * the provider says.
       */
      resetsAt?: string;
    };

const generatedImage = z.object({
  attachmentId: z.string().min(1),
  name: z.string().min(1),
  mimeType: z.string().min(1),
  sizeBytes: z.number().nonnegative(),
  // The stored form only: a card never loads a picture from anywhere else.
  url: z.string().startsWith(attachmentUrl("")),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

const made = z.object({
  ok: z.literal(true),
  image: generatedImage,
  model: z.object({
    id: z.string().min(1),
    label: z.string().min(1),
    vendor: z.string(),
  }),
  prompt: z.string(),
  otherModels: z
    .array(z.object({ id: z.string().min(1), label: z.string().min(1) }))
    .optional(),
});

const notMade = z.object({
  ok: z.literal(false),
  // A reason this app doesn't know yet, from a newer server, reads as `failed`: its message still says what happened.
  reason: z
    .string()
    .transform(
      (reason): GenerateImageFailure =>
        (GENERATE_IMAGE_FAILURES as readonly string[]).includes(reason)
          ? (reason as GenerateImageFailure)
          : "failed",
    ),
  message: z.string().min(1),
  // Only a web address is a link a card may open; anything else is dropped, the message kept.
  fixUrl: z.unknown().optional(),
  // Only a real time, and only with limit_reached; anything else is dropped, the message kept.
  resetsAt: z.unknown().optional(),
});

const isoDateTime = z.iso.datetime({ offset: true });

function resetTime(reason: GenerateImageFailure, value: unknown) {
  if (reason !== "limit_reached") return undefined;
  return isoDateTime.safeParse(value).success ? (value as string) : undefined;
}

function webAddress(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:"
      ? value
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The answer a `generate_image` call carries, or null when it carries none this app can draw (still
 * running, malformed, or not this tool's). Takes the answer as stored, an object or its JSON text.
 */
export function parseGenerateImageResult(
  value: unknown,
): GenerateImageResult | null {
  let answer = value;
  if (typeof answer === "string") {
    try {
      answer = JSON.parse(answer);
    } catch {
      return null;
    }
  }
  const ok = made.safeParse(answer);
  if (ok.success) {
    const { otherModels, ...rest } = ok.data;
    return otherModels && otherModels.length > 0
      ? { ...rest, otherModels }
      : rest;
  }
  const failed = notMade.safeParse(answer);
  if (failed.success) {
    const { fixUrl, resetsAt, ...rest } = failed.data;
    const link = webAddress(fixUrl);
    const resets = resetTime(rest.reason, resetsAt);
    return {
      ...rest,
      ...(link ? { fixUrl: link } : {}),
      ...(resets ? { resetsAt: resets } : {}),
    };
  }
  return null;
}
