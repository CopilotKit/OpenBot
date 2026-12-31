import type { Ref } from "react";
import { IconApps, IconClock, IconInbox } from "@/components/icons";
import { ItemMedia } from "@/components/ui/item";
import { appConfig } from "@/lib/generated/application-config";
import { FirstVisitWelcome, useInFirstVisit } from "./first-visit";
import { StepContinue, StepHeading, StepReveal } from "./step-content";

const examples = [
  {
    Icon: IconInbox,
    title: "Hand off everyday work tasks",
    description:
      "Ask a Bot to sort your inbox, prepare a meeting brief, or draft a follow-up.",
  },
  {
    Icon: IconApps,
    title: "Work with the services you know",
    description:
      "Connect your Gmail, Google Calendar, Slack, or Notion account so Bots can work on your behalf.",
  },
  {
    Icon: IconClock,
    title: "Stay in control",
    description:
      "See what your Bot did and review actions that need your approval.",
  },
];

export function WelcomeContent({
  onStart,
  dataLocation,
  startRef,
}: {
  onStart: () => void;
  dataLocation?: string;
  startRef?: Ref<HTMLButtonElement>;
}) {
  const framed = useInFirstVisit();
  // The new design's welcome, in its frame (`Stage`): the Bots already here, and the same Get started.
  if (framed)
    return (
      <FirstVisitWelcome dataLocation={dataLocation}>
        <StepContinue onClick={onStart} ref={startRef}>
          Get started
        </StepContinue>
      </FirstVisitWelcome>
    );
  return (
    <div className="flex flex-col gap-8">
      <StepHeading
        large
        lead="AI coworkers. Enterprise ready."
        title={`Welcome to ${appConfig.brand.productName}`}
      />
      <ul className="flex flex-col gap-4">
        {examples.map(({ Icon, title, description }, index) => (
          <li key={title}>
            <StepReveal
              className="flex items-start gap-3 text-sm"
              delay={0.12 + index * 0.08}
            >
              <ItemMedia variant="icon">
                <Icon aria-hidden />
              </ItemMedia>
              <div className="space-y-1">
                <p className="font-medium">{title}</p>
                <p className="text-pretty text-muted-foreground">
                  {description}
                </p>
              </div>
            </StepReveal>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <StepContinue onClick={onStart} ref={startRef}>
          Get started
        </StepContinue>
        {dataLocation && (
          <p className="text-sm text-muted-foreground">{dataLocation}</p>
        )}
      </div>
    </div>
  );
}
