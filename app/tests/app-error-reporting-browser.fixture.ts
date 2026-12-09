import "@/lib/trusted-types";
import { installAppErrorReporting } from "@/lib/error-reporting";

/**
 * The app's error reporting in a real page, for app-error-reporting-browser.test.ts to bundle.
 * The Trusted Types policies first, as `main.tsx` makes them, then the reporting, then what the
 * page's `?case=` asks for, each thrown from this file (OpenBot's own code) once the page has
 * loaded, the way an error nobody caught reaches the window.
 *
 * - `frame`: errors made in a same-origin frame, which are not this window's `Error`: the frame's
 *   TypeError thrown at the window, and the frame's RangeError a promise was rejected with that
 *   nobody handled.
 * - `cloudflare`: on a page Cloudflare wrote its script into (the test serves it), OpenBot's own
 *   Trusted Types refusals, in this window and in a frame (the frame's own native TypeError, the
 *   same kind of error as Cloudflare's), then one last error that says the page is done.
 */

installAppErrorReporting();

type FrameWindow = Window & {
  TypeError: TypeErrorConstructor;
  RangeError: RangeErrorConstructor;
};

/** A hidden frame with no address of its own, as Cloudflare makes: on the page's origin. */
function sameOriginFrame(): FrameWindow {
  const frame = document.createElement("iframe");
  frame.style.visibility = "hidden";
  document.body.append(frame);
  const inside = frame.contentWindow;
  if (!inside) throw new Error("the frame has no window");
  return inside as FrameWindow;
}

/** Each in a task of its own, so each reaches the window as an error nobody caught. */
function throwInTurn(steps: (() => void)[]) {
  for (const step of steps) setTimeout(step, 0);
}

const which = new URLSearchParams(window.location.search).get("case");

window.addEventListener("load", () => {
  if (which === "frame") {
    const inside = sameOriginFrame();
    throwInTurn([
      () => {
        throw new inside.TypeError("a frame's error thrown at the window");
      },
      () => {
        void Promise.reject(
          new inside.RangeError("a frame's error nobody handled"),
        );
      },
    ]);
  }
  if (which === "cloudflare") {
    const inside = sameOriginFrame();
    throwInTurn([
      // A script's text from a string: OpenBot's `default` policy refuses it.
      () => {
        document.createElement("script").text = "window.ran = true";
      },
      // Markup into a frame of OpenBot's own, which has the page's rule but not its policies.
      () => {
        inside.document.createElement("div").innerHTML = "<b>drawn</b>";
      },
      () => {
        throw new Error("the page is done");
      },
    ]);
  }
});
