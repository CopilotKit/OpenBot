import { IconAdjustmentsHorizontal, IconToggleRight } from "@/components/icons";
import {
  type AdminCardState,
  AdminChangeCard,
  AdminChangeDetails,
} from "./admin-card-parts";
import type {
  ChangeView,
  OrganizationSettingsResult,
} from "./admin-tool-results";
import {
  isInstructionsLine,
  OrganizationInstructionsChange,
} from "./organization-instructions-change";

/**
 * `update_organization_settings`: a change to the organization's settings or permissions, drawn as
 * the Admin screens draw those switches. Each row is the setting by its screen's name, with what it
 * was and what it is now; under them, who the change reaches, from the Permissions screen's preview.
 *
 * The instructions every Bot follows are not a row: their whole text, before and after, is drawn on
 * its own (`OrganizationInstructionsChange`), since the admin approves exactly what every Bot is told.
 */

/** The change split in two: the instructions, if they change, and every other row. */
function split<T extends ChangeView>(view: T) {
  const instructions = view.changes.find(isInstructionsLine);
  return {
    instructions,
    rest: {
      ...view,
      changes: view.changes.filter((line) => !isInstructionsLine(line)),
    },
  };
}

export function UpdateOrganizationSettingsCard({
  result,
  state,
  message,
}: {
  result?: OrganizationSettingsResult;
  state: AdminCardState;
  message?: string;
}) {
  const parts = result ? split(result) : undefined;
  return (
    <AdminChangeCard
      caption={
        result
          ? `${result.organization} · Organization settings`
          : "Organization settings"
      }
      changed={
        parts?.instructions ? (
          <OrganizationInstructionsChange
            line={parts.instructions}
            made={state === "done"}
          />
        ) : undefined
      }
      icon={IconAdjustmentsHorizontal}
      message={message}
      result={parts?.rest}
      rowIcon={IconToggleRight}
      state={state}
      title={result?.summary ?? "Change organization settings"}
    />
  );
}

/** What the approval card shows while it waits: the same rows, before anything is saved. */
export function UpdateOrganizationSettingsApproval({
  change,
}: {
  change: ChangeView;
}) {
  const { instructions, rest } = split(change);
  return (
    <AdminChangeDetails
      changed={
        instructions ? (
          <OrganizationInstructionsChange line={instructions} made={false} />
        ) : undefined
      }
      headline
      icon={IconToggleRight}
      result={rest}
    />
  );
}
