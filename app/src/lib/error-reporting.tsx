import type { ErrorComponentProps } from "@tanstack/react-router";
import { BeingDeletedPage } from "@/components/auth/being-deleted-page";
import { CompanySignInPage } from "@/components/auth/company-sign-in-page";
import { RouteError } from "@/components/layout/route-error";
import { UnavailablePage } from "@/components/layout/unavailable-page";
import { NoOrganizationPage } from "@/components/organizations/no-organization-page";
import { beingDeletedRefusal } from "@/lib/account-deletion/queries";
import type { AppError, AppErrorSource } from "@/lib/api/generated/model";
import {
  recordAppError,
  recordSignedOutAppError,
} from "@/lib/api/generated/product-events/product-events";
import { idempotencyKey } from "@/lib/api/request";
import { heldOutBySso } from "@/lib/auth/held-out";
import { recordProblem } from "@/lib/desktop/problems";
import { desktopShell } from "@/lib/desktop/shell";
import { deviceContext, pageContext } from "@/lib/error-context";
import { appVersion } from "@/lib/error-details";
import { askAgainAfterMs, unavailableSaid } from "@/lib/load-failure";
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

/**
 * For a test: forget what this page has sent, and stop listening, so the next test's page (a test
 * file's own DOM) is listened on afresh.
 */
export function resetAppErrorReports(): void {
  sentCount = 0;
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

/**
 * Tell OpenBot about an error the app did not handle. Never throws, never waits. `where` is where it
 * was thrown, when known (`thrownAt`). Cloudflare's own errors are left out (`fromCloudflare`).
 */
export function reportAppError(
  source: AppErrorSource,
  error: unknown,
  where?: string,
): void {
  try {
    if (fromCloudflare(error, described(error), where)) return;
  } catch {
    // Reading the page went wrong: the error is told, as any other.
  }
  recordForTroubleshooting(source, error, where);
  if (typeof error === "object" && error !== null) {
    if (seenErrors.has(error)) return;
    seenErrors.add(error);
  }
  const report = described(error);
  const kind = kindOf(report);
  if (seenKinds.has(kind) || sentCount >= MAX_REPORTS) return;
  seenKinds.add(kind);
  sentCount += 1;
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
  const onRejection = (event: PromiseRejectionEvent) =>
    reportAppError("unhandled_rejection", event.reason);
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
  /*
   * Somebody in no organization, or held out until they sign in through their company, or whose account is being
   * deleted, or an organization that is briefly unavailable, is an answer, not a fault: there is nothing to tell
   * OpenBot. Anything else is told once the error screen is up (`onShown`), not before: a part of the app that
   * didn't load loads again by itself first, and a page that did was told as an error screen nobody saw.
   */
  // Wherever it was found, it is answered with its own page, never the router's error screen.
  if (beingDeleted) return <BeingDeletedPage />;
  if (heldOut) return <CompanySignInPage refusal={error.message} />;
  if (none) return <NoOrganizationPage />;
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
