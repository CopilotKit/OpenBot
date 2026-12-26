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
      /** No offers, and a matching login was read and has no password (any other was gone). */
      noneWithPassword: boolean;
    }
  /**
   * Why nothing was filled, in one of the desktop's fixed sentences: from the desktop, for a
   * 1Password refusal while the account step was shown or a confirmation it could not show; or
   * built by the page (`unreadSession`, fill 0) when the desktop refused to give the session.
   */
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
      need("noneWithPassword", isBoolean);
      // The desktop says none has a password only when it offers none: both at once is no session.
      if (
        said.noneWithPassword === true &&
        Array.isArray(offers) &&
        offers.length > 0
      )
        failed.push("noneWithPassword is true with offers");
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

/**
 * Why a command failed: what to log, and the desktop's own sentence for the person when its
 * refusal gives one (`{"sentence": …}`, as every picker command refuses for the person: an account,
 * fills turned off, a Forget that could not be written), or "" for a fault the page only logs.
 */
type Refused = { problem: string; sentence: string };

/** The sentence a desktop refusal gives for the person, or "" when it gives none. */
function sentenceOf(error: unknown): string {
  if (typeof error !== "object" || error === null) return "";
  const { sentence } = error as Record<string, unknown>;
  return isString(sentence) ? sentence : "";
}

/**
 * What the page shows once the session cannot be read: the desktop's own sentence when its
 * refusal gives one (fills turned off, say), so the window says why; otherwise that the fill ended.
 */
const unreadSession = (sentence: string): PickSession =>
  sentence === "" ? CLOSED : { fill: 0, step: "refused", sentence };

