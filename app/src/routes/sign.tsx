import { useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { motion, useReducedMotion } from "motion/react";
import { useState } from "react";
import { OpenBotOrb } from "@/components/agents/openbot-orb";
import {
  CLOUD_SIGN_IN_TITLE,
  CloudSignIn,
} from "@/components/auth/cloud-sign-in";
import { NativeSignedOut } from "@/components/auth/native-signed-out";
import { ProviderLogo } from "@/components/auth/provider-logo";
import { Trademarked } from "@/components/edition/brand-name";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  providerName,
  signInWith,
  signInWithEmailDomain,
} from "@/lib/auth/client";
import {
  resumeUrlFor,
  type ShellReturnSearch,
  shellHandoffPathFor,
  signInReturnPath,
  signInReturnUrlFor,
  verifierPathFor,
} from "@/lib/auth/resume";
import {
  signInWithBrowser,
  startsWindowSignIn,
  windowReturnPath,
} from "@/lib/desktop/window-sign-in";
import { appConfig } from "@/lib/generated/application-config";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import { EASE_OUT } from "@/lib/motion";
import { nativeShell } from "@/lib/native-shell/shell";
import { inNoOrganization } from "@/lib/organizations/in-no-organization";
import { searchText, searchTextEntry } from "@/lib/search-text";
import { cn } from "@/lib/utils";
import {
  type AuthProviderId,
  authProvidersQueryOptions,
  signedInUser,
} from "../lib/auth/queries";

const ENTRANCE_SECONDS = 0.4;
const ENTRANCE_STAGGER_SECONDS = 0.08;
const ENTRANCE_OFFSET = "translateY(12px)";

/**
 * The Apple button, held to Apple's rules for a custom Sign in with Apple button (Human Interface
 * Guidelines, Sign in with Apple). The fill is white and the logo and title black, in both themes:
 * on the light page it is Apple's "white with outline" style, and on the dark page Apple's "white"
 * style, with the same thin outline as the buttons beside it, a stroke Apple allows. Apple never
 * allows a dark grey fill or a coloured title, so hovering, pressing and waiting keep those colours;
 * hovering darkens the outline instead. The title stays "Continue with Apple" while Apple opens,
 * since Apple allows no other title. Its size, shape and spacing are the other buttons', which Apple
 * allows too.
 */
const APPLE_BUTTON =
  "bg-white text-black hover:bg-white hover:text-black hover:border-black/40 aria-expanded:bg-white aria-expanded:text-black disabled:opacity-100";

export const Route = createFileRoute("/sign")({
  /*
   * `?flow_id=` is the handle a brokered authorization arrived with, sent here when its session had
   * lapsed. It is a value to carry back, never a place to go: see `resumeUrlFor`.
   *
   * READ AS TEXT WHATEVER THE ROUTER PARSED IT INTO, which is what `searchText` is for: a handle
   * made of digits arrives here as a number and a JSON-shaped one as an object, so a `typeof`
   * guard would drop the correlation for whichever handles the vendor's generator happens to emit
   * — working in testing and losing the return leg's binding in production.
   *
   * The key is omitted rather than set to undefined, for the reason the connected-accounts screen
   * gives for `?connected=`: present-but-undefined makes `search` a required prop on every Link to
   * this route, which is a lot of ripple for a parameter only the verifier sets.
   *
   * `?next=` is the page the signed-in gate sent somebody here from, which sign-in brings them back
   * to. Kept only when it is a path on this app (`signInReturnPath`); anything else is dropped here,
   * and they land on home as before.
   *
   * `shell_challenge`, `shell_platform` and `shell_callback` are what the server hands a phone app's
   * sign-in sheet landing here (`shellHandoffPathFor`): values too, checked before any is used.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    flow_id?: string;
    next?: string;
    "native-sign-in"?: string;
  } & ShellReturnSearch => {
    const next = signInReturnPath(searchText(search.next));
    return {
      ...searchTextEntry("flow_id", search.flow_id),
      ...(next ? { next } : {}),
      ...searchTextEntry("native-sign-in", search["native-sign-in"]),
      ...searchTextEntry("shell_challenge", search.shell_challenge),
      ...searchTextEntry("shell_platform", search.shell_platform),
      ...searchTextEntry("shell_callback", search.shell_callback),
    };
  },
  beforeLoad: async ({ context, search }) => {
    // Somebody signed in to no organization signs in like anybody: signing in again is how they come back once added.
    const user = await signedInUser(context.queryClient).catch((error) => {
      if (inNoOrganization(error)) return null;
      throw error;
    });
    if (user) {
      /*
       * Signed in already, so the handle has nowhere to be lost between here and the verifier.
       *
       * `href` rather than `to` because the verifier is an API path, not a router route — and
       * `reloadDocument` because of what follows from that. A redirect the router is left to
       * handle is a navigation INSIDE the app: it resolves the href against the route tree, finds
       * nothing (there is no route for `/api/…`, and there cannot be — the verifier is served by
       * the server, not this build), and `__root.tsx` sends an address it does not know home. The
       * person who was part-way through connecting an app would be dropped on the home screen with
       * the authorization they started abandoned and nothing said about it, because no request for
       * the verifier was ever made. `reloadDocument` makes this a document navigation, which is
       * the only kind that leaves the app and therefore the only kind that arrives.
       */
      // A phone app's sign-in sheet goes on to the hand-off, the same way and for the same reason.
      const onward =
        shellHandoffPathFor(search) ?? verifierPathFor(search.flow_id);
      // Signed in already (in another tab, say): straight on to the page they were sent here from.
      const next = signInReturnPath(search.next);
      /*
       * OpenBot Desktop's sign-in in this browser (`/api/auth/window/sign-in?…`), which the server
       * sent here to sign in first: the server's own address, so a document navigation, as the
       * verifier's is above. Only that path: any other `next` stays a page of this app.
       */
      const windowSignIn = next !== undefined && startsWindowSignIn(next);
      throw onward
        ? redirect({ href: onward, reloadDocument: true })
        : windowSignIn
          ? redirect({ href: next, reloadDocument: true, replace: true })
          : next
            ? redirect({ href: next, replace: true })
            : redirect({ to: "/" });
    }
    // The phone app's native shell signs in on its own screen: nothing of this one is drawn.
    if (signsInNatively(search)) return;
    // Loaded here so the screen paints with its buttons rather than painting empty and then
    // growing them, which reads as "no providers" for exactly as long as the request takes.
    await context.queryClient.ensureQueryData(authProvidersQueryOptions());
  },
  component: SignRoute,
});

