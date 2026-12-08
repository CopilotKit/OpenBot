import type { Recognition } from "@/lib/browser/narration";
import {
  isResult,
  STOPPED_MID_PHRASE,
  speechEvent,
} from "./browser-narration.fixture";

/**
 * SAFARI'S SPEECH RECOGNITION ON AN IPHONE OR IPAD RUNNING iOS 27, as WebKit bug 321436 records it
 * (https://bugs.webkit.org/show_bug.cgi?id=321436, open, read 2026-12-06). Not imagined: each
 * behaviour below is one the bug's reporters logged on real devices, in Safari tabs and in Home Screen
 * web apps.
 *
 * - The first dictation after Safari (or the Home Screen app) is opened works: it hears, and sends
 *   its words as any recognizer does (here, the words of the recorded Chrome run, which has the same
 *   result shape).
 * - Once a dictation has been cut by `stop()` or `abort()`, every later recognizer, a new instance
 *   or the same one, is deaf (comments 3, 7, 9, 10): `start()` fires `start` and `audiostart` within
 *   a few tens of milliseconds and the microphone indicator comes on, then nothing. No `soundstart`,
 *   no `speechstart`, no `result`, no `error`, no `end`, for as long as it is left (20 s in comment 9).
 * - `stop()` on a deaf recognizer fires `error` "aborted" ("No speech detected") and then `end`
 *   (comment 3, iOS 27.2). In the report that opened the bug neither fires: `silent` gives that.
 * - Reloading the page does not clear it (comments 7, 10). Only killing Safari, or a minute or two
 *   with no dictation, does. A page here is one Safari run: the state lasts as long as the page.
 *
 * `recognitions` lists every recognizer made, with whether it is still running, so a test can see
 * that nothing is left listening.
 */
export function installIosSafari(options: { silent?: boolean } = {}) {
  const recognitions: IosRecognition[] = [];
  const stopAt =
    STOPPED_MID_PHRASE.find((event) => event.type === "stop")?.at ?? 0;
  const before = STOPPED_MID_PHRASE.filter(isResult).filter(
    (event) => event.at < stopAt,
  );
  const after = STOPPED_MID_PHRASE.filter(isResult).filter(
    (event) => event.at > stopAt,
  );
  /** A dictation has been cut: from now on every recognizer is deaf. */
  let cut = false;

  class IosRecognition implements Recognition {
    lang = "";
    continuous = false;
    interimResults = false;
    maxAlternatives = 1;
    onstart: Recognition["onstart"] = null;
    onresult: Recognition["onresult"] = null;
    onerror: Recognition["onerror"] = null;
    onend: Recognition["onend"] = null;
    /** started and not yet ended. */
    running = false;
    deaf = false;
    #timer: ReturnType<typeof setTimeout> | undefined;
    #heard = false;
    constructor() {
      recognitions.push(this);
    }
    start() {
      if (this.running)
        throw new DOMException(
          "Recognition is already started",
          "InvalidStateError",
        );
      this.running = true;
      this.deaf = cut;
      if (this.deaf) {
        // Microphone on, `start` and `audiostart` in a few tens of milliseconds, then nothing.
        this.#timer = setTimeout(() => this.onstart?.(), 30);
        return;
      }
      this.#timer = setTimeout(() => {
        this.onstart?.();
        for (const event of before) this.onresult?.(speechEvent(event));
        this.#heard = true;
      }, 50);
    }
    stop() {
      if (!this.running) return;
      clearTimeout(this.#timer);
      cut = true;
      if (this.deaf) {
        if (options.silent) return;
        queueMicrotask(() => {
          this.onerror?.({ error: "aborted" });
          this.#end();
        });
        return;
      }
      queueMicrotask(() => {
        if (this.#heard)
          for (const event of after) this.onresult?.(speechEvent(event));
        this.#end();
      });
    }
    abort() {
      if (!this.running) return;
      clearTimeout(this.#timer);
      cut = true;
      if (this.deaf && options.silent) return;
      queueMicrotask(() => {
        this.onerror?.({ error: "aborted" });
        this.#end();
      });
    }
    #end() {
      this.running = false;
      this.onend?.();
    }
  }
  const speech = globalThis as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };
  // Both names, so the browser running the test (Chromium has its own unprefixed one) is Safari here.
  speech.SpeechRecognition = speech.webkitSpeechRecognition = IosRecognition;
  return recognitions;
}
