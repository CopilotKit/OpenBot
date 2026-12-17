import type { Ref } from "react";
import { IconApps, IconClock, IconInbox } from "@/components/icons";
import { ItemMedia } from "@/components/ui/item";
import { appConfig } from "@/lib/generated/application-config";
import { StepContinue, StepHeading, StepReveal } from "./step-content";

const examples = [
  {
    Icon: IconInbox,
    title: "Hand off the busywork",
    description:
      "Sort your inbox, prepare for meetings, or follow up on open work.",
  },
  {
    Icon: IconApps,
    title: "Works in your apps",
    description:
      "Connect apps like Gmail, Google Calendar, Slack and Notion, along with the AI you use.",
  },
  {
    Icon: IconClock,
    title: "Keeps going without you",
    description:
      "Bots can run on a schedule and check with you when they need your approval.",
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
  return (
    <div className="flex flex-col gap-8">
      <StepHeading
        large
        lead="Bots that do the busywork in the apps you already use."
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
