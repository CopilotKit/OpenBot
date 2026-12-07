/*
 * DICTATION THAT TYPES AS YOU SPEAK, WHEN OPENBOT HAS NO TRANSCRIPTION PROVIDER.
 *
 * With a provider configured the composer records and sends the audio to the server
 * (`recording.ts`, `session.ts`), and that path still wins. Without one, the words come from speech
 * recognition the person's own computer or browser already has, and they stream into the message
 * box while the person talks:
 *
 * - In the OpenBot Desktop window: the desktop app's recognizer, on the device
 *   (desktop/src-tauri/src/speech.rs: Apple's Speech framework with on-device recognition required on
 *   macOS, the in-process SAPI recognizer on Windows), through the same bridge narration uses
 *   (@/lib/desktop/speech). The window's own Web Speech API is not used: WKWebView exposes it but it
 *   is unreliable there (WebKit bug 239816), and WebView2 does not run it.
 * - In a browser: its Web Speech API (`SpeechRecognition`, or `webkitSpeechRecognition`), where it
 *   has one. Where it has none (Firefox), there is no microphone button.
 *
 * Both are driven the same way, as a continuous recognition with interim results. Every result event
 * carries the whole list of phrases so far, so the transcript is rebuilt from the list each time:
 * Chrome folds a phrase's changing tail back into its head when it is final, and the desktop app
 * numbers each phrase as its own result, and rebuilding covers both.
 *
 * The person stops with the Stop button or Enter. The recognizer is asked to hand over its last words,
 * which keep landing in the box until it ends (a short wait at most), and nothing is sent. Send stops it
 * the same way, waits for those last words, then sends the message, in one press. Typing in the box
 * while listening also stops it, at once, and keeps everything on screen as it is.
 *
 * A dictation that ends with no words in it says so, and so does a recognizer that has heard nothing
 * for `HEARD_NOTHING_MS` or never ends after Stop: the microphone is never silently on. Each one is a
 * new recognizer, started only once the last one has ended (or `END_WAIT_MS` has passed). This is how
 * an iPhone or iPad shows WebKit bug 321436 (iOS 26 and 27): after the first dictation, Safari's
 * recognizers turn the microphone on and never send anything, until Safari is killed or left alone for
 * a minute or two. Reloading does not clear it; the one workaround its reporters found speaks a phrase
 * aloud before every dictation. So the sentence names the keyboard's own microphone, which still
 * works. ChatGPT and Claude record and transcribe on their servers instead, which is the `recording`
 * path here (recording.ts) when OpenBot has a transcription provider.
 */
import {
  type Recognition,
  type RecognitionConstructor,
  type RecognitionResultEvent,
  speechRecognition,
} from "@/lib/browser/narration";
import { desktopShell } from "@/lib/desktop/shell";
import { desktopRecognition } from "@/lib/desktop/speech";
import { type Deferred, deferred } from "@/lib/older-browsers";

/** Where the words come from, which decides what to say when something is refused. */
export type LivePlatform = "mac" | "windows" | "browser";

export type LiveSource = {
  Recognition: RecognitionConstructor;
  platform: LivePlatform;
};

/**
 * The recognizer live dictation uses here, or null where there is none and the microphone is hidden.
 * The desktop app recognises speech on macOS and Windows only.
 */
export function liveDictationSource(
  scope: object = globalThis,
): LiveSource | null {
  const shell = desktopShell();
  if (shell) {
    const agent = typeof navigator === "undefined" ? "" : navigator.userAgent;
    const platform = /Mac/.test(agent)
      ? "mac"
      : /Windows/.test(agent)
        ? "windows"
        : null;
    return platform
      ? { Recognition: desktopRecognition(shell), platform }
      : null;
  }
  const Recognition = speechRecognition(scope);
  return Recognition ? { Recognition, platform: "browser" } : null;
}

