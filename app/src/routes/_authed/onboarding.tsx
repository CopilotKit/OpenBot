import { useMutation, useQuery } from "@tanstack/react-query";
import {
  createFileRoute,
  redirect,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { motion, useReducedMotionConfig } from "motion/react";
import * as React from "react";
import { AboutStep } from "@/components/onboarding/about-step";
import { AiOnboardingStep } from "@/components/onboarding/ai-onboarding-step";
import { AppsStep } from "@/components/onboarding/apps-step";
import { BusinessStep } from "@/components/onboarding/business-step";
import { FirstTaskStep } from "@/components/onboarding/first-task-step";
import { useDesignKnown } from "@/components/onboarding/first-visit";
import { PageSignOut } from "@/components/onboarding/page-sign-out";
import { PreferencesStep } from "@/components/onboarding/preferences-step";
import { SetupContext } from "@/components/onboarding/setup-context";
import { FollowSystemMotion, Stage } from "@/components/onboarding/stage";
import type { StepProps } from "@/components/onboarding/step-props";
import { useSetupActivity } from "@/components/onboarding/use-setup-activity";
import { useStepTracking } from "@/components/onboarding/use-step-tracking";
import { WelcomeStep } from "@/components/onboarding/welcome-step";
import { Button } from "@/components/ui/button";
import {
  aiConnectionRequired,
  personalAiConnectionQueryOptions,
} from "@/lib/ai-connection/queries";
import { updateProfileNameMutationOptions } from "@/lib/auth/mutations";
import { currentUserQueryOptions, needsOnboarding } from "@/lib/auth/queries";
import { useRedesign } from "@/lib/deployment/queries";
import { failureOf, loadFailure } from "@/lib/load-failure";
import {
  closeOnboardingAttempt,
  currentOnboardingAttempt,
  startOnboardingVisit,
} from "@/lib/onboarding/attempt";
import {
  afterOnboarding,
  onboardingDestination,
} from "@/lib/onboarding/destination";
import { useOnboardingFacts } from "@/lib/onboarding/facts";
import {
  advanceOnboardingMutationOptions,
  completeOnboardingMutationOptions,
} from "@/lib/onboarding/mutations";
import {
  type AiStepKind,
  aiHoldsBack,
  aiStepFor,
  type OnboardingFacts,
  STEP_NUMBER,
  STEP_ORDER,
  type StepId,
  selfHosted,
  setupProgress,
  stepForNumber,
  stepsFor,
} from "@/lib/onboarding/steps";
import { trackOnboarding } from "@/lib/onboarding/telemetry";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";

const isStepId = (value: unknown): value is StepId =>
  typeof value === "string" && (STEP_ORDER as string[]).includes(value);

/**
 * The step somebody was last on. Kept in the history entry Continue pushed (`onboardingFrom`), so
 * Back after a reload still pops the entry instead of adding a second one for the same step.
 */
type OnboardingEntry = { onboardingFrom?: unknown };

export const Route = createFileRoute("/_authed/onboarding")({
  /*
   * WHERE SOMEBODY IS LIVES IN THE ADDRESS. `?step=<id>` is the step on screen, so a reload stays
   * on it, and browser Back and Forward walk the steps. Anything else is ignored.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): { step?: StepId; next?: string } => ({
    // Named even when absent: the router lays this over the raw search, so a key left out would
    // keep whatever was typed into the address.
    step: isStepId(search.step) ? search.step : undefined,
    /*
     * Where the gate found the person headed (`routes/_authed.tsx`), kept on every step's address
     * and followed when onboarding is done. Only a page of this app.
     */
    next: onboardingDestination(search.next),
  }),
  beforeLoad: async ({ context, search }) => {
    const user = await context.queryClient.ensureQueryData(
      currentUserQueryOptions(),
    );
    /*
     * Somebody who has finished, or whose deployment tracks no onboarding, has no business here,
     * unless OpenBot Cloud needs them to connect an AI: then Your AI is their one step, even for
     * somebody who finished onboarding before it existed.
     */
    if (!user) throw redirect({ to: "/" });
    const aiRequired = await aiConnectionRequired(context.queryClient);
    if (!needsOnboarding(user) && !aiRequired) {
      throw redirect({ href: afterOnboarding(search.next) });
    }
  },
  component: RouteComponent,
});

/**
 * DECIDED FROM EVERY ANSWER, NEVER FROM A MISSING ONE, AND ONCE. The steps wait until the server
 * has said who this person is, whether there are terms, the deployment, their AI, their switches
 * and their apps (`useOnboardingFacts`). A read that fails says so, with Try again, and nothing
 * moves. The first full answer is kept: connecting an AI or an app on a step must not take that
 * step away from under the person.
 */
