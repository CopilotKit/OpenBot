import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { appConfig } from "@/lib/generated/application-config";
import { Part, Reveal, Stage, useSequence } from "./stage";
import type { StepProps } from "./step-props";
import { TextEffect } from "./text-effect";

/**
 * The first step where there are no terms to agree to (OpenBot Desktop, a company's own OpenBot):
 * the welcome, and one line on where the person's data stays. OpenBot Cloud's people see the terms
 * page instead, which welcomes them the same way.
 */
export function WelcomeStep({ next }: StepProps) {
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const { shown, next: then } = useSequence(3);
  const where =
    deployment.data?.edition === "personal"
      ? "Your data stays on this computer."
      : "Your data stays on your company's servers.";
  return (
    <Stage>
      <div className="flex flex-col items-start gap-6">
        <TextEffect
          as="h1"
          className="text-3xl font-semibold tracking-tight sm:text-4xl"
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
