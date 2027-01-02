import { useMutation, useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  redirect,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { motion, useReducedMotionConfig } from "motion/react";
import * as React from "react";
import {
  FirstVisitActions,
  FirstVisitFine,
  useDesignKnown,
  useInFirstVisit,
} from "@/components/onboarding/first-visit";
import { PageSignOut } from "@/components/onboarding/page-sign-out";
import {
  FollowSystemMotion,
  STEP_FADE_MS,
  STEP_HERE,
  STEP_LEAVING,
  Stage,
} from "@/components/onboarding/stage";
import { StepBack, StepHeading } from "@/components/onboarding/step-content";
import { useStepTracking } from "@/components/onboarding/use-step-tracking";
import { WelcomeContent } from "@/components/onboarding/welcome-content";
import { WorkspacePreview } from "@/components/onboarding/workspace-preview";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Item, ItemContent, ItemMedia } from "@/components/ui/item";
import { currentUserQueryOptions, needsOnboarding } from "@/lib/auth/queries";
import { ClientError } from "@/lib/client";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { appConfig } from "@/lib/generated/application-config";
import { loadFailure } from "@/lib/load-failure";
import { startOnboardingVisit } from "@/lib/onboarding/attempt";
import { prefetchOnboardingFacts } from "@/lib/onboarding/facts";
import { trackOnboarding } from "@/lib/onboarding/telemetry";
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
 * A first agreement follows the product introduction in the same split layout. Someone who
 * agreed to an earlier version sees the updated terms directly.
 *
 * The box starts unticked and Continue waits for it. Both names open in a new tab, which OpenBot
 * Desktop opens in the person's browser. The page's Sign out, at its top right (`PageSignOut`), is
 * the way out for somebody who won't agree.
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
  const designKnown = useDesignKnown();
  const accept = useMutation(acceptServiceTermsMutationOptions(queryClient));
  const [agreedTo, setAgreedTo] = React.useState<string | null>(null);
  // Continue was pressed on this screen: agreeing then fades the screen out before moving on.
  const [showAgreement, setShowAgreement] = React.useState(false);
  const [pressed, setPressed] = React.useState(false);
  const startButton = React.useRef<HTMLButtonElement>(null);
  const agreementHeading = React.useRef<HTMLHeadingElement>(null);
  const moved = React.useRef(false);

  const agreed = terms.data?.acceptanceNeeded === false;
  const leaving = agreed && pressed;
  /*
   * Somebody who agreed to an earlier version is told what changed, not welcomed again. Decided by
   * the first answer: agreeing here sets `accepted`, and the screen fading out keeps its look.
   */
  const firstAnswer = React.useRef<boolean | null>(null);
  if (terms.data && firstAnswer.current === null)
    firstAnswer.current = Boolean(terms.data.accepted);
  const changed = firstAnswer.current ?? false;
  // Only a read that left nothing to show leaves the welcome: a failed refetch keeps the terms it
  // had, so the screen stays where the person is.
  const failed = terms.error && !terms.data;
  const welcome = !changed && !showAgreement && !failed;

  // The terms gate knows the person but can only read the rest of their steps after acceptance.
  const user = queryClient.getQueryData(currentUserQueryOptions().queryKey);
  const deployment = queryClient.getQueryData(
    deploymentCapabilitiesQueryOptions().queryKey,
  );
  const returning = user ? !needsOnboarding(user) : changed;
  const shown = React.useRef(false);
  if (terms.data?.acceptanceNeeded) shown.current = true;
  React.useLayoutEffect(startOnboardingVisit, []);
  const leaveBy = useStepTracking(
    shown.current ? "terms" : null,
    {
      position: 1,
      ...(returning ? { total: 1 } : {}),
      edition: deployment?.edition === "personal" ? "personal" : "team",
      role: user?.role,
      inDesktop: desktopShell() !== null,
      returning,
      updated: changed,
    },
    returning,
  );

  React.useEffect(() => {
    if (!agreed) return;
    const to = afterTerms(next);
    const continueToApp = () => {
      leaveBy("continue");
      void navigate({ href: to, replace: true }).catch(() => leaveBy(null));
    };
    if (!pressed) {
      continueToApp();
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
      if (!stale) continueToApp();
    });
    return () => {
      stale = true;
    };
  }, [agreed, pressed, navigate, next, reduce, router, leaveBy]);

  const reported = React.useRef({ failed: false });
  React.useEffect(() => {
    if (!failed || reported.current.failed) return;
    reported.current.failed = true;
    void trackOnboarding("terms", "failed", { reason: "load_failed" });
  }, [failed]);
  React.useLayoutEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    (welcome ? startButton : agreementHeading).current?.focus();
  }, [welcome]);

  // One look from the first frame: nothing until the server has said which design this person gets.
  if (terms.isPending || !designKnown || (agreed && !pressed)) return null;

  const current = terms.data?.current ?? null;
  const checked = current !== null && agreedTo === current.version;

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
      <TermsActions
        back={
          !changed && !failed
            ? () => {
                moved.current = true;
                setAgreedTo(null);
                accept.reset();
                setShowAgreement(false);
              }
            : undefined
        }
        busy={accept.isPending || leaving}
      >
        <Button
          data-first-next=""
          data-onboarding-primary=""
          disabled={!checked || accept.isPending || leaving}
          onClick={() => {
            if (!current || !checked || accept.isPending || leaving) return;
            setPressed(true);
            accept.mutate(current.version, {
              onSuccess: () => void trackOnboarding("terms", "agreed"),
              onError: () =>
                void trackOnboarding("terms", "failed", {
                  reason: "agree_failed",
                }),
            });
          }}
        >
          Agree and continue
        </Button>
      </TermsActions>
    </Card>
  );

  return (
    // Outside `_app` like onboarding: no sidebar and no app frame until the person is in.
    <motion.div
      animate={leaving ? STEP_LEAVING : STEP_HERE}
      className="relative min-h-dvh w-full bg-background"
      data-terms-screen=""
      initial={false}
      transition={
        reduce
          ? { duration: 0 }
          : { duration: STEP_FADE_MS / 1000, ease: "easeIn" }
      }
    >
      <Stage
        panel={changed ? null : <WorkspacePreview example />}
        termsFirst={!changed && !returning}
      >
        {welcome ? (
          <WelcomeContent
            onStart={() => {
              moved.current = true;
              void trackOnboarding("terms", "get_started");
              setShowAgreement(true);
            }}
            startRef={startButton}
          />
        ) : (
          <div className="flex flex-col gap-6">
            <StepHeading
              headingRef={agreementHeading}
              title={
                changed ? "The terms have changed" : "Before you get started"
              }
            />
            {card}
            {!changed && !failed && (
              <TermsPromise>
                We'll never sell your data or use it for training purposes.
              </TermsPromise>
            )}
          </div>
        )}
      </Stage>
      <PageSignOut />
    </motion.div>
  );
}

/**
 * The agreement's buttons: Back and Agree and continue at the foot of the agreement, or in the new
 * design's card (`Stage`), Back as the arrow in its header and Agree and continue at its foot.
 */
function TermsActions({
  back,
  busy,
  children,
}: {
  back?: () => void;
  busy: boolean;
  children: React.ReactNode;
}) {
  const framed = useInFirstVisit();
  if (framed)
    return (
      <>
        {back ? <StepBack disabled={busy} onClick={back} /> : null}
        <FirstVisitActions>{children}</FirstVisitActions>
      </>
    );
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {back ? <StepBack disabled={busy} onClick={back} /> : null}
      {children}
    </div>
  );
}

/** The promise under the agreement; in the new design's card, its fine print beside the button. */
function TermsPromise({ children }: { children: React.ReactNode }) {
  const framed = useInFirstVisit();
  if (framed) return <FirstVisitFine>{children}</FirstVisitFine>;
  return <p className="text-sm text-muted-foreground">{children}</p>;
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
