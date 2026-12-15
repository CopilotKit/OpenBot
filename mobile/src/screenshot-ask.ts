/**
 * The picture a Bot's screen shows while its live stream is down (app/computer.tsx): what it is asked as, and how the
 * answer is drawn.
 */
import type {
  ComputerFrame,
  GetComputerScreenshotParams,
} from "./api/generated/model";

/** The fallback picture's quality: sharp enough to read, a fraction of a PNG's size. */
export const SCREENSHOT_QUALITY = 70;
/** The widest fallback picture asked for, however wide the phone. */
export const SCREENSHOT_MAX_WIDTH = 1920;
/** The narrowest the API takes. */
const SCREENSHOT_MIN_WIDTH = 64;

/**
 * What the fallback picture is asked as: a JPEG no wider than the phone draws it, in the phone's own pixels (its width
 * in points times its pixel ratio). An OpenBot that doesn't know these answers the full PNG, as before, and says no
 * `mediaType`.
 */
export function screenshotAsk(
  windowWidth: number,
  pixelRatio: number,
): GetComputerScreenshotParams {
  return {
    format: "jpeg",
    quality: SCREENSHOT_QUALITY,
    maxWidth: Math.min(
      SCREENSHOT_MAX_WIDTH,
      Math.max(SCREENSHOT_MIN_WIDTH, Math.round(windowWidth * pixelRatio)),
    ),
  };
}

/** The answer as an image address: in the type it says it is, or a PNG from an OpenBot that doesn't say. */
export function frameUri(frame: Pick<ComputerFrame, "base64" | "mediaType">) {
  return `data:${frame.mediaType ?? "image/png"};base64,${frame.base64}`;
}
