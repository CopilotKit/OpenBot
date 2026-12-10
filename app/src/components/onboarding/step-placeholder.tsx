import { Button } from "@/components/ui/button";
import { Stage } from "./stage";
import type { StepProps } from "./step-props";

/** A step whose screen is not built yet: its name and Continue, so the route works end to end. */
export function StepPlaceholder({
  title,
  next,
  continueDisabled = false,
}: StepProps & { title: string; continueDisabled?: boolean }) {
  return (
    <Stage>
      <div className="flex flex-col items-start gap-6">
        <h1 className="text-2xl font-semibold">{title}</h1>
        <Button disabled={continueDisabled} onClick={next}>
          Continue
        </Button>
      </div>
    </Stage>
  );
}
