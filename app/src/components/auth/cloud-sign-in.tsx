import { useEffect, useRef, useState } from "react";
import { Trademarked } from "@/components/edition/brand-name";
import { SelfHostedMarks } from "@/components/edition/self-hosted-marks";
import {
  openTeamFeatures,
  TeamFeaturesDialog,
} from "@/components/edition/team-features-dialog";
import {
  FirstVisitActions,
  FirstVisitFine,
  useInFirstVisit,
} from "@/components/onboarding/first-visit";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  hostedSignInAddress,
  keptClickDeps,
  keptSignUpClick,
  keptSignUpClickUntil,
  withoutSignUpAttribution,
} from "@/lib/auth/hosted";
import {
  inDesktopCookieMode,
  signInWithBrowser,
  windowReturnPath,
} from "@/lib/desktop/window-sign-in";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import { cn } from "@/lib/utils";

/**
 * The sign-in screen's heading on OpenBot Cloud: OpenBot, not OpenBot Cloud, since one of its
 * choices is Self-hosted.
 */
export const CLOUD_SIGN_IN_TITLE = "Sign in to OpenBot";

/**
 * The first choice, the one primary button. The hosted sign-in makes an account for an address it
 * doesn't know, and a new account starts on a free trial (no card until it ends), so the button
 * says both in its own words, with no line of its own. It names no OpenBot Cloud: Self-hosted
 * under it says the difference.
 */
export const CLOUD_SIGN_IN_ACTION = "Sign in or start a free trial";

/**
 * The second choice: OpenBot run by the company itself. Not "OpenBot for Business", since OpenBot
 * Cloud is for business too; the marks beside it say where it runs.
 */
export const SELF_HOSTED_TITLE = "Self-hosted";

/**
 * Under the ways in, apart from them: OpenBot for Business, where it runs, and its one action. The
 * line says both ways it runs, run by us or by the company itself, and leaves booking to the
 * button, where OpenBot Desktop's tile says "Your own cloud or on-prem. Book a demo.". "Our cloud",
 * not OpenBot Cloud, since the screen names no OpenBot Cloud; short enough to stay one line beside
 * the button on a phone, in Inter too (166px of the 182px the row leaves it).
 */
export const BUSINESS_TITLE = "OpenBot for Business";
export const BUSINESS_LINE = "Our cloud or self-hosted.";
export const BOOK_A_DEMO = "Book a demo";

/** The field for a company's own OpenBot, in words anybody can follow. */
export const COMPANY_ADDRESS_LABEL = "Your company's OpenBot address";
export const COMPANY_ADDRESS_HELP =
  "Ask your IT team or whoever set up OpenBot at your company for this address.";

/** How the page leaves for another OpenBot's address. A test replaces it to see where it was sent. */
export const cloudSignInDeps = {
  open: (address: string) => window.location.assign(address),
};

/**
 * The typed address of a company's own OpenBot, as an address the browser can open, or null when it
 * is not one. No scheme is read as https, as OpenBot Desktop reads it.
 */
export function companyOpenBotAddress(typed: string): URL | null {
  const trimmed = typed.trim();
  if (trimmed.length === 0 || /\s/.test(trimmed)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.hostname.length === 0) return null;
    return url;
  } catch {
    return null;
  }
}

/**
 * What OpenBot Cloud's signed-out screen offers, under its heading, as three choices: signing in to
 * OpenBot Cloud, running OpenBot yourself (Self-hosted), and going to the OpenBot your company
 * already runs.
 *
 * Signing in is the hosted sign-in (`hostedSignInAddress`), which takes any email address and makes
 * an account for somebody new, so it is the one primary button. Self-hosted is the one card, and
 * opens the app's OpenBot for Business dialog as Self-hosted OpenBot: what it is and the guide to
 * set it up yourself, beside the booking calendar OpenBot Desktop's first screen shows
 * (`shared/openbot-for-business`). Somebody whose company already runs OpenBot follows the line
 * under it, types its address, and the browser goes there, to sign in on that OpenBot.
 *
 * Only on OpenBot Cloud (`hostedSignIn`). An OpenBot a company runs itself keeps its own sign-in
 * screen, and nothing here mentions installing OpenBot on a computer.
 */