function RouteComponent() {
  /*
   * DECIDED AGAIN IN ANOTHER ORGANIZATION. Working in another organization ("Or work in another
   * organization" on Your AI) goes home, and the gate sends the person back here, often without
   * this screen ever leaving. Keyed by the organization, its steps are decided from that
   * organization's answers, never kept from the one just left. The address it arrives at was
   * written by the screen of the organization left, so in another organization its Your AI is
   * never read as a reload after connecting.
   */
  const organization = useCurrentOrganizationId() ?? "";
  if (startedIn === undefined && organization !== "") startedIn = organization;
  return (
    <FollowSystemMotion>
      <DecidedSteps
        key={organization}
        switched={startedIn !== undefined && organization !== startedIn}
      />
    </FollowSystemMotion>
  );
}

/**
 * The organization onboarding was first shown in since the page loaded. Held for the page, not by
 * the screen: going home on a switch unmounts the screen, and a reload is a new page.
 */
let startedIn: string | undefined;

function DecidedSteps({ switched }: { switched: boolean }) {
  const { facts, error, retry } = useOnboardingFacts();
  // Which design to draw is one more answer to wait for, so the steps never change look under the person.
  const designKnown = useDesignKnown();
  const redesign = useRedesign();
  const [decided, setDecided] = React.useState<OnboardingFacts>();
  if (facts && designKnown && !decided) setDecided(facts);
  if (decided) return <OnboardingSteps facts={decided} switched={switched} />;
  /*
   * Sign out is drawn from the wait on, not only once a read has failed: drawn first at the
   * failure, its read of the deployment would be a new one, which asks a failed read again and
   * reads as waiting, so the failure would take itself off the page and come back, round and round.
   */
  return (
    <div className="relative">
      {error ? (
        <Stage>
          <div className="flex flex-col items-start gap-3">
            <p className="text-pretty text-destructive" role="alert">
              {loadFailure(
                error,
                "Couldn't load your setup. Try again to continue.",
              )}
            </p>
            <Button onClick={retry} variant="outline">
              Try again
            </Button>
          </div>
        </Stage>
      ) : redesign ? (
        // The new design's card, empty while the steps are decided, so nothing moves when they come.
        <Stage>{null}</Stage>
      ) : null}
      <PageSignOut />
    </div>
  );
}

/** The facts as if this person's runs had no AI: which Your AI they would have. */
function withoutAi(facts: OnboardingFacts): OnboardingFacts {
  return {
    ...facts,
    ai: { ...facts.ai, uses: "none", organizationReady: false },
  };
}

