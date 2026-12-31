import { InstructionsEditor } from "@/components/chief-of-staff/instructions";
import { PageShell, WHOLE_ROWS } from "@/components/layout/page-shell";
import { useCoordinator } from "./coordinator";
import { BACK_TO_CHECKS, SetUpSection } from "./parts";

/**
 * WHAT MATTERS TO YOU, opened from Checks across Bots: the private instructions these checks follow,
 * with Save, Reset to default (saved as a new version) and every version saved, any of which goes back
 * in the box to save again. They change nothing about how a Bot replies.
 *
 * The instructions are the coordinator's, which the server makes on a read, so they are read only
 * once one is known (`useCoordinator`).
 */
export function WhatMattersPage() {
  const { known, settled } = useCoordinator();
  return (
    <PageShell
      backButton={BACK_TO_CHECKS}
      className={WHOLE_ROWS}
      description="For private checks across your Bots. These instructions don’t change how individual Bots reply."
      learnMore="Every save is kept as a version. Reset to default saves OpenBot's current instructions as a new version, so you can always go back."
      title="What matters to you"
    >
      {settled && !known ? <SetUpSection /> : null}
      {known ? (
        <InstructionsEditor
          historyTitle="Previous versions"
          label="What should reach you?"
        />
      ) : null}
    </PageShell>
  );
}
