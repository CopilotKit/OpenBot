import { invoke } from "@tauri-apps/api/core";
import { useEffect, useId, useRef, useState } from "react";
import { reportPageError } from "./PageError";

/**
 * The 1Password picker is the setup page at this hash, in a window the desktop opens for one fill
 * (label `onepassword`). It is bundled in the app, never served by the connected server.
 */
export const ONEPASSWORD_PICK_HASH = "#onepassword-pick";

export function isOnePasswordPickPage(hash: string): boolean {
  return hash === ONEPASSWORD_PICK_HASH;
}

/**
 * A matching Login item, as the desktop shows it: no vault or item id, never a value.
 * `remembered` marks the login remembered for the site; the desktop sets it only while the
 * workspace's Password manager is on, and puts that offer first.
 */
export type Offer = {
  key: string;
  title: string;
  host: string;
  remembered: boolean;
};

/** One step of the window, as the desktop's `PickStep` says it. */
export type PickStep =
  | {
      step: "begin";
      site: string;
      /** The connected OpenBot's host, or `this computer` for the OpenBot that runs here. */
      requestedBy: string;
      /** The account used last time, or null when none is on record. */
      account: string | null;
    }
  | {
      step: "pick";
      site: string;
      offers: Offer[];
      /** The workspace's Password manager switch; while off, nothing new is remembered. */
      passwordManager: boolean;
      /** A login is remembered for this site, whatever the switch says: Forget can remove it. */
      rememberedEntry: boolean;
    }
  /** A 1Password refusal after Continue, as one of the desktop's fixed sentences. */
  | { step: "refused"; sentence: string }
  | { step: "closed" };

/**
 * What the desktop says this window shows, as `onepassword_session`, `onepassword_begin_answer`,
 * `onepassword_pick_answer` and `onepassword_forget` return it: the step, and the number of the
 * fill it shows it for. Every answer sends that number back; the desktop takes an answer only for
 * the fill it shows now. A begin or pick answer for another fill returns what it shows now; a
 * Forget for another fill or site is refused instead, so the page then asks `onepassword_session`.
 */
export type PickSession = { fill: number } & PickStep;

/** The page's own end, for a reply it cannot show: no fill, and nothing to answer. */
const CLOSED: PickSession = { fill: 0, step: "closed" };

/** Each answer command and its arguments, as the desktop's commands name them. */
type Answers = {
  onepassword_begin_answer: { fill: number; account: string | null };
  onepassword_pick_answer: {
    fill: number;
    key: string | null;
    remember: boolean;
  };
  onepassword_forget: { fill: number; site: string };
};

const isString = (value: unknown): value is string => typeof value === "string";
const isBoolean = (value: unknown): value is boolean =>
  typeof value === "boolean";

function isOffer(value: unknown): value is Offer {
  if (typeof value !== "object" || value === null) return false;
  const offer = value as Record<string, unknown>;
  return (
    isString(offer.key) &&
    isString(offer.title) &&
    isString(offer.host) &&
    isBoolean(offer.remembered)
  );
}

/** A value's kind for the Desktop log: never the value, which may name a site, login or account. */
function kind(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/**
 * Why `reply` is not a session the page can show, by its shape only (the step, each field that
 * failed and its kind, the number of offers), or null when it is one. Never a title, host, site
 * or account: this goes to the Desktop log.
 */
function unreadable(reply: unknown): string | null {
  if (typeof reply !== "object" || reply === null)
    return `not an object (${kind(reply)})`;
  const said = reply as Record<string, unknown>;
  const failed: string[] = [];
  const need = (field: string, ok: (value: unknown) => boolean) => {
    if (!ok(said[field])) failed.push(`${field} is ${kind(said[field])}`);
  };
  need("fill", (value) => typeof value === "number");
  let step: string;
  switch (said.step) {
    case "begin":
      step = "begin step";
      need("site", isString);
      need("requestedBy", isString);
      need("account", (value) => value === null || isString(value));
      break;
    case "pick": {
      const offers = said.offers;
      step = Array.isArray(offers)
        ? `pick step (${offers.length} offers)`
        : "pick step";
      need("site", isString);
      if (!Array.isArray(offers)) failed.push(`offers is ${kind(offers)}`);
      else
        offers.forEach((offer, at) => {
          if (isOffer(offer)) return;
          if (typeof offer !== "object" || offer === null) {
            failed.push(`offers[${at}] is ${kind(offer)}`);
            return;
          }
          const fields = offer as Record<string, unknown>;
          for (const [field, ok] of [
            ["key", isString],
            ["title", isString],
            ["host", isString],
            ["remembered", isBoolean],
          ] as const)
            if (!ok(fields[field]))
              failed.push(`offers[${at}].${field} is ${kind(fields[field])}`);
        });
      need("passwordManager", isBoolean);
      need("rememberedEntry", isBoolean);
      break;
    }
    case "refused":
      step = "refused step";
      need("sentence", isString);
      break;
    case "closed":
      step = "closed step";
      break;
    default:
      step = isString(said.step)
        ? "an unknown step"
        : `step is ${kind(said.step)}`;
      return failed.length === 0 ? step : `${step}: ${failed.join(", ")}`;
  }
  return failed.length === 0 ? null : `${step}: ${failed.join(", ")}`;
}

/** What went wrong with a command, to the Desktop log as PageError sends it (`page_error`). */
function report(command: string, problem: string): void {
  reportPageError("failed command", `1Password window: ${command} ${problem}`);
}

function said(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (isString(error)) return error;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return String(error);
  }
}

