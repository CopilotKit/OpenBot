import type { ErrorComponentProps } from "@tanstack/react-router";
import { BeingDeletedPage } from "@/components/auth/being-deleted-page";
import {
  CompanySignInPage,
  SuspendedPage,
} from "@/components/auth/company-sign-in-page";
import { RouteError } from "@/components/layout/route-error";
import { SupportRefusedPage } from "@/components/layout/support-refused-page";
import { UnavailablePage } from "@/components/layout/unavailable-page";
import { NoOrganizationPage } from "@/components/organizations/no-organization-page";
import { beingDeletedRefusal } from "@/lib/account-deletion/queries";
import type { AppError, AppErrorSource } from "@/lib/api/generated/model";
import {
  recordAppError,
  recordSignedOutAppError,
} from "@/lib/api/generated/product-events/product-events";
import { idempotencyKey } from "@/lib/api/request";
import { heldOutBySso, suspendedHere } from "@/lib/auth/held-out";
import { cancelledRead } from "@/lib/cancelled-reads";
import { recordProblem } from "@/lib/desktop/problems";
import { desktopShell } from "@/lib/desktop/shell";
import { deviceContext, pageContext } from "@/lib/error-context";
import { appVersion } from "@/lib/error-details";
import {
  askAgainAfterMs,
  supportRefusalSaid,
  unavailableSaid,
} from "@/lib/load-failure";
import { currentOrganizationId } from "@/lib/organizations/current";
import { inNoOrganization } from "@/lib/organizations/in-no-organization";

/**
 * ERRORS THE APP DID NOT HANDLE, TOLD TO OPENBOT.
 *
 * The router's error screen, an error the page threw, and a promise nobody handled each send one
 * report to this OpenBot's own server (recordAppError), which forwards it with the rest of its
 * product telemetry. The browser holds no telemetry key and decides nothing about consent: where
 * telemetry is off the server accepts the report and drops it, as it does a result view
 * (`product-telemetry.ts`). The server also scrubs the message and the stack before anything leaves.
 *
 * Best effort and bounded: a report is sent with keepalive and waited on by nobody, the same error
 * is sent once however many times it surfaces (React's development mode draws an error screen
 * twice, and a caught render error can also reach `window`), and a page sends at most ten. Before
 * the person's organization is known (signing in, the sign-in page) the report goes to the address
 * that names no organization (recordSignedOutAppError), under the same bounds: signing in can break
 * too, and the server attaches nobody to it.
 *
 * Each report also says where it happened, without saying who or what was on the page: the route's
 * pattern, the page's and the browser's languages, whether a translator had rewritten the page, and
 * the browser's and operating system's names and major versions (`lib/error-context.ts`).
 */

const MAX_REPORTS = 10;
const MAX_MESSAGE = 2048;
const MAX_STACK = 12288;
let sentCount = 0;
const seenErrors = new WeakSet<object>();
const seenKinds = new Set<string>();

/*
 * WHAT IS COUNTED IS SENT EACH TIME IT HAPPENS, under a budget of its own. A send that never left the
 * browser (`message_not_sent`) is a count of sends, not a crash to hear about once: sent once per
 * kind and inside the page's ten, the second "wasn't sent" of a reason on a page, and every one after
 * the page's tenth error, went nowhere. SEEN IN REAL USE: a long-lived tab showed "your
 * message wasn't sent" and OpenBot held no record of it. Still bounded, so a loop can't flood.
 */
const MAX_COUNTED = 50;
let countedSent = 0;
const COUNTED: ReadonlySet<AppErrorSource> = new Set<AppErrorSource>([
  "message_not_sent",
]);

/**
 * For a test: forget what this page has sent, and stop listening, so the next test's page (a test
 * file's own DOM) is listened on afresh.
 */
export function resetAppErrorReports(): void {
  sentCount = 0;
  countedSent = 0;
  seenKinds.clear();
  recordedKinds.clear();
  uninstall?.();
  uninstall = null;
}

const objectToString = Object.prototype.toString;

