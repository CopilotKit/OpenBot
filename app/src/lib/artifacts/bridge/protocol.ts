import { z } from "zod";
import {
  BRIDGE_PROTOCOL,
  BRIDGE_TAG,
  LIMITS,
  MESSAGE_VERSION,
  safeTokenValue,
  THEME_TOKENS,
  type ThemeToken,
} from "./wire";

export {
  BRIDGE_PROTOCOL,
  BRIDGE_TAG,
  LIMITS,
  MESSAGE_VERSION,
  safeTokenValue,
  THEME_TOKENS,
  type ThemeToken,
};

/*
 * THE ARTIFACT BRIDGE, VERSION 1: every message between OpenBot and an artifact's page.
 *
 * The page is untrusted code in `<iframe sandbox="allow-scripts">` with an opaque origin. The host
 * hands it one end of a MessageChannel, once, on the frame's first load, and from then on the two
 * talk only on that port. The host never reads a window `message` event, so a frame or a window
 * that is not this page has nothing to post to; and every message on the port is checked here
 * before anything acts on it. A message that fails is dropped and counted, never shown.
 */

const version = z.literal(MESSAGE_VERSION);
const name = z.string().min(1).max(LIMITS.name);

/** The one message the host posts to the frame's window, with the page's port. */
export const connectMessage = z.strictObject({
  openbot: z.literal(BRIDGE_TAG),
  type: z.literal("connect"),
  protocol: z.literal(BRIDGE_PROTOCOL),
  v: version,
});
export type ConnectMessage = z.infer<typeof connectMessage>;

/** The page's runtime is listening, and speaks `protocol`. */
export const readyMessage = z.strictObject({
  v: version,
  type: z.literal("ready"),
  protocol: z.literal(BRIDGE_PROTOCOL),
});

/** How tall the page's content is, in CSS pixels. */
export const resizeMessage = z.strictObject({
  v: version,
  type: z.literal("resize"),
  height: z.number().finite().min(0).max(LIMITS.height),
});

/** An error the page's code threw, or a promise it left rejected. */
export const errorMessage = z.strictObject({
  v: version,
  type: z.literal("error"),
  message: z.string().max(LIMITS.message),
  stack: z.string().max(LIMITS.stack).optional(),
});

/** The person followed a link out of the page. The host opens it, if it is a web address. */
export const openLinkMessage = z.strictObject({
  v: version,
  type: z.literal("openLink"),
  url: z.string().min(1).max(LIMITS.url),
});

/** The page asks the host to run one of its capabilities. Answered by a `result` of the same id. */
export const callMessage = z.strictObject({
  v: version,
  type: z.literal("call"),
  id: name,
  capability: name,
  method: name,
  args: z.unknown(),
});

/** The page no longer wants the answer to a call it made: the host stops it (a model's stream). */
export const cancelMessage = z.strictObject({
  v: version,
  type: z.literal("cancel"),
  id: name,
});

/** Everything a page may send on its port. */
export const pageMessage = z.discriminatedUnion("type", [
  readyMessage,
  resizeMessage,
  errorMessage,
  openLinkMessage,
  callMessage,
  cancelMessage,
]);
export type PageMessage = z.infer<typeof pageMessage>;
export type CallMessage = z.infer<typeof callMessage>;

const themeTokens = z.partialRecord(
  z.enum(THEME_TOKENS),
  z.string().refine(safeTokenValue),
);

/** OpenBot's look, for the page to follow: light or dark, and the tokens' values. */
export const themeMessage = z.strictObject({
  v: version,
  type: z.literal("theme"),
  mode: z.enum(["light", "dark"]),
  tokens: themeTokens,
});
export type ThemeMessage = z.infer<typeof themeMessage>;
export type Theme = Pick<ThemeMessage, "mode" | "tokens">;

/**
 * Why a call failed. Grows: a page treats a code it doesn't know as `failed`. A capability may name
 * its own: `denied` (the person said no), `conflict` (a document changed since it was read),
 * `cancelled` (the page stopped it).
 */
export type CallErrorCode =
  | "unavailable"
  | "invalid"
  | "failed"
  | "denied"
  | "conflict"
  | "cancelled";

/** The answer to a `call`. */
export const resultMessage = z.discriminatedUnion("ok", [
  z.strictObject({
    v: version,
    type: z.literal("result"),
    id: name,
    ok: z.literal(true),
    value: z.unknown(),
  }),
  z.strictObject({
    v: version,
    type: z.literal("result"),
    id: name,
    ok: z.literal(false),
    error: z.strictObject({
      code: z.string().max(LIMITS.name),
      message: z.string().max(LIMITS.message),
    }),
  }),
]);
export type ResultMessage = z.infer<typeof resultMessage>;

/**
 * One piece of a call's answer before its `result`, for a capability that streams (the model's
 * answer): the page hands each to the call's `onChunk`.
 */
export const chunkMessage = z.strictObject({
  v: version,
  type: z.literal("chunk"),
  id: name,
  chunk: z.unknown(),
});
export type ChunkMessage = z.infer<typeof chunkMessage>;

/**
 * Something a capability tells the page without being asked: another viewer wrote a shared
 * document (`storage`, `shared-changed`). The page hands it to whoever listens with `openbot.on`.
 */
export const eventMessage = z.strictObject({
  v: version,
  type: z.literal("event"),
  capability: name,
  event: name,
  data: z.unknown(),
});
export type EventMessage = z.infer<typeof eventMessage>;

/** Everything a host may send on the port. */
export type HostMessage =
  | ThemeMessage
  | ResultMessage
  | ChunkMessage
  | EventMessage;

/** The `connect` message, as the host posts it. */
export function connect(): ConnectMessage {
  return {
    openbot: BRIDGE_TAG,
    type: "connect",
    protocol: BRIDGE_PROTOCOL,
    v: MESSAGE_VERSION,
  };
}