/** Asks the desktop `command`; resolves to the session it shows, or rejects with what to log. */
async function ask(
  command: "onepassword_session" | keyof Answers,
  args?: Answers[keyof Answers],
): Promise<PickSession> {
  let reply: unknown;
  try {
    reply = await invoke<unknown>(command, args);
  } catch (error) {
    throw `was refused: ${said(error)}`;
  }
  const problem = unreadable(reply);
  if (problem !== null) throw `answered with no session: ${problem}`;
  return reply as PickSession;
}

/**
 * The window never listens for events (it has no capability). It asks for the session once per
 * load (twice in development, where React renders twice; the desktop loads this page afresh for each
 * new fill), and after that shows whatever the last command returned: `onepassword_begin_answer`
 * waits for the desktop's next step and returns it.
 */
export function OnePasswordPicker() {
  // `shown` counts the sessions shown, so each new one draws its step afresh: a Forget resets the
  // Remember tick it leaves.
  const [view, setView] = useState<{
    session: PickSession;
    shown: number;
  } | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [forgetFailed, setForgetFailed] = useState(false);
  // Set at once, before React draws `waiting`: an Enter or a click in between sends nothing more.
  const inFlight = useRef(false);

  const show = (session: PickSession) =>
    setView((last) => ({ session, shown: (last?.shown ?? 0) + 1 }));

  // The session the desktop shows now; the fill has ended when even that cannot be read.
  const reread = () =>
    ask("onepassword_session").then(show, (problem: string) => {
      report("onepassword_session", problem);
      show(CLOSED);
    });

  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once per load.
  useEffect(() => {
    let active = true;
    ask("onepassword_session").then(
      (session) => active && show(session),
      (problem: string) => {
        if (!active) return;
        report("onepassword_session", problem);
        show(CLOSED);
      },
    );
    return () => {
      active = false;
    };
  }, []);

  const answer = <K extends keyof Answers>(command: K, args: Answers[K]) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setWaiting(true);
    setForgetFailed(false);
    ask(command, args)
      .then(show, (problem: string) => {
        report(command, problem);
        if (command !== "onepassword_forget") return reread();
        // The desktop refuses a Forget for a fill or site it no longer shows, without saying what it
        // shows: ask. While it still shows this fill's pick for this site, the pick stays as it was
        // (the person may pick, or try again) and says the Forget failed.
        const { fill, site } = args as Answers["onepassword_forget"];
        return ask("onepassword_session").then(
          (now) => {
            if (now.fill === fill && now.step === "pick" && now.site === site)
              setForgetFailed(true);
            else show(now);
          },
          (again: string) => {
            report("onepassword_session", again);
            show(CLOSED);
          },
        );
      })
      .finally(() => {
        inFlight.current = false;
        setWaiting(false);
      });
  };

  const session = view?.session ?? null;
  return (
    <main>
      <div className="sheet onepassword-sheet">
        <h1>Fill from 1Password</h1>
        {session === null ? null : session.step === "begin" ? (
          <Begin
            key={view?.shown}
            session={session}
            waiting={waiting}
            onAnswer={(account) =>
              answer("onepassword_begin_answer", {
                fill: session.fill,
                account,
              })
            }
          />
        ) : session.step === "pick" ? (
          <Pick
            key={view?.shown}
            session={session}
            waiting={waiting}
            forgetFailed={forgetFailed}
            onAnswer={(key, remember) =>
              answer("onepassword_pick_answer", {
                fill: session.fill,
                key,
                remember,
              })
            }
            onForget={() =>
              answer("onepassword_forget", {
                fill: session.fill,
                site: session.site,
              })
            }
          />
        ) : session.step === "refused" ? (
          <>
            <p className="lede">{session.sentence}</p>
            <p className="footnote">You can close this window.</p>
          </>
        ) : (
          <p className="lede">
            This fill from 1Password has ended. You can close this window.
          </p>
        )}
      </div>
    </main>
  );
}