/**
 * Whether `value` is an error, made in this window or in another one.
 *
 * Each frame has its own `Error`, so an error a same-origin frame made (the browser refusing
 * something inside the frame, or code here handed one of the frame's errors) is not `instanceof`
 * this window's. It was sent as "A object was thrown", with nothing to go on. So, as Sentry,
 * PostHog's own SDK and Bugsnag read it, an error is what the engine says it is by its built-in tag
 * (`[object Error]`, a DOMException's, and the like), whichever window made it, and `instanceof`
 * only after that; the browser's own `Error.isError` first where it has one.
 */
function isAnError(value: unknown): boolean {
  const isError = (Error as { isError?: (value: unknown) => boolean }).isError;
  if (typeof isError === "function" && isError(value)) return true;
  switch (objectToString.call(value)) {
    case "[object Error]":
    case "[object Exception]":
    case "[object DOMException]":
    case "[object DOMError]":
    case "[object WebAssembly.Exception]":
      return true;
    default:
      try {
        return value instanceof Error;
      } catch {
        return false;
      }
  }
}

function described(error: unknown): {
  type: string;
  message: string;
  stack?: string;
} {
  if (isAnError(error)) {
    // Read by field, not through this window's `Error`: it may be another window's.
    const { name, message, stack } = error as {
      name?: unknown;
      message?: unknown;
      stack?: unknown;
    };
    return {
      type: ((typeof name === "string" && name) || "Error").slice(0, 128),
      message: (typeof message === "string" ? message : "").slice(
        0,
        MAX_MESSAGE,
      ),
      ...(typeof stack === "string" && stack
        ? { stack: stack.slice(0, MAX_STACK) }
        : {}),
    };
  }
  if (typeof error === "string")
    return { type: "Error", message: error.slice(0, MAX_MESSAGE) };
  // Anything else thrown is not described: an object can hold what somebody wrote.
  return { type: "Error", message: `A ${typeof error} was thrown` };
}

/** Which error this is, for sending one report however many times it surfaces. */
function kindOf(report: ReturnType<typeof described>): string {
  return JSON.stringify([
    report.type,
    report.message,
    report.stack?.split("\n")[1] ?? "",
  ]);
}

/** The most different errors one page records; past it, they are counted afresh. */
const MAX_RECORDED_KINDS = 500;
const recordedErrors = new WeakSet<object>();
const recordedKinds = new Set<string>();

/**
 * The error is also kept for the troubleshooting logs, and inside OpenBot Desktop handed to its log
 * (`lib/desktop/problems.ts`), once, as the report is: its name and message, and where it was thrown
 * when that is known. This happens before the person's organization is known too, because signing in
 * can break as well.
 */
function recordForTroubleshooting(
  source: AppErrorSource,
  error: unknown,
  where: string | undefined,
): void {
  if (typeof error === "object" && error !== null) {
    if (recordedErrors.has(error)) return;
    recordedErrors.add(error);
  }
  const report = described(error);
  const kind = kindOf(report);
  if (recordedKinds.has(kind)) return;
  if (recordedKinds.size >= MAX_RECORDED_KINDS) recordedKinds.clear();
  recordedKinds.add(kind);
  recordProblem({
    kind:
      source === "unhandled_rejection" ? "unhandled-rejection" : "page-error",
    message: `${report.type}: ${report.message}`,
    ...(where ? { source: where } : {}),
  });
}

/**
 * Where an error the page threw was thrown, as "file:line:column", when the browser said. The file's
 * query and fragment are left out.
 */
