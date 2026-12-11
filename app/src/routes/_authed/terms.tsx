import { useMutation, useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  redirect,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { motion, useReducedMotionConfig } from "motion/react";
import * as React from "react";
import { useSignOut } from "@/components/app-sidebar/use-sign-out";
import {
  FollowSystemMotion,
  Part,
  Reveal,
  STEP_FADE_MS,
  STEP_HERE,
  STEP_LEAVING,
  Stage,
  useSequence,
} from "@/components/onboarding/stage";
import { TextEffect } from "@/components/onboarding/text-effect";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Item, ItemContent, ItemMedia } from "@/components/ui/item";
import { ClientError } from "@/lib/client";
import { appConfig } from "@/lib/generated/application-config";
import { loadFailure } from "@/lib/load-failure";
import { prefetchOnboardingFacts } from "@/lib/onboarding/facts";
import { acceptServiceTermsMutationOptions } from "@/lib/service-terms/mutations";
import {
  afterTerms,
  type ServiceTerms,
  serviceTermsQueryOptions,
  serviceTermsRequired,
} from "@/lib/service-terms/queries";
import { queryClient } from "@/query-client";

const PRODUCT = appConfig.brand.productName;

export const Route = createFileRoute("/_authed/terms")({
  /*
   * `?next=` is where the person was headed when the gate brought them here, and where agreeing
   * takes them (`afterTerms` follows only a path in this app). Named even when absent, so a key
   * left out never keeps whatever was typed into the address.
   */
  validateSearch: (search: Record<string, unknown>): { next?: string } => ({
    next: typeof search.next === "string" ? search.next : undefined,
  }),
  // Somebody with nothing to agree to has no business here: on to where they were headed.
  beforeLoad: async ({ context, search }) => {
    if (!(await serviceTermsRequired(context.queryClient)))
      throw redirect({ href: afterTerms(search.next), replace: true });
  },
  component: () => (
    <FollowSystemMotion>
      <TermsScreen />
    </FollowSystemMotion>
  ),
});

/**
 * THE TERMS, BEFORE ANYTHING ELSE. On OpenBot Cloud a person agrees to the Terms of Service and the
 * Acceptable Use Policy before they use it, and again whenever the version changes. The signed-in
 * gate (`_authed`) sends them here from anywhere until they do.
 *
 * Drawn as onboarding's first screen, on its stage, so it reads as the start of signing up. A first
 * agreement brings in, one after another: "Welcome to OpenBot", the training line struck out (a
 * `del`, so a screen reader reads it as deleted), the terms card, and the promise under it. A
 * person who agreed to an earlier version is told the terms changed, and sees only the card.
 *
 * The box starts unticked and Continue waits for it. Both names open in a new tab, which OpenBot
 * Desktop opens in the person's browser. Sign out is the way out for somebody who won't agree.
 *
 * The tick is for one version: it is kept as the version ticked, so terms that change while the
 * screen is open (the server refuses with SERVICE_TERMS_CHANGED, and the terms are read again)
 * show unticked, with the server's sentence saying why.
 *
 * Once the server says there is nothing left to agree to, the person goes on to where they were
 * headed, or home, which hands a new person to onboarding as before.
 *
 * ONE FLOW WITH ONBOARDING. After Continue the screen stays up and fades out, as one onboarding
 * step does before the next, while the page that comes next is loaded and onboarding's answers
 * are asked. Only then does it move on, so the next page is drawn at once and no empty page shows
 * between the two. Somebody who opens the screen with nothing left to agree to moves on at once.
 */