export type LiveState =
  | { phase: "idle" }
  /** The system is asking the person for the microphone and speech recognition. */
  | { phase: "preparing" }
  | { phase: "listening" }
  /** Stop was asked for; the recognizer's last words may still arrive. */
  | { phase: "stopping" }
  | { phase: "error"; error: string };

/** How long Stop waits for the recognizer's last words before letting it go. */
export const STOP_GRACE_MS = 2_000;
/**
 * How long a recognizer may listen without a single word before it is let go and the person told.
 * Chrome ends a silent recognition with `no-speech` after about as long by itself. Safari on iPhone
 * and iPad does not: once one dictation has run, later recognizers can start, turn the microphone on
 * and then never send a word, an error or an end (WebKit bug 321436, iOS 26 and 27).
 */
export const HEARD_NOTHING_MS = 8_000;
/** How long the next dictation waits for the last recognizer to end before it starts anyway. */
export const END_WAIT_MS = 1_000;

/** An iPhone or iPad, where every browser is Safari's WebKit. iPadOS says it is a Mac, with touch. */
export function appleTouchDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  );
}

/**
 * What to tell the person when a dictation ended without a single word. On an iPhone or iPad that is
 * most often WebKit bug 321436, which reloading the page does not clear: the keyboard's own
 * microphone still works, and waiting a minute or two clears it.
 */
export function nothingHeardProblem(
  platform: LivePlatform,
  touch = appleTouchDevice(),
): string {
  if (platform === "browser" && touch)
    return "Nothing was heard. After the first dictation, iPhone and iPad sometimes stop passing the microphone to web pages. Use the microphone on your keyboard, or wait a minute and try again.";
  return "Nothing was heard. Check your microphone, then try again.";
}
/** How often, and for how long, to ask again while the person answers the system's questions. */
const PERMISSION_POLL_MS = 500;
const PERMISSION_WAIT_MS = 120_000;

/** The most languages dictation asks the desktop app about before it gives up. */
export const MOST_LANGUAGES = 10;

/**
 * Regions besides a language's likely one where it is commonly dictated. A Mac whose recognizer has no
 * English (United Kingdom) on the device often has English (United States), and the person's
 * Dictation may have it turned on.
 */
const COMMON_REGIONS: Record<string, readonly string[]> = {
  en: ["US", "GB"],
  es: ["ES", "MX"],
  fr: ["FR", "CA"],
  pt: ["BR", "PT"],
  zh: ["CN", "TW"],
};

/** `tag` as a well-formed BCP 47 tag ("en_gb" is "en-GB"), or null when it is not one. */
function canonicalTag(tag: string): string | null {
  try {
    return Intl.getCanonicalLocales(tag.trim().replace(/_/g, "-"))[0] ?? null;
  } catch {
    return null;
  }
}

/**
 * The languages to dictate in, best first: the page's language, then each language the person
 * prefers, then for each of their base languages its likely region, its other common regions and
 * the bare language ("en-GB" brings "en-US" and "en"). No repeats, and never more than
 * `MOST_LANGUAGES`. The desktop app takes the first its recognizer has on the device.
 */
export function dictationLanguages(
  primary: string | undefined,
  preferred: readonly string[] = [],
): string[] {
  const asked = [primary ?? "", ...preferred]
    .map(canonicalTag)
    .filter((tag): tag is string => tag !== null);
  const bases = [
    ...new Set(asked.map((tag) => (tag.split("-")[0] ?? tag).toLowerCase())),
  ];
  const regional = bases.flatMap((base) => {
    let likely: string | undefined;
    try {
      likely = new Intl.Locale(base).maximize().region;
    } catch {
      likely = undefined;
    }
    const regions = [
      ...(likely ? [likely] : []),
      ...(COMMON_REGIONS[base] ?? []),
    ];
    return [...regions.map((region) => `${base}-${region}`), base];
  });
  const seen = new Set<string>();
  const languages: string[] = [];
  for (const tag of [...asked, ...regional]) {
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    languages.push(tag);
  }
  return (languages.length > 0 ? languages : ["en-US"]).slice(
    0,
    MOST_LANGUAGES,
  );
}

