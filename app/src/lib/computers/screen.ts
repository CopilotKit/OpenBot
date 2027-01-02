import {
  getComputerPageFrame,
  getComputerScreenshot,
  wakeComputer,
} from "@/lib/api/generated/computers/computers";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { isComputerRefusal } from "./access";
import type { ComputerState } from "./queries";
import { settledRefusal } from "./refusal";

/**
 * One frame of a Bot's screen.
 *
 * Not a cached read. Frames are polled while somebody is watching and are stale the moment after
 * they arrive, so holding one in a query cache would mean serving a picture of a screen that has
 * since moved.
 */
export type Screenshot = {
  base64: string;
  width: number;
  height: number;
  capturedAt: string;
  /** `about:blank` when the browser has not been sent anywhere yet. Absent on older computers. */
  url?: string;
};

/**
 * What a screenshot request can come back with.
 *
 * `notReady` is not an error. The server answers it for a computer that is asleep or starting, and
 * does so without waking it; a computer in either state is behaving normally, so the caller draws it
 * calmly and keeps polling. `error` is a screenshot that was attempted and failed.
 */
export type ScreenshotRead = {
  frame?: Screenshot;
  error?: string;
  /** What the failed read threw, beside `error`: how long before it is asked again (`failure-wait.ts`). */
  thrown?: unknown;
  /** `failed` carries why it can't start (`reasonCode`) and whether starting it again may work (`recoverable`). */
  notReady?: {
    state: ComputerState;
    reason?: string;
    reasonCode?: string;
    recoverable?: boolean;
  };
  /**
   * This person may not see the Bot's computer (lib/computers/access.ts). Not a computer on its way up, and not
   * a failure that may pass: asking again gets the same answer, so the caller stops asking and says so.
   */
  refused?: true;
};

const COMPUTER_STATES: readonly ComputerState[] = [
  "absent",
  "starting",
  "ready",
  "unreachable",
  "failed",
];

/**
 * Read the current frame.
 *
 * Fails closed, and says why: the screen going unavailable is something the person watching needs
 * told, and it is not a reason to tear down the panel they are watching it in. The caller decides
 * whether to keep polling.
 */
export async function readScreenshot(
  computerId: string,
): Promise<ScreenshotRead> {
  const unavailable = "The screen is not available right now.";
  try {
    const body: unknown = await getComputerScreenshot(
      organizationId(),
      computerId,
      undefined,
      { fallback: unavailable },
    );
    const notReady = notReadyOf(body);
    if (notReady) return { notReady };
    return parseScreenshot(body);
  } catch (error) {
    if (isComputerRefusal(error)) return { refused: true };
    /*
     * A computer that can't start, answered as a refusal rather than a "not ready" body: the same news, so the same
     * answer. Not a screenshot that failed and may work in a second.
     */
    if (error instanceof ClientError && error.code === "COMPUTER_CANT_START") {
      const problem = error.body ?? {};
      return {
        notReady: {
          state: "failed",
          reason: error.message,
          ...(typeof problem.reasonCode === "string"
            ? { reasonCode: problem.reasonCode }
            : {}),
          recoverable: problem.recoverable === true,
        },
      };
    }
    // The server's own sentence when it said why; otherwise the screen is simply not there.
    return {
      error: error instanceof ClientError ? error.message : unavailable,
      thrown: error,
    };
  }
}

/**
 * Start the Bot's computer, which a person pressed for: Turn on on one that is off, Try again on one
 * that can't be reached or can't start.
 *
 * The reads above never start one, and nor does opening a screen: a conversation makes them too, and a
 * computer that started for every look would never stay off. Only a press calls this. The server
 * answers at once with the computer's state (`starting` for one it has just started) and does not
 * wait for it to come up.
 *
 * Fails closed: no state when the server could not be asked or has no such route, and the screen then
 * says the computer is off, which it is. A refusal asking again can't change (`settledRefusal`: the
 * organization is at its computer limit, say) comes back as `refused`, so the screen says why the
 * computer stays off instead of promising it starts with the Bot's next action.
 */
export async function startComputer(
  computerId: string,
): Promise<{ state: ComputerState | null; refused?: ClientError }> {
  try {
    const body: { state?: unknown } = await wakeComputer(
      organizationId(),
      computerId,
      { "Idempotency-Key": idempotencyKey() },
    );
    return {
      state: COMPUTER_STATES.includes(body?.state as ComputerState)
        ? (body?.state as ComputerState)
        : null,
    };
  } catch (error) {
    const refused = settledRefusal(error);
    return refused ? { state: null, refused } : { state: null };
  }
}

/** The server's "not ready yet" answer, or nothing when the body is something else. */
function notReadyOf(body: unknown): ScreenshotRead["notReady"] {
  if (!body || typeof body !== "object" || Array.isArray(body)) return;
  const { ready, state, reason, reasonCode, recoverable } = body as {
    ready?: unknown;
    state?: unknown;
    reason?: unknown;
    reasonCode?: unknown;
    recoverable?: unknown;
  };
  if (ready !== false) return;
  if (!COMPUTER_STATES.includes(state as ComputerState)) return;
  return {
    state: state as ComputerState,
    ...(typeof reason === "string" ? { reason } : {}),
    ...(typeof reasonCode === "string" ? { reasonCode } : {}),
    ...(typeof recoverable === "boolean" ? { recoverable } : {}),
  };
}

function parseScreenshot(body: unknown): {
  frame?: Screenshot;
  error?: string;
} {
  const unavailable = "The screen is not available right now.";
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: unavailable };
  }
  const frame = (body as { frame?: unknown }).frame ?? body;
  if (!frame || typeof frame !== "object" || Array.isArray(frame)) {
    return { error: unavailable };
  }
  const { base64, width, height } = frame as {
    base64?: unknown;
    width?: unknown;
    height?: unknown;
  };
  // A mistyped frame used to reach `atob` in the viewer and throw there. Refused here instead.
  if (
    typeof base64 !== "string" ||
    !base64 ||
    typeof width !== "number" ||
    !Number.isFinite(width) ||
    width <= 0 ||
    typeof height !== "number" ||
    !Number.isFinite(height) ||
    height <= 0
  ) {
    return { error: unavailable };
  }
  return { frame: frame as Screenshot };
}

/** The frame a page was showing when a Bot opened it. */
export type PageFrame = { url: string; title: string | null; frame: string };

/**
 * What this turn had on screen when it opened its page, or nothing if it was never kept.
 *
 * Nothing here writes. The frame is taken on the server at the moment the navigation succeeds, which
 * is the only moment the screen is certainly showing the page that was asked for. Capturing it here
 * instead meant capturing it after the turn, from a computer other conversations are also driving,
 * and filing whatever it happened to show.
 */
export async function readPageFrame(
  computerId: string,
  toolCallId: string,
): Promise<PageFrame | null> {
  try {
    const body: unknown = await getComputerPageFrame(
      organizationId(),
      computerId,
      toolCallId,
    );
    if (!body || typeof body !== "object" || Array.isArray(body)) return null;
    const frame = (body as { frame?: unknown }).frame;
    if (!frame || typeof frame !== "object" || Array.isArray(frame)) {
      return null;
    }
    const { frame: image } = frame as { frame?: unknown };
    if (typeof image !== "string" || !image) return null;
    return frame as PageFrame;
  } catch {
    // A missing picture is a smaller sentence, not a broken conversation.
    return null;
  }
}
