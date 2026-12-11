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
import type { AiStepKind } from "@/lib/onboarding/steps";
import { AiWayOut } from "./ai-way-out";
import { SETTLE_EASE, Stage } from "./stage";
import type { StepProps } from "./step-props";
import { TextEffect } from "./text-effect";

/** How long the providers wait after the sentence ends, so it is read first. */
const PROVIDERS_AFTER_MS = 2000;
/** How long the providers' room takes to open. */
const OPEN_S = 0.7;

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
 * `holdsBack` (OpenBot Cloud, nothing connected): Continue waits for a connection. Anywhere else
 * the button reads "Skip for now" until one is connected. Another organization with an AI for
 * everyone is the way out; Sign out is the account menu's, not this step's.
 */
export function AiOnboardingStep({
  next,
  kind,
  holdsBack,
}: StepProps & { kind: AiStepKind; holdsBack: boolean }) {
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
  const [connected, setConnected] = React.useState<DescribedConnection | null>(
    null,
  );
  const own = personal.data ?? null;
  const has = connected !== null || (own !== null && own.uses !== "none");
  const onlyForMe = kind === "organization" && own?.available === true;

  const inDesktop = kind === "desktop" && support.data === "in-place";
  // On OpenBot Cloud the organization's AI sits beside each person's own, and an admin may share
  // their own sign-in as it, as in Settings.
  const organizationWide = own?.available === true;
  const share =
    organizationWide && !inDesktop && own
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
      own ? (
        <ChooseConnection
          connection={own.connection}
          list="scroll"
          mode={{ kind: "personal", signIns: own.signIns }}
          onConnected={(result) => setConnected(result.connection)}
        />
      ) : null
    ) : organization.data ? (
      <ChooseConnection
        connection={organization.data}
        list="scroll"
        mode={{ kind: "organization", inDesktop, organizationWide, share }}
        onConnected={(result) => setConnected(result.connection)}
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
                          onClick={() => setConnected(null)}
                          size="sm"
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
              <div className="flex flex-wrap items-center justify-end gap-2">
                {onlyForMe && !connected ? (
                  <Button
                    onClick={() =>
                      setScope(
                        scope === "organization" ? "personal" : "organization",
                      )
                    }
                    variant="ghost"
                  >
                    {scope === "organization" ? "Only for me" : "For everyone"}
                  </Button>
                ) : null}
                <Button disabled={holdsBack && !has} onClick={next}>
                  {has || holdsBack ? "Continue" : "Skip for now"}
                </Button>
              </div>
              <AiWayOut />
            </div>
          ) : null}
        </motion.div>
      </div>
    </Stage>
  );
}