/**
 * A language as a person reads it: "English (United Kingdom)" for "en-GB", or the tag itself. Built
 * from the language's and the region's names, the same in every engine (WebKit's standard name for
 * en-GB is "English (UK)").
 */
export function languageName(tag: string): string {
  try {
    const locale = new Intl.Locale(tag);
    const language =
      new Intl.DisplayNames(["en"], { type: "language" }).of(locale.language) ??
      locale.language;
    const region = locale.region
      ? new Intl.DisplayNames(["en"], { type: "region" }).of(locale.region)
      : undefined;
    return region ? `${language} (${region})` : language;
  } catch {
    return tag;
  }
}

/** What to tell the person when nothing here can take dictation in `language`, and where to add it. */
export function languageProblem(
  platform: LivePlatform,
  language: string,
): string {
  const name = language ? languageName(language) : "your language";
  switch (platform) {
    case "mac":
      return `This Mac can't take dictation in ${name}. Turn on Dictation and add the language in System Settings, under Keyboard, then try again.`;
    case "windows":
      return `This computer can't take dictation in ${name}. Add the language in Settings, under Time & language > Speech, then try again.`;
    default:
      return `This browser can't take dictation in ${name}.`;
  }
}

/** The transcript so far: every phrase in order, final or not, joined by single spaces. */
export function transcriptOf(event: RecognitionResultEvent): string {
  const words: string[] = [];
  for (let index = 0; index < event.results.length; index++) {
    const phrase = event.results[index]?.[0]?.transcript.trim();
    if (phrase) words.push(phrase);
  }
  return words.join(" ");
}

/**
 * What to tell the person when recognition fails, or null when the failure is not one (no speech,
 * aborted). `language` is the one listening was in.
 */
export function liveProblem(
  error: string,
  platform: LivePlatform,
  language = "",
): string | null {
  switch (error) {
    case "no-speech":
    case "aborted":
      return null;
    case "not-allowed":
      return platform === "mac"
        ? "OpenBot can't use the microphone or speech recognition. Turn both on for OpenBot in System Settings, under Privacy & Security, then try again."
        : platform === "windows"
          ? "OpenBot can't use the microphone. Turn on microphone access for apps in Windows Settings, under Privacy & security, then try again."
          : "Microphone access is blocked. Allow it for this site in your browser, then try again.";
    case "audio-capture":
      return "OpenBot couldn't find a microphone. Connect one, then try again.";
    case "network":
      return "Dictation in this browser needs an internet connection. Check your connection, then try again.";
    case "language-not-supported":
      return languageProblem(platform, language);
    case "service-not-allowed":
      return platform === "browser"
        ? "This browser won't run speech recognition for OpenBot. Try Chrome or Edge."
        : "Speech recognition isn't available on this computer right now. Try again in a moment.";
    default:
      return "Dictation stopped unexpectedly. Try again.";
  }
}

type Availability = (options: {
  langs: string[];
  processLocally: true;
}) => Promise<unknown>;

const idle: LiveState = { phase: "idle" };

/** One live dictation at a time: its recognizer, its state, and where its words go. */
export class LiveDictation {
  private state: LiveState = idle;
  private listeners = new Set<() => void>();
  private generation = 0;
  private recognition?: Recognition;
  private grace?: ReturnType<typeof setTimeout>;
  /** Lets go of a recognizer that has heard no words at all (`HEARD_NOTHING_MS`). */
  private watchdog?: ReturnType<typeof setTimeout>;
  /** Stop was asked for: settles once the last words are in, or listening ended some other way. */
  private stopped?: Deferred<boolean>;
  /** A recognizer let go whose end has not come yet, waited for (briefly) before the next starts. */
  private ending?: Promise<void>;
  /** Waiting for `ending`, so a second press does not start a second recognizer. */
  private starting = false;
  /** This listening has put words in the box. */
  private heard = false;
  private platform: LivePlatform = "browser";