function OnboardingSteps({
  facts,
  switched,
}: {
  facts: OnboardingFacts;
  /** Working in another organization than the one this page started in. */
  switched: boolean;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const location = useLocation();
  const search = Route.useSearch();
  const me = useQuery(currentUserQueryOptions());
  const personal = useQuery(personalAiConnectionQueryOptions());
  const [notificationsConfirmed, setNotificationsConfirmed] =
    React.useState(false);
  const activity = useSetupActivity(facts, notificationsConfirmed);
  const advance = useMutation(advanceOnboardingMutationOptions(queryClient));
  const complete = useMutation(completeOnboardingMutationOptions(queryClient));

  /*
   * THE STEPS, DECIDED ONCE, ON ARRIVAL. Somebody who finished onboarding and is here because
   * OpenBot Cloud needs them to connect an AI has Your AI as their one step. Everybody else has
   * the steps `stepsFor` gives. Somebody whose address is Your AI, with an AI they connected there
   * (a reload after connecting), keeps it, so the reload stays where they were. Only the address
   * counts, and only in the organization the page started in: a step saved at Your AI, or an
   * address written before a switch, is somebody who went to work in another organization, whose
   * AI everyone there uses, and they go on past it.
   */
  const [finished] = React.useState(
    () =>
      me.data !== undefined && me.data !== null && !needsOnboarding(me.data),
  );
  const [ids] = React.useState<StepId[]>(() => {
    if (finished) return ["ai"];
    const list = stepsFor(facts);
    if (
      !switched &&
      search.step === "ai" &&
      !list.includes("ai") &&
      aiStepFor(withoutAi(facts))
    ) {
      return STEP_ORDER.filter((id) => id === "ai" || list.includes(id));
    }
    return list;
  });
  const [aiKind] = React.useState<AiStepKind>(
    () => aiStepFor(facts) ?? aiStepFor(withoutAi(facts)) ?? "personal",
  );

  /*
   * HELD ON YOUR AI ONLY ON OPENBOT CLOUD, AND ONLY WHILE NOTHING IS CONNECTED. Read live: the
   * moment an AI is connected the person can go on.
   */
  const aiConnected =
    personal.data?.uses === "personal" ||
    personal.data?.uses === "organization";
  const holdsBack = aiHoldsBack(facts) && !aiConnected;

  /*
   * The step on screen: the address's, else the one the server saved, else the first. A step not
   * in this person's list reads as the next one they have, or the last. No step after Your AI is
   * reachable while it holds them. Arriving without a step writes it into the address in place.
   */
  const reachable = (step: StepId | null | undefined): StepId | undefined => {
    if (!step) return undefined;
    const found = ids.includes(step)
      ? step
      : (ids.find((id) => STEP_ORDER.indexOf(id) > STEP_ORDER.indexOf(step)) ??
        ids[ids.length - 1]);
    if (
      found &&
      holdsBack &&
      ids.includes("ai") &&
      ids.indexOf(found) > ids.indexOf("ai")
    )
      return "ai";
    return found;
  };
  const asked = reachable(search.step);
  const saved = reachable(stepForNumber(me.data?.onboarding?.step));
  const current: StepId = asked ?? saved ?? ids[0] ?? "about";
  const next = search.next;
  const progress = finished
    ? undefined
    : setupProgress(ids, current, facts.terms);
  React.useLayoutEffect(startOnboardingVisit, []);
  const [resumedAt] = React.useState(() =>
    saved && !finished ? current : null,
  );
  const firstShown = React.useRef(true);
  const leaveBy = useStepTracking(current, {
    ...progress,
    edition: facts.edition,
    role: facts.role,
    inDesktop: facts.inDesktop,
    returning: finished,
    ...(firstShown.current && resumedAt === current ? { resumed: true } : {}),
  });
  React.useEffect(() => {
    firstShown.current = false;
  }, []);
  const previous = React.useRef(current);
  const activeScreen = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (previous.current === current) return;
    previous.current = current;
    const screen = activeScreen.current;
    const heading = screen?.querySelector<HTMLElement>('h1[tabindex="-1"]');
    // First task has its own timed introduction. Focus its frame until the greeting appears.
    (heading ?? screen)?.focus();
  }, [current]);

  React.useEffect(() => {
    if (asked !== undefined && asked === search.step) return;
    navigate({
      to: "/onboarding",
      search: next ? { step: current, next } : { step: current },
      replace: true,
    });
  }, [navigate, current, asked, search.step, next]);

  // Saved wherever the person goes, by Continue, Back or the browser.
  const savedStep = me.data?.onboarding?.step;
  const { mutate: save } = advance;
  React.useEffect(() => {
    // Somebody who finished onboarding has no place in it to keep.
    if (finished) return;
    if (savedStep === undefined || savedStep === STEP_NUMBER[current]) return;
    /*
     * A save that fails is tried again on the next move, since the saved step still differs. It is
     * said in the console rather than on the step: the person is where they meant to be, and only a
     * reload would show the place was not kept.
     */
    save(STEP_NUMBER[current], {
      onError: (error) =>
        console.warn("Your place in onboarding was not saved.", error),
    });
  }, [current, savedStep, save, finished]);

  /*
   * CONTINUE PUSHES, AND BACK RETURNS THROUGH HISTORY WHEN IT CAN. Continue adds an entry carrying
   * the step it was pressed on, so browser Back walks back a step. Back pops that entry when it
   * was pushed from the step behind, and otherwise replaces this entry with the step behind, so
   * history never holds the same step twice in a row.
   */
  const cameFrom = (location.state as OnboardingEntry).onboardingFrom;
  const move = (to: StepId, way: "forward" | "back") => {
    if (way === "back" && cameFrom === to) {
      router.history.back();
      return;
    }
    navigate({
      to: "/onboarding",
      search: next ? { step: to, next } : { step: to },
      replace: way === "back",
      state: (way === "forward" ? { onboardingFrom: current } : {}) as Record<
        string,
        unknown
      >,
    });
  };

  /*
   * THE WAY OUT. Completion is saved first (not for somebody who had only Your AI left), then the
   * page fades, then `then` runs. A completion that fails rejects, and the step says so with its
   * buttons usable again: the fade runs only after the save, so a failed one never fades a page the
   * person still needs.
   */
  const reduced = useReducedMotionConfig() === true;
  const [leaving, setLeaving] = React.useState(false);
  const finish = async (
    then: () => void,
    { fade = true }: { fade?: boolean } = {},
  ) => {
    const attempt = currentOnboardingAttempt();
    try {
      if (!finished) await complete.mutateAsync(attempt);
    } catch (error) {
      void trackOnboarding(current, "failed", { reason: "complete_failed" });
      throw error;
    }
    leaveBy("finish");
    if (attempt) closeOnboardingAttempt(attempt);
    if (fade) {
      setLeaving(true);
      // A timer, not the animation's end: navigation must also happen in a background tab.
      await new Promise((resolve) => setTimeout(resolve, reduced ? 0 : 300));
    }
    then();
  };
  const out = () =>
    finish(() => void navigate({ href: afterOnboarding(next) })).catch(
      () => undefined,
    );

  /*
   * THE CARD'S CLOSE (the new design's X, "Close setup"), on every step as the design draws it. As
   * the design's close leaves its setup for the app, it finishes setup here, with what the steps
   * before have already saved, and goes where the person was headed, or home: on the first task that
   * is skipping it, nothing sent. Setup is never left half-done, so the next load never sends the
   * person back to it.
   *
   * A name is never left to give: somebody who hadn't chosen one keeps their sign-in profile's name,
   * as the rest of the app shows them, else their email's part before the @ (`keepName`).
   *
   * Where OpenBot Cloud holds the person for an AI (`holdsBack`), an AI is the one thing setup can't
   * do without: the close finishes the rest and the page loads again, where the gate gives them Your
   * AI as their one step, as it does anybody who finished without one. On Your AI itself, while it
   * holds, there is no close: it is that step. Once: a second press, or one while Start task
   * finishes, does nothing. A completion that fails says so in the card and the close is usable again.
   */
  const saveName = useMutation(updateProfileNameMutationOptions(queryClient));
  const keepName = async () => {
    const user = me.data;
    if (!user?.needsName) return;
    const profile = user.name?.trim();
    const name =
      profile && profile !== user.email ? profile : user.email.split("@")[0];
    if (!name) return;
    try {
      await saveName.mutateAsync(name);
    } catch (error) {
      // Never in the way of leaving: the app names somebody without one by their email.
      console.warn("Your name was not saved.", error);
    }
  };
  const [closeError, setCloseError] = React.useState<string | null>(null);
  const closing = React.useRef(false);
  const closeOffered = !(holdsBack && current === "ai");
  const close = () => {
    if (closing.current || complete.isPending || leaving) return;
    closing.current = true;
    setCloseError(null);
    const held = holdsBack;
    void keepName()
      .then(() =>
        finish(
          () =>
            void navigate({
              href: afterOnboarding(next),
              ...(held ? { reloadDocument: true } : {}),
            }),
        ),
      )
      .catch((thrown: unknown) => {
        closing.current = false;
        setCloseError(
          failureOf(thrown, "Couldn't finish setting up. Try again.").message,
        );
      });
  };

  const at = ids.indexOf(current);
  const props: StepProps = {
    next:
      at >= 0 && at < ids.length - 1
        ? () => {
            leaveBy("continue");
            move(ids[at + 1], "forward");
          }
        : out,
    back:
      at > 0
        ? () => {
            leaveBy("back");
            move(ids[at - 1], "back");
          }
        : undefined,
    finish,
  };

  const screen = (() => {
    switch (current) {
      case "welcome":
        return <WelcomeStep {...props} company={selfHosted(facts)} />;
      case "about":
        return <AboutStep {...props} />;
      case "ai":
        return (
          <AiOnboardingStep {...props} holdsBack={holdsBack} kind={aiKind} />
        );
      case "apps":
        return <AppsStep {...props} />;
      case "preferences":
        return (
          <PreferencesStep
            {...props}
            notifications={facts.notificationsSupported}
            vigilant={facts.customRules}
          />
        );
      case "business":
        return <BusinessStep {...props} />;
      case "task":
        return <FirstTaskStep {...props} />;
    }
  })();

  return (
    <div className="flex min-h-dvh w-full flex-col bg-background">
      {/* Outside `_app` on purpose: no sidebar and no app frame until onboarding is done. */}
      {/* Clip the step's animated overflow so its entrance can't grow the document. */}
      <motion.div
        animate={{ opacity: leaving ? 0 : 1 }}
        className={`group/onboarding relative flex w-full flex-1 flex-col overflow-clip ${leaving ? "pointer-events-none" : ""}`}
        initial={false}
        transition={{ duration: reduced ? 0 : 0.3, ease: "easeOut" }}
      >
        <SetupContext.Provider
          value={{
            step: current,
            identity: activity.identity,
            rows: activity.rows,
            progress,
            confirmNotifications: () => setNotificationsConfirmed(true),
            ...(closeOffered ? { close } : {}),
            closing: saveName.isPending || complete.isPending || leaving,
            closeError,
          }}
        >
          {/* Swap screens with the URL. Motion inside the new step can play without holding focus or Back on the previous step. */}
          <div
            className="flex flex-1 flex-col"
            data-onboarding-step={current}
            inert={leaving}
            key={current}
            ref={activeScreen}
            tabIndex={-1}
          >
            {screen}
          </div>
        </SetupContext.Provider>
        {/* The page's, not the step's: it stays while steps change, after the step in the page. */}
        <PageSignOut />
      </motion.div>
    </div>
  );
}
