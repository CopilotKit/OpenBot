import { Stage } from "./stage";
import type { StepProps } from "./step-props";
import { WelcomeContent } from "./welcome-content";
import { WorkspacePreview } from "./workspace-preview";

export function WelcomeStep({
  next,
  company,
  cloud,
}: StepProps & { company: boolean; cloud: boolean }) {
  return (
    <Stage panel={<WorkspacePreview example />}>
      <WelcomeContent
        dataLocation={
          cloud
            ? undefined
            : company
              ? "Your data stays on your company's servers."
              : "Your data stays on this computer."
        }
        onStart={next}
      />
    </Stage>
  );
}
