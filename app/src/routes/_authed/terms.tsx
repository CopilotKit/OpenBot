import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { motion, useReducedMotionConfig } from "motion/react";
import * as React from "react";
import { useSignOut } from "@/components/app-sidebar/use-sign-out";
import {
  FollowSystemMotion,
  Reveal,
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
 */
function TermsScreen() {
  const navigate = useNavigate();
  const { next } = Route.useSearch();
  const terms = useQuery(serviceTermsQueryOptions());
  const accept = useMutation(acceptServiceTermsMutationOptions(queryClient));
  const signOut = useSignOut();
  const [agreedTo, setAgreedTo] = React.useState<string | null>(null);

  const agreed = terms.data?.acceptanceNeeded === false;
  React.useEffect(() => {
    if (agreed) void navigate({ href: afterTerms(next), replace: true });
  }, [agreed, navigate, next]);

  // Somebody who agreed to an earlier version is told what changed, not welcomed again.
  const changed = Boolean(terms.data?.accepted);
  const { shown, next: then } = useSequence(changed ? 1 : 4);

  if (terms.isPending || agreed) return null;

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
          disabled={!checked || accept.isPending}
          onClick={() => {
            if (current && checked) accept.mutate(current.version);
          }}
        >
          Continue
        </Button>
      </div>
    </Card>
  );

  return (
    // Outside `_app` like onboarding: no sidebar and no app frame until the person is in.
    <div className="min-h-dvh w-full bg-background">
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
              onDone={then}
              text={`Welcome to ${PRODUCT}`}
            />
            {shown(1) ? <StruckLine onDone={then} /> : null}
            {shown(2) ? <Reveal onShown={then}>{card}</Reveal> : null}
            {shown(3) ? (
              <TextEffect
                className="text-lg text-pretty"
                text="We'll never sell your data or use it for training purposes."
              />
            ) : null}
          </div>
        )}
      </Stage>
    </div>
  );
}

/**
 * "Give us permission to train AI models with your data", fading in word by word, then struck
 * through by a line drawn across it. A `del`, so a screen reader reads it as deleted; the line is
 * drawn rather than the browser's own, so it can come in after the words.
 */
const STRIKE_MS = 500;

function StruckLine({ onDone }: { onDone: () => void }) {
  const reduce = useReducedMotionConfig() ?? false;
  const [strike, setStrike] = React.useState(false);
  const done = React.useRef(onDone);
  done.current = onDone;
  React.useEffect(() => {
    if (!strike) return;
    // A timer, not the line's animation end, as for the words.
    const timer = setTimeout(() => done.current(), reduce ? 0 : STRIKE_MS);
    return () => clearTimeout(timer);
  }, [strike, reduce]);
  return (
    <del className="relative self-start text-xl text-muted-foreground no-underline">
      <TextEffect
        as="p"
        onDone={() => setStrike(true)}
        text="Give us permission to train AI models with your data"
      />
      <motion.span
        animate={{ scaleX: strike ? 1 : 0 }}
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-1/2 h-0.5 origin-left bg-foreground"
        initial={false}
        transition={{
          duration: reduce ? 0 : STRIKE_MS / 1000,
          ease: "easeInOut",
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
