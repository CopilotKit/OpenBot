import { useQuery } from "@tanstack/react-query";
import { motion, useReducedMotionConfig } from "motion/react";
import * as React from "react";
import {
  ChooseConnection,
  ChooserCard,
  ConnectedRow,
} from "@/components/settings/ai-connection-chooser";
import { Button } from "@/components/ui/button";
import type { DescribedConnection } from "@/lib/ai-connection/describe";
import { isSignIn } from "@/lib/ai-connection/providers";
import {
  aiConnectionQueryOptions,
  desktopAiSupportQueryOptions,
  personalAiConnectionQueryOptions,
} from "@/lib/ai-connection/queries";
import type {
  AiConnectionLogin,
  AiConnectionProvider,
} from "@/lib/api/generated/model";
import type { AiStepKind } from "@/lib/onboarding/steps";
import { reportAiStep } from "@/lib/onboarding/telemetry";
import { AiWayOut } from "./ai-way-out";
import { SETTLE_EASE, Stage } from "./stage";
import type { StepProps } from "./step-props";
import { TextEffect } from "./text-effect";

/** How long the providers wait after the sentence ends, so it is read first. */
const PROVIDERS_AFTER_MS = 2000;
/** How long the providers' room takes to open. */
const OPEN_S = 0.7;
const PREVIEW_SIGN_INS: AiConnectionProvider[] = ["openai", "anthropic", "xai"];

/**
 * Your AI. One sentence, at the pace of every step, then, two seconds after it ends, the
 * providers: the rows of Settings' chooser, connecting in place.
 *
 * What it connects comes from `kind` (lib/onboarding/steps.ts):
 *
 * - `organization`: an owner or admin sets the organization's AI, for everyone. "Only for me"
 *   switches to their own, where they may have one.
 * - `personal`: the person's own AI.
 * - `desktop`: OpenBot Desktop on this computer, through the Desktop window, with no "Only for me".
 *
 * `holdsBack` (OpenBot Cloud, nothing connected): Continue appears once a provider connects.
 * On deployments that allow skipping, "Skip for now" is offered on the provider list.
 * Another organization with an AI for everyone is the way out.
 */