/**
 * Whether the phone app's native shell shows the sign-in, on its own screen, in place of this one
 * (`components/auth/native-signed-out.tsx`). `?native-sign-in=web` asks for this screen anyway: the
 * shell's way back to the web sign-in when its own can't be used.
 */
export function signsInNatively(search: {
  "native-sign-in"?: string;
}): boolean {
  return nativeShell() !== null && search["native-sign-in"] !== "web";
}

function SignRoute() {
  const search = Route.useSearch();
  return signsInNatively(search) ? <NativeSignedOut /> : <SignScreen />;
}

function SignScreen() {
  const search = Route.useSearch();
  // Where every way in below brings the browser back: the phone app's hand-off, else the app's
  // flow, else the page they were on, else home.
  const returnUrl = signInReturnUrlFor(window.location.origin, search);
  // Without the phone app's hand-off: where OpenBot Desktop's window and OpenBot Cloud's own screen
  // come back to. Neither is a phone app's sign-in sheet, so the sheet's values never move them.
  const resumeUrl = resumeUrlFor(
    window.location.origin,
    search.flow_id,
    search.next,
  );
  // Which provider is being opened, rather than whether one is: with three buttons, a single
  // boolean would put "Opening…" on all of them.
  const [opening, setOpening] = useState<AuthProviderId | "sso" | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const { data: options } = useQuery(authProvidersQueryOptions());
  const providers = options?.providers ?? [];
  // OpenBot Cloud: its own screen (`CloudSignIn`), and none of the ways in below.
  const hosted = options?.hosted === true;
  const [email, setEmail] = useState("");

  /**
   * Inside OpenBot Desktop's window on this OpenBot's own address, every way in signs in in the
   * person's own browser instead (Google refuses this window), and Desktop brings the window back
   * signed in (`lib/desktop/window-sign-in.ts`). True when Desktop took it. Anywhere else, and in a
   * desktop app from before, false: the sign-in happens here as it always did.
   */
  async function signedInInBrowser(): Promise<boolean> {
    if ((await signInWithBrowser(windowReturnPath(resumeUrl))) === "here")
      return false;
    setOpening(null);
    return true;
  }

  /**
   * Sign in through whichever identity provider covers this address.
   *
   * No password is asked for and none is checked here: only the part after the @ is used, to decide
   * which registered provider to hand somebody to.
   */
  async function handleDomainSignIn(submission: React.FormEvent) {
    submission.preventDefault();
    setError(null);
    setOpening("sso");

    try {
      if (await signedInInBrowser()) return;
      await signInWithEmailDomain(email, undefined, returnUrl);
    } catch (caughtError) {
      setError(
        failureOf(
          caughtError,
          "No company sign-in is set up for that address. Check the address, or ask an admin to set it up.",
        ),
      );
      setOpening(null);
    }
  }

  async function handleSignIn(provider: AuthProviderId) {
    setError(null);
    setOpening(provider);

    try {
      if (await signedInInBrowser()) return;
      await signInWith(provider, undefined, returnUrl);
    } catch (caughtError) {
      setError(
        failureOf(
          caughtError,
          `Couldn't open ${providerName(provider)} sign-in. Try again.`,
        ),
      );
      setOpening(null);
    }
  }

  const providerButtons = (
    <div className="flex flex-col gap-2">
      {providers.map((provider) => (
        /*
         * Every provider gets the same button, and it is the light-themed outline one
         * rather than the app's filled primary. Google's guidelines require their button be
         * at least as prominent as any other sign-in option and specify its fill and
         * stroke, so making one provider the loud one would break that for the others. The
         * same size and weight throughout is also the honest presentation: a deployment
         * that configured three has three, and none of them is the recommended one.
         */
        <Button
          aria-busy={opening === provider ? true : undefined}
          className={cn(
            "h-10 w-full justify-start gap-3 px-3 tracking-tight",
            provider === "apple" && APPLE_BUTTON,
          )}
          disabled={opening !== null}
          key={provider}
          onClick={() => handleSignIn(provider)}
          size="lg"
          variant="outline"
        >
          <ProviderLogo provider={provider} />
          {/* Centred against the button, not against the space left of the mark. */}
          <span className="flex-1 text-center">
            {opening === provider && provider !== "apple"
              ? `Opening ${providerName(provider)}…`
              : `Continue with ${providerName(provider)}`}
          </span>
          {/* Balances the mark so the label sits in the middle of the button. */}
          <span aria-hidden="true" className="size-4.5 shrink-0" />
        </Button>
      ))}
    </div>
  );

  const prefersReducedMotion = useReducedMotion();
  const hidden = {
    opacity: 0,
    ...(prefersReducedMotion ? {} : { transform: ENTRANCE_OFFSET }),
  };
  const shown = {
    opacity: 1,
    ...(prefersReducedMotion ? {} : { transform: "translateY(0px)" }),
  };

  return (
    <div className="flex min-h-dvh w-full flex-col items-center pb-24">
      <motion.div
        animate="shown"
        className="my-auto flex w-full max-w-82 flex-col items-center p-4"
        initial="hidden"
        variants={{
          hidden: {},
          shown: { transition: { staggerChildren: ENTRANCE_STAGGER_SECONDS } },
        }}
      >
        <motion.div
          transition={{ duration: ENTRANCE_SECONDS, ease: EASE_OUT }}
          variants={{ hidden, shown }}
          className="flex items-center justify-center"
        >
          <OpenBotOrb size="56px" />
        </motion.div>
        <motion.h1
          className="text-2xl font-medium tracking-tight text-center text-balance mt-8"
          transition={{ duration: ENTRANCE_SECONDS, ease: EASE_OUT }}
          variants={{ hidden, shown }}
        >
          {hosted ? (
            <Trademarked>{CLOUD_SIGN_IN_TITLE}</Trademarked>
          ) : (
            `Sign in to ${appConfig.brand.productName}`
          )}
        </motion.h1>
        <motion.div
          className="mt-8 w-full"
          transition={{ duration: ENTRANCE_SECONDS, ease: EASE_OUT }}
          variants={{ hidden, shown }}
        >
          {/*
           * OpenBot Cloud (`hostedSignIn`, true only where organizations come from OpenBot Cloud's
           * own sign-in) has a screen of its own: sign in, Self-hosted, or a company's own OpenBot.
           * Every other OpenBot keeps the ways in it was set up with, below.
           */}
          {hosted ? (
            <CloudSignIn resumeUrl={resumeUrl} />
          ) : (
            <>
              {options?.ssoRequired ? (
                <p className="mb-3 text-center text-sm text-muted-foreground">
                  Your organization requires you to sign in with your company
                  account.
                </p>
              ) : null}
              {providers.length > 0 && !options?.ssoRequired ? (
                providerButtons
              ) : options?.sso || options?.ssoRequired ? null : (
                <p className="text-center text-sm text-muted-foreground">
                  Sign-in isn't set up yet. An admin has to set it up first.
                </p>
              )}
              {/*
               * The way in for a company that runs its own identity provider.
               *
               * Below the buttons, because a deployment with both has more people arriving through the
               * buttons: the registered providers are for the companies whose IdP was added by hand.
               */}
              {options?.sso ? (
                <form className="mt-3" onSubmit={handleDomainSignIn}>
                  {providers.length > 0 ? (
                    <div className="mb-3 flex items-center gap-3">
                      <Separator className="flex-1" />
                      <span className="text-muted-foreground text-xs">or</span>
                      <Separator className="flex-1" />
                    </div>
                  ) : null}
                  <Input
                    aria-label="Work email"
                    autoComplete="email"
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="you@company.com"
                    required
                    type="email"
                    value={email}
                  />
                  <Button
                    className="mt-2 h-auto min-h-10 w-full whitespace-normal py-2 tracking-tight"
                    disabled={opening !== null || email.trim().length === 0}
                    size="lg"
                    type="submit"
                    variant="outline"
                  >
                    {opening === "sso"
                      ? "Opening…"
                      : "Continue with your company account"}
                  </Button>
                </form>
              ) : null}
              {/* The administrators' audited break-glass while SSO is required; everybody else is refused. */}
              {options?.ssoRequired && providers.length > 0 ? (
                <details className="mt-4 text-sm">
                  <summary className="cursor-pointer text-center text-muted-foreground">
                    Admin sign-in
                  </summary>
                  <div className="mt-3">{providerButtons}</div>
                </details>
              ) : null}
              {error ? (
                <p className="mt-3 text-sm text-destructive" role="alert">
                  {failureSaid(error)}
                </p>
              ) : null}
            </>
          )}
        </motion.div>
      </motion.div>
    </div>
  );
}