function Begin({
  session,
  waiting,
  onAnswer,
}: {
  session: Extract<PickSession, { step: "begin" }>;
  waiting: boolean;
  onAnswer: (account: string | null) => void;
}) {
  const id = useId();
  const [account, setAccount] = useState(session.account ?? "");
  const typed = account.trim();
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (typed) onAnswer(typed);
      }}
    >
      <p className="lede">
        Sign in to <strong>{session.site}</strong> with a login from 1Password.
      </p>
      <p className="footnote onepassword-requested-by">
        Requested by the OpenBot on {session.requestedBy}
      </p>
      <div className="field">
        <label htmlFor={`${id}-account`}>1Password account</label>
        <input
          id={`${id}-account`}
          type="text"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={account}
          readOnly={waiting}
          aria-describedby={`${id}-help`}
          onChange={(event) => setAccount(event.target.value)}
        />
        <p id={`${id}-help`} className="footnote">
          Type the account's name as 1Password's sidebar shows it, or the
          account's ID.
        </p>
      </div>
      {waiting && <p className="footnote">Waiting for 1Password…</p>}
      <div className="row">
        <button type="submit" disabled={waiting || !typed}>
          Continue
        </button>
        <button
          type="button"
          className="quiet"
          disabled={waiting}
          onClick={() => onAnswer(null)}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function Pick({
  session,
  waiting,
  forgetFailed,
  onAnswer,
  onForget,
}: {
  session: Extract<PickSession, { step: "pick" }>;
  waiting: boolean;
  forgetFailed: boolean;
  /** `remember` is never true for Cancel or while the Password manager is off. */
  onAnswer: (key: string | null, remember: boolean) => void;
  onForget: () => void;
}) {
  const id = useId();
  const [remember, setRemember] = useState(false);
  // Forget stays offered while the switch is off: entries are kept, and the person may remove one.
  const forget = session.rememberedEntry && (
    <button
      type="button"
      className="quiet"
      aria-label={`Forget the login remembered for ${session.site}`}
      disabled={waiting}
      onClick={onForget}
    >
      Forget
    </button>
  );
  const cancel = (label: string) => (
    <button
      type="button"
      className="quiet"
      disabled={waiting}
      onClick={() => onAnswer(null, false)}
    >
      {label}
    </button>
  );
  const failed = forgetFailed && (
    <p className="onepassword-error" role="alert">
      Couldn't forget the login for {session.site}.
    </p>
  );
  if (session.offers.length === 0)
    return (
      <>
        <p className="lede">1Password has no login saved for {session.site}.</p>
        {failed}
        <div className="row">
          {forget}
          {cancel("Close")}
        </div>
      </>
    );
  return (
    <>
      <p className="lede">
        Choose a login for <strong>{session.site}</strong>.
      </p>
      {/* Titles come from the person's vault: React text only, never markup. */}
      <ul className="onepassword-offers">
        {session.offers.map((offer) => (
          <li key={offer.key} className="onepassword-offer">
            <span className="onepassword-offer-name">
              <span className="onepassword-offer-title">{offer.title}</span>
              {offer.remembered && (
                <span className="onepassword-offer-remembered">Remembered</span>
              )}
            </span>
            <span className="onepassword-offer-host">{offer.host}</span>
            <button
              type="button"
              aria-label={`Choose ${offer.title} (${offer.host})`}
              disabled={waiting}
              onClick={() =>
                onAnswer(offer.key, session.passwordManager && remember)
              }
            >
              Choose
            </button>
          </li>
        ))}
      </ul>
      {session.passwordManager && (
        <div className="onepassword-remember">
          <input
            id={`${id}-remember`}
            type="checkbox"
            checked={remember}
            disabled={waiting}
            onChange={(event) => setRemember(event.target.checked)}
          />
          <label htmlFor={`${id}-remember`}>Remember for {session.site}</label>
        </div>
      )}
      {failed}
      <div className="row">
        {forget}
        {cancel("Cancel")}
      </div>
    </>
  );
}