export function AiOnboardingStep({
  next,
  kind,
  holdsBack,
  previewSignIn = false,
}: StepProps & {
  kind: AiStepKind;
  holdsBack: boolean;
  previewSignIn?: boolean;
}) {
  const reduce = useReducedMotionConfig() ?? false;
  const personal = useQuery(personalAiConnectionQueryOptions());
  const organization = useQuery({
    ...aiConnectionQueryOptions(),
    enabled: kind !== "personal",
  });
  const support = useQuery({
    ...desktopAiSupportQueryOptions(),
    enabled: kind === "desktop",
  });

  const [said, setSaid] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  // Once open: drawn without clipping, so a focus ring or a menu at its edge shows whole.
  const [opened, setOpened] = React.useState(false);
  // The funnel's first step: the providers shown, once per visit to the step (a ref, so React's
  // development double effects don't count it twice). Never in the dev preview.
  const viewed = React.useRef(false);
  React.useEffect(() => {
    if (!open || previewSignIn || viewed.current) return;
    viewed.current = true;
    void reportAiStep({ action: "viewed", connects: kind });
  }, [open, previewSignIn, kind]);
  React.useEffect(() => {
    if (!said) return;
    if (reduce) {
      setOpen(true);
      return;
    }
    const timer = setTimeout(() => setOpen(true), PROVIDERS_AFTER_MS);
    return () => clearTimeout(timer);
  }, [said, reduce]);

  const [scope, setScope] = React.useState<"organization" | "personal">(
    kind === "personal" ? "personal" : "organization",
  );
  // The funnel's second step: a provider chosen, with whose AI it connects as the list stands.
  const providerChosen = (chosen: {
    provider: AiConnectionProvider;
    login: AiConnectionLogin | null;
  }) =>
    void reportAiStep({
      action: "provider_clicked",
      connects: kind === "desktop" ? "desktop" : scope,
      ...chosen,
    });
  const [connected, setConnected] = React.useState<DescribedConnection | null>(
    null,
  );
  const [hasSelection, setHasSelection] = React.useState(false);
  const own = personal.data ?? null;
  const has = connected !== null || (own !== null && own.uses !== "none");
  const addingProvider = hasSelection && !connected;
  const showNext = !addingProvider && (has || !holdsBack);
  const canSwitchScope =
    kind === "organization" &&
    own?.available === true &&
    !connected &&
    !addingProvider;

  const inDesktop = kind === "desktop" && support.data === "in-place";
  // On OpenBot Cloud the organization's AI sits beside each person's own, and an admin may share
  // their own sign-in as it, as in Settings.
  const organizationWide = own?.available === true;
  const share = previewSignIn
    ? { signIns: PREVIEW_SIGN_INS, mine: null }
    : organizationWide && !inDesktop && own
      ? {
          signIns: own.signIns,
          mine:
            own.connection.ready && isSignIn(own.connection.login)
              ? own.connection
              : null,
        }
      : undefined;

  const chooser =
    scope === "personal" ? (
      own || previewSignIn ? (
        <ChooseConnection
          connection={own?.connection}
          key="personal"
          list="scroll"
          mode={{
            kind: "personal",
            signIns: previewSignIn ? PREVIEW_SIGN_INS : (own?.signIns ?? []),
          }}
          onConnected={(result) => setConnected(result.connection)}
          onProviderChosen={providerChosen}
          onProviderSelectionChange={setHasSelection}
          previewOnly={previewSignIn}
        />
      ) : null
    ) : organization.data || previewSignIn ? (
      <ChooseConnection
        connection={organization.data ?? undefined}
        key="organization"
        list="scroll"
        mode={{
          kind: "organization",
          inDesktop: inDesktop && !previewSignIn,
          organizationWide,
          share,
        }}
        onConnected={(result) => setConnected(result.connection)}
        onProviderChosen={providerChosen}
        onProviderSelectionChange={setHasSelection}
        previewOnly={previewSignIn}
      />
    ) : null;

  return (
    <Stage>
      <div className="flex flex-col gap-8">
        <TextEffect
          as="h1"
          className="text-xl font-medium"
          delay={0.1}
          onDone={() => setSaid(true)}
          text="Bring your own AI, we won't restrict your usage."
        />
        {/*
         * The providers open as the prototype's do: the room for them grows smoothly, so the
         * sentence above moves up with it instead of jumping, and they fade in as it grows.
         */}
        <motion.div
          animate={
            open ? { height: "auto", opacity: 1 } : { height: 0, opacity: 0 }
          }
          className={opened ? undefined : "overflow-hidden"}
          data-ai-providers-open={opened ? "" : undefined}
          initial={false}
          onAnimationComplete={() => {
            if (open) setOpened(true);
          }}
          transition={
            reduce
              ? { duration: 0 }
              : {
                  height: { duration: OPEN_S, ease: SETTLE_EASE },
                  opacity: { duration: 0.5, ease: "easeOut", delay: 0.15 },
                }
          }
        >
          {open ? (
            <div className="flex flex-col gap-4">
              <div data-ai-scope={scope}>
                <ChooserCard>
                  {connected ? (
                    <div className="flex flex-col gap-4">
                      <ConnectedRow
                        connection={connected}
                        owner={
                          scope === "organization" ? "organization" : "you"
                        }
                      />
                      <div className="flex justify-end">
                        <Button
                          onClick={() => {
                            setConnected(null);
                            setHasSelection(false);
                          }}
                          variant="ghost"
                        >
                          Change
                        </Button>
                      </div>
                    </div>
                  ) : (
                    chooser
                  )}
                </ChooserCard>
              </div>
              {canSwitchScope || showNext ? (
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {canSwitchScope ? (
                    <Button
                      onClick={() => {
                        setHasSelection(false);
                        setScope(
                          scope === "organization"
                            ? "personal"
                            : "organization",
                        );
                      }}
                      variant="ghost"
                    >
                      {scope === "organization"
                        ? "Only for me"
                        : "For everyone"}
                    </Button>
                  ) : null}
                  {showNext ? (
                    <Button onClick={next}>
                      {has ? "Continue" : "Skip for now"}
                    </Button>
                  ) : null}
                </div>
              ) : null}
              <AiWayOut />
            </div>
          ) : null}
        </motion.div>
      </div>
    </Stage>
  );
}