/** Asks the desktop `command`; resolves to the session it shows, or rejects with `Refused`. */
async function ask(
  command: "onepassword_session" | keyof Answers,
  args?: Answers[keyof Answers],
): Promise<PickSession> {
  let reply: unknown;
  try {
    reply = await invoke<unknown>(command, args);
  } catch (error) {
    throw {
      problem: `was refused: ${said(error)}`,
      sentence: sentenceOf(error),
    } satisfies Refused;
  }
  const problem = unreadable(reply);
  if (problem !== null)
    throw {
      problem: `answered with no session: ${problem}`,
      sentence: "",
    } satisfies Refused;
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
  // The answer the desktop refused while it still shows the step answered: that step stays as the
  // person left it, and says so, in the desktop's own sentence when it gave one.
  const [refused, setRefused] = useState<{
    what: "continue" | "forget";
    sentence: string;
  } | null>(null);
  // Set at once, before React draws `waiting`: an Enter or a click in between sends nothing more.
  const inFlight = useRef(false);

  const show = (session: PickSession) =>
    setView((last) => ({ session, shown: (last?.shown ?? 0) + 1 }));

  // The session the desktop shows now; the fill has ended when even that cannot be read.
  const reread = () =>
    ask("onepassword_session").then(show, ({ problem, sentence }: Refused) => {
      report("onepassword_session", problem);
      show(unreadSession(sentence));
    });

  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once per load.
  useEffect(() => {
    let active = true;
    ask("onepassword_session").then(
      (session) => active && show(session),
      ({ problem, sentence }: Refused) => {
        if (!active) return;
        report("onepassword_session", problem);
        show(unreadSession(sentence));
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
    setRefused(null);
    ask(command, args)
      .then(show, ({ problem, sentence }: Refused) => {
        report(command, problem);
        // A refused answer does not say what the desktop shows now: ask. While it still shows the
        // step the person answered, that step stays as it was and says the answer failed. A Forget
        // keeps this fill's pick for this site (the person may pick, or try again). A Continue keeps
        // this fill's account step with the account the person typed, which a fresh step would
        // replace with the one on record. Otherwise the page shows what the desktop shows now.
        const stays =
          command === "onepassword_forget"
            ? (now: PickSession) => {
                const { fill, site } = args as Answers["onepassword_forget"];
                return (
                  now.fill === fill && now.step === "pick" && now.site === site
                );
              }
            : command === "onepassword_begin_answer" &&
                (args as Answers["onepassword_begin_answer"]).account !== null
              ? (now: PickSession) =>
                  now.fill === args.fill && now.step === "begin"
              : null;
        if (stays === null) return reread();
        return ask("onepassword_session").then(
          (now) => {
            if (stays(now))
              setRefused({
                what: command === "onepassword_forget" ? "forget" : "continue",
                sentence,
              });
            else show(now);
          },
          ({ problem: again, sentence: why }: Refused) => {
            report("onepassword_session", again);
            show(unreadSession(why));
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
            continueFailed={
              refused?.what === "continue" ? refused.sentence : null
            }
            onChangeAccount={() => setRefused(null)}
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
            forgetFailed={refused?.what === "forget" ? refused.sentence : null}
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
  continueFailed,
  onChangeAccount,
  onAnswer,
}: {
  session: Extract<PickSession, { step: "begin" }>;
  waiting: boolean;
  /**
   * The desktop refused the last Continue and still shows this step: its own sentence for the
   * person, or "" when it gave none.
   */
  continueFailed: string | null;
  /**
   * The person chose to type another account, or edited the one typed: a refusal of the last one
   * no longer applies.
   */
  onChangeAccount: () => void;
  onAnswer: (account: string | null) => void;
}) {
  const id = useId();
  // The desktop alone judges an account name (`desktop_onepassword.rs`): the account on record is
  // shown and sent exactly as the desktop gives it, and a typed one exactly as typed.
  const onRecord = session.account ?? "";
  const [account, setAccount] = useState(onRecord);
  // With an account on record the window shows it, with Continue focused, so Enter continues with
  // that account. "Use a different account" clears it and shows the field. The window itself stays:
  // it is the person's own click before 1Password is asked anything (D7).
  const [changing, setChanging] = useState(onRecord === "");
  const field = useRef<HTMLInputElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  // Continue is disabled while the desktop waits, which drops the focus; it comes back once the
  // wait ends, so a keyboard or screen-reader user keeps their place.
  useEffect(() => {
    if (!waiting) (changing ? field.current : next.current)?.focus();
  }, [changing, waiting]);
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        // Continue holds only for an empty field, which the desktop would refuse too: any other
        // account goes as typed, and the desktop says when it will not take one.
        if (account) onAnswer(account);
      }}
    >
      <p className="lede">
        Sign in to <strong>{session.site}</strong> with a login from 1Password.
      </p>
      <p className="footnote onepassword-requested-by">
        Requested by the OpenBot on {session.requestedBy}
      </p>
      {changing ? (
        <div className="field">
          <label htmlFor={`${id}-account`}>Which 1Password account?</label>
          <input
            ref={field}
            id={`${id}-account`}
            type="text"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={account}
            readOnly={waiting}
            aria-describedby={`${id}-help`}
            onChange={(event) => {
              setAccount(event.target.value);
              // A refusal was of the account as it was: once the person edits it, it no longer
              // applies, with or without "Use a different account" on screen.
              onChangeAccount();
            }}
          />
          <p id={`${id}-help`} className="footnote">
            The name at the top of 1Password's sidebar, like the one you sign in
            to for work.
          </p>
        </div>
      ) : (
        <p className="onepassword-account">
          1Password account: <strong>{account}</strong>
        </p>
      )}
      {continueFailed !== null && (
        <p className="onepassword-error" role="alert">
          {continueFailed ||
            "Couldn't continue. Try again, or close this window."}
        </p>
      )}
      {/* Always drawn, empty while nothing waits: a live region is announced when its text
          changes, and often not when it arrives with its text. */}
      <p className="footnote onepassword-waiting" role="status">
        {waiting ? "Waiting for 1Password…" : ""}
      </p>
      <div className="row">
        <button ref={next} type="submit" disabled={waiting || !account}>
          Continue
        </button>
        {!changing && (
          <button
            type="button"
            className="quiet"
            disabled={waiting}
            onClick={() => {
              setAccount("");
              setChanging(true);
              onChangeAccount();
            }}
          >
            Use a different account
          </button>
        )}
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
  /**
   * Null unless the desktop refused the last Forget and still shows this pick: then its own
   * sentence for the person, or "" when its refusal gave none.
   */
  forgetFailed: string | null;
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
  const failed = forgetFailed !== null && (
    <p className="onepassword-error" role="alert">
      {forgetFailed || `Couldn't forget the login for ${session.site}.`}
    </p>
  );
  if (session.offers.length === 0)
    return (
      <>
        <p className="lede">
          {session.noneWithPassword ? (
            <>1Password has no login with a password for {session.site}.</>
          ) : (
            <>1Password has no login saved for {session.site}.</>
          )}
        </p>
        <p className="footnote">
          If you sign in to this site with Google or another provider, close
          this and use Take over on the sign-in form instead.
        </p>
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