function TermsScreen() {
  const navigate = useNavigate();
  const router = useRouter();
  const reduce = useReducedMotionConfig() ?? false;
  const { next } = Route.useSearch();
  const terms = useQuery(serviceTermsQueryOptions());
  const accept = useMutation(acceptServiceTermsMutationOptions(queryClient));
  const signOut = useSignOut();
  const [agreedTo, setAgreedTo] = React.useState<string | null>(null);
  // Continue was pressed on this screen: agreeing then fades the screen out before moving on.
  const [pressed, setPressed] = React.useState(false);

  const agreed = terms.data?.acceptanceNeeded === false;
  const leaving = agreed && pressed;
  React.useEffect(() => {
    if (!agreed) return;
    const to = afterTerms(next);
    if (!pressed) {
      void navigate({ href: to, replace: true });
      return;
    }
    const preload = (href: string) => {
      const url = new URL(href, window.location.origin);
      return router.preloadRoute({
        to: url.pathname,
        search: () => Object.fromEntries(url.searchParams),
      });
    };
    let stale = false;
    void Promise.all([
      new Promise((done) => setTimeout(done, reduce ? 0 : STEP_FADE_MS)),
      // Neither is needed to move on: a failed read is asked again, and said, on the next page.
      prefetchOnboardingFacts(queryClient).catch(() => undefined),
      preload(to).catch(() => undefined),
    ]).then(() => {
      if (!stale) void navigate({ href: to, replace: true });
    });
    return () => {
      stale = true;
    };
  }, [agreed, pressed, navigate, next, reduce, router]);

  /*
   * Somebody who agreed to an earlier version is told what changed, not welcomed again. Decided by
   * the first answer: agreeing here sets `accepted`, and the screen fading out keeps its look.
   */
  const firstAnswer = React.useRef<boolean | null>(null);
  if (terms.data && firstAnswer.current === null)
    firstAnswer.current = Boolean(terms.data.accepted);
  const changed = firstAnswer.current ?? false;
  const { shown, next: then } = useSequence(changed ? 1 : 4);

  if (terms.isPending || (agreed && !pressed)) return null;

  const current = terms.data?.current ?? null;
  const checked = current !== null && agreedTo === current.version;

  const failed = terms.error && !terms.data;
  const notice = failed ? (
    <div className="flex flex-col items-start gap-1">
      <p className="text-sm text-destructive" role="alert">
        {loadFailure(
          terms.error,
          "Couldn't load the terms. Try again to continue.",
        )}
      </p>
      <Button
        disabled={terms.isFetching}
        onClick={() => void terms.refetch()}
        size="sm"
        variant="ghost"
      >
        Try again
      </Button>
    </div>
  ) : accept.error ? (
    <p className="text-sm text-destructive" role="alert">
      {refusalSentence(accept.error)}
    </p>
  ) : null;

  const card = (
    <Card className="gap-4 p-4 text-left sm:p-5" data-terms-card="">
      {changed ? (
        <p className="text-sm text-pretty text-muted-foreground">
          Read the new version and agree to it to keep using {PRODUCT}.
        </p>
      ) : null}
      {current ? (
        <AgreeBox
          checked={checked}
          current={current}
          onChange={(next) => {
            accept.reset();
            setAgreedTo(next ? current.version : null);
          }}
        />
      ) : null}
      {notice}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          data-onboarding-secondary=""
          disabled={signOut.pending}
          onClick={signOut.run}
          variant="ghost"
        >
          {signOut.pending ? "Signing out…" : "Sign out"}
        </Button>
        <Button
          data-onboarding-primary=""
          disabled={!checked || accept.isPending || leaving}
          onClick={() => {
            if (!current || !checked) return;
            setPressed(true);
            accept.mutate(current.version);
          }}
        >
          Continue
        </Button>
      </div>
    </Card>
  );

  return (
    // Outside `_app` like onboarding: no sidebar and no app frame until the person is in.
    <motion.div
      animate={leaving ? STEP_LEAVING : STEP_HERE}
      className="min-h-dvh w-full bg-background"
      data-terms-screen=""
      initial={false}
      transition={
        reduce
          ? { duration: 0 }
          : { duration: STEP_FADE_MS / 1000, ease: "easeIn" }
      }
    >
      <Stage>
        {changed ? (
          <div className="flex flex-col gap-6">
            <h1 className="text-3xl font-semibold tracking-tight">
              The terms have changed
            </h1>
            {card}
          </div>
        ) : (
          <div className="flex flex-col gap-6">
            <TextEffect
              as="h1"
              className="text-3xl font-semibold tracking-tight sm:text-4xl"
              onStarted={then}
              text={`Welcome to ${PRODUCT}`}
            />
            <Part shown={shown(1)}>
              <StruckLine onDone={then} />
            </Part>
            <Part shown={shown(2)}>
              <Reveal onShown={then}>{card}</Reveal>
            </Part>
            <Part shown={shown(3)}>
              <TextEffect
                className="text-lg text-pretty"
                text="We'll never sell your data or use it for training purposes."
              />
            </Part>
          </div>
        )}
      </Stage>
    </motion.div>
  );
}

