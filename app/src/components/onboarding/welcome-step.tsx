import { Button } from "@/components/ui/button";
import { appConfig } from "@/lib/generated/application-config";
import { Part, Reveal, Stage, useSequence } from "./stage";
import type { StepProps } from "./step-props";
import { TextEffect } from "./text-effect";

/**
 * The first step where there are no terms to agree to (OpenBot Desktop, a company's own OpenBot,
 * somebody running OpenBot alone): the welcome, and one line on where the person's data stays.
 * OpenBot Cloud's people see the terms page instead, which welcomes them the same way.
 *
 * `company` is a company's own OpenBot (`selfHosted` in lib/onboarding/steps.ts), decided by the
 * route with the other steps: its data stays on the company's servers. Everybody else who sees
 * Welcome runs OpenBot on their own computer, whichever edition it is.
 */
export function WelcomeStep({
  next,
  company,
}: StepProps & { company: boolean }) {
  const { shown, next: then } = useSequence(3);
  const where = company
    ? "Your data stays on your company's servers."
    : "Your data stays on this computer.";
  return (
    <Stage>
      <div className="flex flex-col items-start gap-6">
        <TextEffect
          as="h1"
          className="text-xl font-medium"
          onStarted={then}
          text={`Welcome to ${appConfig.brand.productName}`}
        />
        <Part shown={shown(1)}>
          <TextEffect
            className="text-xl text-muted-foreground"
            onStarted={then}
            text={where}
          />
        </Part>
        <Part shown={shown(2)}>
          <Reveal className="self-end">
            <Button onClick={next}>Continue</Button>
          </Reveal>
        </Part>
      </div>
    </Stage>
  );
}
