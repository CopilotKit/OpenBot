import { Stage } from "./stage";
import type { StepProps } from "./step-props";
import { WelcomeContent } from "./welcome-content";
import { WorkspacePreview } from "./workspace-preview";

export function WelcomeStep({
  next,
  company,
}: StepProps & { company: boolean }) {
  return (
    <Stage panel={<WorkspacePreview example />}>
      <WelcomeContent
        dataLocation={
          company
            ? "Your data stays on your company's servers."
            : "Your data stays on this computer."
        }
        onStart={next}
      />
    </Stage>
  );
}