/**
 * "Give us permission to train AI models with your data", fading in word by word, then struck
 * through by a line drawn across it, as the words go gray. A `del`, so a screen reader reads it as
 * deleted; the line is drawn rather than the browser's own, so it can come in after the words.
 * The prototype's beats: the strike 0.3s after the words settle, drawn in 0.8s, and the next part
 * a second after it starts.
 */
const STRIKE_AFTER_MS = 300;
const STRIKE_S = 0.8;
const STRIKE_NEXT_MS = 1000;

function StruckLine({ onDone }: { onDone: () => void }) {
  const reduce = useReducedMotionConfig() ?? false;
  const [said, setSaid] = React.useState(false);
  const [strike, setStrike] = React.useState(false);
  const done = React.useRef(onDone);
  done.current = onDone;
  React.useEffect(() => {
    if (!said) return;
    const timer = setTimeout(
      () => setStrike(true),
      reduce ? 0 : STRIKE_AFTER_MS,
    );
    return () => clearTimeout(timer);
  }, [said, reduce]);
  React.useEffect(() => {
    if (!strike) return;
    // A timer, not the line's animation end, as for the words.
    const timer = setTimeout(() => done.current(), reduce ? 0 : STRIKE_NEXT_MS);
    return () => clearTimeout(timer);
  }, [strike, reduce]);
  return (
    <del
      className={`relative self-start text-xl no-underline transition-colors duration-600 ${strike ? "text-muted-foreground" : "text-foreground"}`}
    >
      <TextEffect
        as="p"
        onDone={() => setSaid(true)}
        text="Give us permission to train AI models with your data"
      />
      <motion.span
        animate={{ scaleX: strike ? 1 : 0 }}
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-[58%] h-0.5 origin-left bg-current"
        initial={false}
        transition={{
          duration: reduce ? 0 : STRIKE_S,
          ease: [0.6, 0, 0.2, 1],
        }}
      />
    </del>
  );
}

/**
 * The one control: a tickbox and the sentence it agrees to, in an outlined row. The sentence is the tickbox's label, so pressing it ticks the box; the two names are
 * links inside it, which open their page and leave the box as it was.
 */
function AgreeBox({
  current,
  checked,
  onChange,
}: {
  current: NonNullable<ServiceTerms["current"]>;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  // Each name kept on one line, so a narrow screen never breaks one in two.
  const link =
    "font-medium whitespace-nowrap text-foreground underline underline-offset-4 hover:text-primary";
  return (
    <Item className="text-left" size="sm" variant="outline">
      <ItemMedia className="self-start pt-0.5">
        <Checkbox
          aria-required
          checked={checked}
          data-terms-agree=""
          id="terms-agree"
          onCheckedChange={(next) => onChange(next === true)}
        />
      </ItemMedia>
      <ItemContent>
        <label
          className="text-sm leading-snug text-pretty cursor-pointer"
          htmlFor="terms-agree"
        >
          I agree to the{" "}
          <a
            className={link}
            href={current.termsOfServiceUrl}
            rel="noreferrer"
            target="_blank"
          >
            Terms of Service
          </a>{" "}
          and{" "}
          <a
            className={link}
            href={current.acceptableUseUrl}
            rel="noreferrer"
            target="_blank"
          >
            Acceptable Use Policy
          </a>
        </label>
      </ItemContent>
    </Item>
  );
}

/**
 * What a refused agreement says. Terms that changed while the screen was open are said in the
 * server's own sentence, over the new version; anything else in the screen's own words.
 */
function refusalSentence(error: Error): string {
  if (error instanceof ClientError && error.code === "SERVICE_TERMS_CHANGED")
    return error.message;
  return "Couldn't save that you agreed. Try again.";
}