export function CloudSignIn({
  resumeUrl = window.location.origin,
}: {
  /** Where the hosted sign-in brings the browser back to (`resumeUrlFor`): home unless the sign-in screen says otherwise. */
  resumeUrl?: string;
}) {
  const [opening, setOpening] = useState(false);
  // Why the sign-in in the person's browser didn't go through, as OpenBot Desktop said it.
  const [failed, setFailed] = useState<Failure | null>(null);
  const [goingElsewhere, setGoingElsewhere] = useState(false);
  // Drawn in the new design's card (the sign-in gate's `GateCard`): OpenBot for Business goes to its foot.
  const inCard = useInFirstVisit();
  // The ad click a visitor landed with goes to the hosted sign-in on its own, and they land back
  // without it (`withoutSignUpAttribution`).
  const fromAddress = withoutSignUpAttribution(resumeUrl);
  const { returnTo } = fromAddress;
  // A landing too long to carry left its click in this tab for this return address instead (`keptSignUpClick`).
  const kept = fromAddress.attribution
    ? undefined
    : keptSignUpClickUntil(resumeUrl);
  const signInAddress = () =>
    hostedSignInAddress(
      returnTo,
      undefined,
      fromAddress.attribution ?? keptSignUpClick(resumeUrl),
    );
  // A kept click ends with its hour even on a screen left open: drawn again then, without it.
  const [, drawnAgain] = useState(0);
  const until = kept?.until;
  useEffect(() => {
    if (until === undefined) return;
    const timer = setTimeout(
      () => drawnAgain((times) => times + 1),
      Math.max(0, until - keptClickDeps.now()) + 1,
    );
    return () => clearTimeout(timer);
  }, [until]);
  /*
   * As the link is used (a click, a middle-click, a right-click to copy it), its address is the one
   * that holds then: a click kept past its hour no longer goes.
   */
  const current = (event: { currentTarget: HTMLAnchorElement }) => {
    event.currentTarget.href = signInAddress();
  };
  return (
    <div className="flex w-full flex-col">
      {/*
       * A link that looks like the primary button: the server takes the browser on to the hosted
       * sign-in and back to where sign-in would have brought them: an app's `?flow_id=` carried
       * through, else the page they were sent to sign in from (`?next=`), else home. The server
       * sends a person back only to its own origin (the server's `returnAddress`).
       */}
      <a
        aria-disabled={opening || undefined}
        className={cn(
          buttonVariants({ size: "lg" }),
          "h-10 w-full tracking-tight",
          opening && "pointer-events-none opacity-50",
        )}
        href={hostedSignInAddress(
          returnTo,
          undefined,
          fromAddress.attribution ?? kept?.attribution,
        )}
        onAuxClick={current}
        onContextMenu={current}
        onClick={(event) => {
          current(event);
          setOpening(true);
          /*
           * Inside OpenBot Desktop's window on this OpenBot's own address, the person signs in in
           * their own browser, and Desktop brings the window back signed in. A desktop app from
           * before follows the link as it always did.
           */
          if (!inDesktopCookieMode()) return;
          event.preventDefault();
          setFailed(null);
          const address = event.currentTarget.href;
          signInWithBrowser(windowReturnPath(returnTo)).then(
            (way) =>
              way === "here"
                ? cloudSignInDeps.open(address)
                : setOpening(false),
            (error: unknown) => {
              // Desktop's own sentence for why, in the sign-in screen's place for one.
              setFailed(failureOf(error, "Couldn't open sign-in. Try again."));
              setOpening(false);
            },
          );
        }}
      >
        {opening ? "Opening sign-in…" : CLOUD_SIGN_IN_ACTION}
      </a>
      {failed ? (
        <p className="mt-3 text-center text-sm text-destructive" role="alert">
          {failureSaid(failed)}
        </p>
      ) : null}
      <div className="my-6 flex items-center gap-3">
        <Separator className="flex-1" />
        <span className="text-muted-foreground text-xs">or</span>
        <Separator className="flex-1" />
      </div>
      {/*
       * Self-hosted: an outline button the size and shape of the one above, so the choices share
       * one look, set apart from signing in by the "or". Its name, and the marks of where it runs
       * on the right; it opens the dialog, where booking a demo and setting it up yourself are.
       */}
      <Button
        className="h-10 w-full justify-between px-4 tracking-tight"
        onClick={() => openTeamFeatures("sign_in", "self-hosted")}
        size="lg"
        type="button"
        variant="outline"
      >
        {SELF_HOSTED_TITLE}
        <SelfHostedMarks className="text-muted-foreground" />
      </Button>
      {goingElsewhere ? (
        <GoToCompanyOpenBot />
      ) : (
        <p className="mt-4 text-center text-muted-foreground text-sm">
          Already have OpenBot at work?{" "}
          <button
            className="underline underline-offset-4 hover:text-foreground"
            onClick={() => setGoingElsewhere(true)}
            type="button"
          >
            Go to it
          </button>
          .
        </p>
      )}
      {/*
       * OpenBot for Business, under the ways in and set apart from them, for a company weighing
       * OpenBot: Book a demo opens the dialog's OpenBot for Business page beside its booking
       * calendar. The calendar stays in the dialog, so the sign-in screen loads no scheduler for
       * the many who only came to sign in.
       */}
      {inCard ? (
        /*
         * In the new design's card, the card's foot: its line at the left, where fine print goes,
         * and Book a demo at the right, where the card's button goes.
         */
        <>
          <FirstVisitFine>
            <strong className="font-[550] text-foreground">
              <Trademarked>{BUSINESS_TITLE}</Trademarked>
            </strong>{" "}
            {BUSINESS_LINE}
          </FirstVisitFine>
          <FirstVisitActions>
            <Button
              onClick={() => openTeamFeatures("sign_in")}
              type="button"
              variant="outline"
            >
              {BOOK_A_DEMO}
            </Button>
          </FirstVisitActions>
        </>
      ) : (
        <section
          aria-labelledby="sign-in-business"
          className="mt-20 flex items-center justify-between gap-3 border-t pt-8"
        >
          <div className="flex flex-col gap-0.5">
            <h2 className="font-medium text-sm" id="sign-in-business">
              <Trademarked>{BUSINESS_TITLE}</Trademarked>
            </h2>
            <p className="text-muted-foreground text-sm">{BUSINESS_LINE}</p>
          </div>
          <Button
            onClick={() => openTeamFeatures("sign_in")}
            size="sm"
            type="button"
            variant="secondary"
          >
            {BOOK_A_DEMO}
          </Button>
        </section>
      )}
      <TeamFeaturesDialog />
    </div>
  );
}