  constructor(
    private readonly deps: {
      source: () => LiveSource | null;
      /** The languages to dictate in, best first (`dictationLanguages`). */
      languages: () => string[];
      /** Listening is about to begin: the box as it is now is what the words are added to. */
      onStart: () => void;
      /** The whole transcript so far, each time it changes. */
      onText: (text: string) => void;
      wait?: (ms: number) => Promise<void>;
    },
  ) {}

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private update(state: LiveState) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  /** Listening, or about to, or finishing: Enter stops it and does not send. */
  get active(): boolean {
    return (
      this.state.phase === "preparing" ||
      this.state.phase === "listening" ||
      this.state.phase === "stopping"
    );
  }

  start = async () => {
    if (this.active || this.starting) return;
    const source = this.deps.source();
    if (!source) return;
    this.release();
    // The last recognizer is let go before the next one listens, so two never hold the microphone.
    const ending = this.ending;
    if (ending) {
      this.starting = true;
      try {
        await ending;
      } finally {
        this.starting = false;
      }
      if (this.active) return;
    }
    const generation = this.generation;
    const languages = this.deps.languages();
    let language = languages[0] ?? "en-US";
    let refused: string[] = [];
    if (source.platform !== "browser") {
      const chosen = await this.choose(source, languages, generation);
      if (!chosen || generation !== this.generation) return;
      ({ language, refused } = chosen);
    }
    const recognition = new source.Recognition();
    recognition.lang = language;
    // The desktop app notes the languages its recognizer turned down, so speech.log shows the fallback.
    if (source.platform !== "browser")
      (recognition as Recognition & { refused?: string[] }).refused = refused;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    let problem: string | null = null;
    this.heard = false;
    this.platform = source.platform;
    recognition.onresult = (event) => {
      if (generation !== this.generation) return;
      const transcript = transcriptOf(event);
      if (transcript) {
        this.heard = true;
        clearTimeout(this.watchdog);
      }
      this.deps.onText(transcript);
    };
    recognition.onerror = ({ error }) => {
      if (generation !== this.generation) return;
      problem = liveProblem(error, source.platform, language) ?? problem;
    };
    recognition.onend = () => {
      if (generation !== this.generation) return;
      this.finish(
        problem
          ? { phase: "error", error: problem }
          : this.heard
            ? idle
            : { phase: "error", error: this.nothingHeard() },
      );
    };
    this.recognition = recognition;
    this.deps.onStart();
    this.update({ phase: "listening" });
    try {
      recognition.start();
    } catch {
      this.finish({
        phase: "error",
        error: "Dictation couldn't start. Try again.",
      });
      return;
    }
    // A recognizer that hears nothing at all is let go, and the person is told: never a silent microphone.
    this.watchdog = setTimeout(() => {
      if (generation !== this.generation || this.heard) return;
      this.giveUp();
    }, HEARD_NOTHING_MS);
  };

  /** What to say when a listening ended with no words in it, here. */
  private nothingHeard(): string {
    return nothingHeardProblem(this.platform);
  }

  /** Let the recognizer go and say that nothing was heard. */
  private giveUp() {
    const error = this.nothingHeard();
    this.release();
    this.update({ phase: "error", error });
  }