export function thrownAt(event: ErrorEvent): string | undefined {
  const file = (event.filename ?? "").split(/[?#]/, 1)[0] ?? "";
  // WebKit names a script with no file of its own "undefined".
  if (!file || file === "undefined") return undefined;
  return event.lineno ? `${file}:${event.lineno}:${event.colno ?? 0}` : file;
}

/*
 * CLOUDFLARE'S OWN ERRORS ARE NOT OPENBOT'S, AND ARE NOT TOLD TO IT.
 *
 * Where OpenBot is served through Cloudflare with its JavaScript detections on (OpenBot Cloud),
 * Cloudflare writes a script into every page: a hidden frame on the page's own address, and its
 * loader (`/cdn-cgi/challenge-platform/…`) written into the frame with `innerHTML`. The frame keeps
 * the page's Trusted Types rule but not OpenBot's policies (`trusted-types.ts`), so the browser
 * refuses the write, in Chromium, in WebKit and in Firefox, and the refusal reaches this window as an
 * error nobody caught: from nearly every page load on OpenBot Cloud from 3 December 2026, and from
 * Firefox 161 from 6 December. Nothing in OpenBot can act on it, and OpenBot doesn't loosen Trusted
 * Types for it.
 *
 * Two kinds are left out, as Sentry's `denyUrls` and its third-party error filter leave out errors
 * from code that isn't the app's:
 *
 * - an error thrown in one of Cloudflare's files, which it serves under `/cdn-cgi/` on the page's
 *   address (where the browser says it was thrown, else the top of its stack);
 * - that refusal: a Trusted Types refusal made in another frame, every line of whose stack is in
 *   the page's own markup rather than one of OpenBot's files, on a page Cloudflare wrote its
 *   loader into. Chromium reads it as `at HTMLDocument.c (https://…/sign:291:154)`, WebKit and
 *   Firefox as `c@https://…/sign:291:145`.
 *
 * Chromium and WebKit name the type the write needed ("requires 'TrustedHTML' assignment"). Firefox
 * names none: every Trusted Types sink, whether it wants TrustedHTML, TrustedScript or
 * TrustedScriptURL, refuses with the one message "Sink type mismatch violation blocked by CSP",
 * after the sink's name ("Element.innerHTML setter: …"; `dom/security/trusted-types/
 * TrustedTypeUtils.cpp` in Firefox's source). Firefox calls a frame's setter in the frame's realm,
 * so its refusal is the frame's TypeError too.
 *
 * Narrow on purpose: OpenBot's own Trusted Types refusals are thrown from its own files, in this
 * window or in a frame of its own, and are reported as before.
 */
const CLOUDFLARE_FILES = /^\/cdn-cgi\//;
const TRUSTED_TYPES_REFUSAL =
  /\bTrusted(?:HTML|Script|ScriptURL)\b|\bSink type mismatch violation blocked by CSP\b/;
/** Cloudflare's loader, as its script in the page names it. */
const CLOUDFLARE_LOADER = "/cdn-cgi/challenge-platform/";

/**
 * The addresses a stack's lines are in, from its top: Chromium writes `at f (url:1:2)` or
 * `at url:1:2`, WebKit and Firefox `f@url:1:2`.
 */
export function stackFiles(stack: string | undefined): string[] {
  return (stack ?? "").split("\n").flatMap((line) => {
    const found = /([a-z][\w+.-]*:\/\/[^\s()]+?):\d+(?::\d+)?\)?\s*$/i.exec(
      line,
    );
    return found?.[1] ? [found[1]] : [];
  });
}

function pathOf(address: string): string {
  try {
    return new URL(address, window.location.href).pathname;
  } catch {
    return "";
  }
}

const withoutQuery = (address: string) => address.split(/[?#]/, 1)[0] ?? "";

/**
 * The page's own addresses: the one it was loaded from, which a script in its markup is named by,
 * and the one it shows now, which the app's router may have changed since.
 */
function pageAddresses(): string[] {
  const loaded = performance.getEntriesByType?.("navigation")[0]?.name;
  return [loaded, window.location.href]
    .filter((address): address is string => Boolean(address))
    .map(withoutQuery);
}

function cloudflareLoaderInPage(): boolean {
  return [...document.scripts].some(
    (script) => !script.src && script.text.includes(CLOUDFLARE_LOADER),
  );
}

/** Whether this error is Cloudflare's own, and not OpenBot's to report. */
function fromCloudflare(
  error: unknown,
  report: { message: string; stack?: string },
  where: string | undefined,
): boolean {
  if (typeof window === "undefined" || typeof document === "undefined")
    return false;
  const thrownIn = where?.replace(/:\d+(?::\d+)?$/, "");
  const files = stackFiles(report.stack);
  const top = thrownIn ?? files[0];
  if (top && CLOUDFLARE_FILES.test(pathOf(top))) return true;
  if (!TRUSTED_TYPES_REFUSAL.test(report.message)) return false;
  // Made in another frame: not this window's own error.
  if (error instanceof Error) return false;
  const lines = thrownIn ? [thrownIn, ...files] : files;
  if (lines.length === 0) return false;
  const page = pageAddresses();
  if (!lines.every((line) => page.includes(withoutQuery(line)))) return false;
  return cloudflareLoaderInPage();
}

/*
 * A BROWSER EXTENSION'S OWN ERRORS, AND SCRIPTS THE BROWSER PUTS IN THE PAGE, ARE NOT OPENBOT'S.
 *
 * An extension runs its scripts in the page (a "main world" content script), and some browsers add
 * their own: Firefox on iOS for its reader view (`window.__firefox__`), Chrome on iOS (`_gCrWeb`), a
 * Safari web extension calling its app (`runtime.sendNativeMessage`). Whatever they throw reached
 * this window as an error nobody caught and was told to OpenBot as the app's own, which set off the
 * alert for a new kind of error (OpenBot Cloud, 11 December 2026: a Chrome extension's
 * `/scripts/main-world.js` making lit-html's Trusted Types policy, Firefox on iOS's reader view, and
 * a Safari extension's `sendNativeMessage`).
 *
 * Left out as Sentry's inbound filter for browser extensions leaves them out (its `browser_extensions`
 * filter in Relay): by where the error was thrown, an extension's address or a third party's, and by
 * the words extensions and injected scripts are known to throw. Narrowed so that no error of
 * OpenBot's own is lost:
 *
 * - an error with a line in one of OpenBot's own files (this page's origin, not the page itself) is
 *   always told, whatever its words;
 * - an error with no line in one: left out when its words are a known injected script's, or when a
 *   line is in a file of another origin (an extension's, a third party's). A line in the page itself
 *   could be OpenBot's own markup or a script the browser put there, so on its own it decides nothing.
 * - an error with no lines at all is told, unless its words are a known injected script's.
 * - an error with no line in one of OpenBot's files and a line of code run from a string (Chromium's
 *   `at <anonymous>:6:15`) is left out. OpenBot never runs code from a string: its Trusted Types
 *   policy refuses it (`trusted-types.ts`), so such code was put in the page by something else, an
 *   extension's script or a tool. Found on 1.2.23, 16 December 2026: Edge on Windows setting a
 *   script's text in the page, refused by the page's Trusted Types rule, every line `<anonymous>`.
 *   Sentry's `thirdPartyErrorFilterIntegration` drops an error whose every frame is not the app's
 *   own the same way (docs.sentry.io/platforms/javascript/configuration/filtering, read 16
 *   December 2026). A built-in frame with no line (`at new Promise (<anonymous>)`) decides nothing.
 */

/** A line of code run from a string, as Chromium writes it: `at <anonymous>:6:15`, or in brackets. */
const CODE_FROM_A_STRING = /(?:^|[\s(])<anonymous>:\d+:\d+\)?\s*$/;

/** Addresses no OpenBot file has: an extension's, and WebKit's for a script it hides the address of. */
const EXTENSION_SOURCES =
  /^(?:chrome(?:-extension)?|moz-extension|safari(?:-web)?-extension|webkit-masked-url):/i;

/**
 * Words extensions and scripts the browser injects are known to throw. Sentry's list (Relay,
 * `relay-filter/src/browser_extensions.rs`, read 11 December 2026), and those found on OpenBot Cloud.
 */
const INJECTED_SCRIPT_WORDS = new RegExp(
  [
    // Sentry's.
    "top\\.GLOBALS",
    "originalCreateNotification",
    "canvas\\.contentDocument",
    "MyApp_RemoveAllHighlights",
    "http://tt\\.epicplay\\.com",
    "Can't find variable: ZiteReader",
    "jigsaw is not defined",
    "ComboSearch is not defined",
    "http://loading\\.retry\\.widdit\\.com/",
    "atomicFindClose",
    "fb_xd_fragment",
    "bmi_SafeAddOnload",
    "EBCallBackMessageReceived",
    "_gCrWeb",
    "conduitPage",
    "null is not an object \\(evaluating 'elt\\.parentNode'\\)",
    "plugin\\.setSuspendState is not a function",
    "Extension context invalidated",
    "webkit-masked-url:",
    "can't access dead object",
    "Cannot redefine property: (?:solana|ethereum|googletag)",
    "undefined is not an object \\(evaluating 'a\\..'\\)",
    "Permission denied to access property ",
    "Can't find variable: gmo",
    // Found on OpenBot Cloud: Firefox on iOS's reader view, and a Safari web extension calling its app.
    "__firefox__",
    "runtime\\.sendNativeMessage",
  ].join("|"),
  "i",
);

/** Whether an address is one of OpenBot's own files: this page's origin, and not the page itself. */
function ownFile(address: string, page: string[]): boolean {
  if (EXTENSION_SOURCES.test(address)) return false;
  try {
    const url = new URL(address, window.location.href);
    return (
      url.origin === window.location.origin &&
      !page.includes(withoutQuery(url.href))
    );
  } catch {
    return false;
  }
}

/** Whether an address is the page itself, where its own markup and an injected script both run. */
function inPage(address: string, page: string[]): boolean {
  try {
    return page.includes(
      withoutQuery(new URL(address, window.location.href).href),
    );
  } catch {
    return false;
  }
}

/** Whether this error is a browser extension's, or a script's the browser put in the page. */
export function fromExtension(
  report: { message: string; stack?: string },
  where: string | undefined,
): boolean {
  if (typeof window === "undefined") return false;
  const thrownIn = where?.replace(/:\d+(?::\d+)?$/, "");
  const lines = [...(thrownIn ? [thrownIn] : []), ...stackFiles(report.stack)];
  const page = pageAddresses();
  if (lines.some((line) => ownFile(line, page))) return false;
  if (INJECTED_SCRIPT_WORDS.test(report.message)) return true;
  if (
    (report.stack ?? "")
      .split("\n")
      .some((line) => CODE_FROM_A_STRING.test(line))
  )
    return true;
  return lines.some((line) => !inPage(line, page));
}

/*
 * THE BROWSER'S OWN NOISE IS NOT AN ERROR OF OPENBOT'S.
 *
 * Some messages say nothing OpenBot can act on, wherever they come from: "ResizeObserver loop
 * completed with undelivered notifications" is the browser saying a resize took more than one frame
 * to settle (the page is drawn right, and nothing threw), and "Script error." is all a browser tells
 * of an error in a script from another origin. Both reached OpenBot as errors of its own on 1.2.18,
 * from Chrome, Edge and Safari, with no stack to tell them by.
 *
 * Left out by their words, as Sentry's JavaScript SDK leaves them out of every app by default: its
 * `DEFAULT_IGNORE_ERRORS` (packages/core/src/integrations/eventFilters.ts, read 11 December 2026),
 * taken whole, so the next one it adds is one line here.
 */
const BROWSER_NOISE = [
  /^Script error\.?$/,
  /^Javascript error: Script error\.? on line 0$/,
  /^ResizeObserver loop completed with undelivered notifications.$/,
  /^Cannot redefine property: googletag$/,
  /^Can't find variable: gmo$/,
  /^undefined is not an object \(evaluating 'a\.[A-Z]'\)$/,
  /can't redefine non-configurable property "solana"/,
  /vv\(\)\.getRestrictions is not a function/,
  /Can't find variable: _AutofillCallbackHandler/,
  /Object Not Found Matching Id:\d+, MethodName:simulateEvent/,
  /Java exception was raised during method invocation$/,
  /Java object is gone$/,
];

/** Whether this error is one of the browser's own messages that no app can act on. */
export function browserNoise(report: {
  type: string;
  message: string;
}): boolean {
  // Sentry reads both the message and "Type: message"; so does this.
  const said = [report.message, `${report.type}: ${report.message}`];
  return BROWSER_NOISE.some((noise) => said.some((words) => noise.test(words)));
}

/**
 * Tell OpenBot about an error the app did not handle. Never throws, never waits. `where` is where it
 * was thrown, when known (`thrownAt`). Cloudflare's own errors are left out (`fromCloudflare`), and
 * so are browser extensions' and injected scripts' (`fromExtension`), the browser's own noise
 * (`browserNoise`), and what a read OpenBot cancelled on purpose was rejected with (`cancelledRead`).
 */
export function reportAppError(
  source: AppErrorSource,
  error: unknown,
  where?: string,
): void {
  try {
    const report = described(error);
    if (
      cancelledRead(error) ||
      fromCloudflare(error, report, where) ||
      fromExtension(report, where) ||
      browserNoise(report)
    )
      return;
  } catch {
    // Reading the page went wrong: the error is told, as any other.
  }
  recordForTroubleshooting(source, error, where);
  if (typeof error === "object" && error !== null) {
    if (seenErrors.has(error)) return;
    seenErrors.add(error);
  }
  const report = described(error);
  if (COUNTED.has(source)) {
    // Each time, under its own budget (`MAX_COUNTED`).
    if (countedSent >= MAX_COUNTED) return;
    countedSent += 1;
  } else {
    const kind = kindOf(report);
    if (seenKinds.has(kind) || sentCount >= MAX_REPORTS) return;
    seenKinds.add(kind);
    sentCount += 1;
  }
  const version = appVersion();
  // The page as it is now, and where the report goes now: both can change while the browser is read.
  let page: ReturnType<typeof pageContext> = {};
  try {
    page = pageContext();
  } catch {
    // Reading the page went wrong: the error is told without it.
  }
  const appError: AppError = {
    source,
    ...report,
    surface: desktopShell() ? "desktop" : "web",
    ...(version ? { appVersion: version } : {}),
    ...page,
  };
  const headers = { "Idempotency-Key": idempotencyKey() };
  const organization = currentOrganizationId();
  void deviceContext()
    .then((device) => {
      const told = { ...appError, ...device };
      // Before an organization is known (signing in), to the address that names none.
      return organization === undefined
        ? recordSignedOutAppError(told, headers, { keepalive: true })
        : recordAppError(organization, told, headers, { keepalive: true });
    })
    .catch(() => {
      // A report that could not be delivered is not the person's problem, and is not retried.
    });
}

/** Stops the listening `installAppErrorReporting` started, or null while it has not. */
let uninstall: (() => void) | null = null;

/** Listens, once per page, for errors the page threw and promises nobody handled. */
export function installAppErrorReporting(): void {
  if (uninstall || typeof window === "undefined") return;
  // The browser is read once, ahead of any error, so a report waits on nothing.
  void deviceContext();
  const onError = (event: ErrorEvent) =>
    reportAppError(
      "window_error",
      event.error ?? event.message,
      thrownAt(event),
    );
  const onRejection = (event: PromiseRejectionEvent) => {
    /*
     * A read given up on purpose, left with nobody waiting on it, is not a crash: nor reported, nor
     * logged by the browser as an unhandled rejection (cancelling the event is what stops that log,
     * https://html.spec.whatwg.org/multipage/webappapis.html#unhandled-promise-rejections).
     */
    if (cancelledRead(event.reason)) {
      event.preventDefault();
      return;
    }
    reportAppError("unhandled_rejection", event.reason);
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  uninstall = () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}

/**
 * The app's error screen for a route, reporting the error it shows once. OpenBot's own screen
 * (`components/layout/route-error.tsx`), which first loads again a part of the app that couldn't be
 * fetched, never the router's "Something went wrong!" box.
 */
export function ReportedErrorComponent(props: ErrorComponentProps) {
  const { error } = props;
  const none = inNoOrganization(error);
  const heldOut = heldOutBySso(error);
  // The person's account is being deleted: every request but reading and finishing it says so.
  const beingDeleted = beingDeletedRefusal(error);
  // OpenBot holding off for now (an organization being moved, its database out of reach), in its own words.
  const unavailable = unavailableSaid(error);
  // A support session asked for what support can never see: the server's reason, never an error screen.
  const supportRefused = supportRefusalSaid(error);
  /*
   * Somebody in no organization, or held out until they sign in through their company, or whose account is being
   * deleted, or an organization that is briefly unavailable, is an answer, not a fault: there is nothing to tell
   * OpenBot. Anything else is told once the error screen is up (`onShown`), not before: a part of the app that
   * didn't load loads again by itself first, and a page that did was told as an error screen nobody saw.
   */
  // Wherever it was found, it is answered with its own page, never the router's error screen.
  if (beingDeleted) return <BeingDeletedPage />;
  if (heldOut) return <CompanySignInPage refusal={error.message} />;
  if (suspendedHere(error)) return <SuspendedPage refusal={error.message} />;
  if (none) return <NoOrganizationPage />;
  if (supportRefused !== undefined)
    return <SupportRefusedPage said={supportRefused} />;
  if (unavailable !== undefined)
    return (
      <UnavailablePage
        reset={props.reset}
        retryAfterMs={askAgainAfterMs(error) ?? 0}
        said={unavailable}
      />
    );
  return (
    <RouteError
      {...props}
      onShown={() => reportAppError("error_boundary", error)}
    />
  );
}