/**
 * The address of the OpenBot a company runs itself, and the way there: the browser leaves for that
 * address, where the person signs in to their company's OpenBot. Nothing is checked from here, since
 * this page can't ask another OpenBot anything before the person is on it.
 */
function GoToCompanyOpenBot() {
  const [address, setAddress] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  // Focused as it appears: it is what the link above asked for.
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    field.current?.focus();
  }, []);
  return (
    <form
      className="mt-4 flex flex-col"
      noValidate
      onSubmit={(submission) => {
        submission.preventDefault();
        const url = companyOpenBotAddress(address);
        if (url === null) {
          setProblem(
            "Enter your company's OpenBot address, such as openbot.example.com.",
          );
          return;
        }
        if (url.origin === window.location.origin) {
          setProblem("That's OpenBot Cloud. Sign in above.");
          return;
        }
        setProblem(null);
        setLeaving(true);
        cloudSignInDeps.open(url.href);
      }}
    >
      <Label className="mb-2" htmlFor="company-openbot-address">
        <Trademarked>{COMPANY_ADDRESS_LABEL}</Trademarked>
      </Label>
      <Input
        aria-describedby={
          problem
            ? "company-openbot-help company-openbot-problem"
            : "company-openbot-help"
        }
        aria-invalid={problem ? true : undefined}
        autoCapitalize="none"
        autoComplete="url"
        autoCorrect="off"
        id="company-openbot-address"
        inputMode="url"
        onChange={(event) => {
          setAddress(event.target.value);
          setProblem(null);
        }}
        placeholder="openbot.example.com"
        ref={field}
        spellCheck={false}
        type="text"
        value={address}
      />
      <p
        className="mt-2 text-pretty text-muted-foreground text-xs"
        id="company-openbot-help"
      >
        <Trademarked>{COMPANY_ADDRESS_HELP}</Trademarked>
      </p>
      {problem ? (
        <p
          className="mt-2 text-destructive text-sm"
          id="company-openbot-problem"
          role="alert"
        >
          <Trademarked>{problem}</Trademarked>
        </p>
      ) : null}
      <Button
        className="mt-2 h-10 w-full tracking-tight"
        disabled={leaving || address.trim().length === 0}
        size="lg"
        type="submit"
        variant="outline"
      >
        {leaving ? (
          "Opening…"
        ) : (
          <Trademarked>Go to your company's OpenBot</Trademarked>
        )}
      </Button>
    </form>
  );
}