  /**
   * Stop listening and keep the words, including the last ones still on their way.
   *
   * Settles true once they are all in the box (the recognizer ended, or the grace ran out), and false
   * when listening ended any other way: it failed, and the notice says why, or something else let it
   * go (typing in the box). Send waits on it to send the whole message in one press.
   */
  stop = (): Promise<boolean> => {
    if (this.state.phase === "preparing") {
      this.release();
      return Promise.resolve(true);
    }
    if (this.state.phase === "stopping" && this.stopped)
      return this.stopped.promise;
    if (this.state.phase !== "listening" || !this.recognition)
      return Promise.resolve(this.state.phase === "idle");
    const stopped = deferred<boolean>();
    this.stopped = stopped;
    this.update({ phase: "stopping" });
    const generation = this.generation;
    this.recognition.stop();
    this.grace = setTimeout(() => {
      if (generation !== this.generation) return;
      // The recognizer never ended. With words in the box they are kept; with none, it heard nothing.
      if (!this.heard) {
        this.giveUp();
        return;
      }
      this.settle(true);
      this.release();
    }, STOP_GRACE_MS);
    return stopped.promise;
  };

  /** Say why nothing came of listening, where a problem with the recognizer would be said. */
  report = (error: string) => {
    if (this.state.phase === "idle") this.update({ phase: "error", error });
  };

  private settle(clean: boolean) {
    const stopped = this.stopped;
    this.stopped = undefined;
    stopped?.resolve(clean);
  }

  /** Stop at once and take no more words. What is in the box stays. */
  release = () => {
    this.settle(false);
    this.generation++;
    clearTimeout(this.grace);
    clearTimeout(this.watchdog);
    const recognition = this.recognition;
    this.recognition = undefined;
    if (recognition) {
      recognition.onresult = null;
      recognition.onerror = null;
      // Its end is still waited for, a short while at most, before the next recognizer starts.
      let ended = () => {};
      const ending = new Promise<void>((resolve) => {
        ended = resolve;
      });
      const bound = setTimeout(ended, END_WAIT_MS);
      this.ending = ending;
      recognition.onend = () => {
        clearTimeout(bound);
        ended();
      };
      void ending.then(() => {
        recognition.onend = null;
        if (this.ending === ending) this.ending = undefined;
      });
      try {
        recognition.abort();
      } catch {
        ended();
      }
    }
    if (this.state.phase !== "idle") this.update(idle);
  };

  private finish(state: LiveState) {
    this.generation++;
    clearTimeout(this.grace);
    clearTimeout(this.watchdog);
    this.recognition = undefined;
    this.update(state);
    this.settle(state.phase === "idle");
  }

  /**
   * The first of `languages` the desktop app's recognizer has on the device, and the ones it turned
   * down before it. A language it answers `unavailable` for moves on to the next. The first time, it
   * puts the system's microphone and speech recognition questions to the person and answers
   * `downloading` until they have answered, which is waited out. Null, with the problem shown, when
   * none will do.
   */
  private async choose(
    source: LiveSource,
    languages: string[],
    generation: number,
  ): Promise<{ language: string; refused: string[] } | null> {
    const first = languages[0] ?? "en-US";
    const available = (
      source.Recognition as unknown as { available?: Availability }
    ).available;
    if (typeof available !== "function")
      return { language: first, refused: [] };
    const wait =
      this.deps.wait ??
      ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const asked = Date.now();
    const refused: string[] = [];
    for (const language of languages.slice(0, MOST_LANGUAGES)) {
      for (;;) {
        let answer: unknown;
        try {
          answer = await available({ langs: [language], processLocally: true });
        } catch {
          answer = "unsupported";
        }
        if (generation !== this.generation) return null;
        if (answer === "available") return { language, refused };
        if (answer === "unavailable") {
          refused.push(language);
          break;
        }
        if (answer !== "downloading") {
          this.update({
            phase: "error",
            error: "Dictation isn't available on this computer.",
          });
          return null;
        }
        if (Date.now() - asked > PERMISSION_WAIT_MS) {
          this.update({
            phase: "error",
            error:
              "OpenBot is still waiting for permission. Answer the system's question, then try again.",
          });
          return null;
        }
        if (this.state.phase !== "preparing")
          this.update({ phase: "preparing" });
        await wait(PERMISSION_POLL_MS);
        if (generation !== this.generation) return null;
      }
    }
    this.update({
      phase: "error",
      error: languageProblem(source.platform, first),
    });
    return null;
  }
}
