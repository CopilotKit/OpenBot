import { IconCloudCog, IconShieldX } from "@/components/icons";
import {
  type AdminCardState,
  AdminChangeCard,
  AdminChangeDetails,
} from "./admin-card-parts";
import type { ChangeView, ManagedUpdatesResult } from "./admin-tool-results";

/**
 * `set_managed_updates`: managed updates turned on or off where CopilotKit Intelligence owns them,
 * drawn as Admin, Managed updates draws its switch: what it was and what it is now, and, when off,
 * that security fixes will not install.
 */

export function SetManagedUpdatesCard({
  result,
  state,
  message,
}: {
  result?: ManagedUpdatesResult;
  state: AdminCardState;
  message?: string;
}) {
  return (
    <AdminChangeCard
      caption={
        result ? `${result.organization} · Managed updates` : "Managed updates"
      }
      footer={
        result?.securityFixesBlocked ? (
          <p className="px-4 py-3 text-destructive text-sm">
            Security fixes will not install while managed updates are off.
          </p>
        ) : undefined
      }
      icon={IconCloudCog}
      message={message}
      result={result}
      rowIcon={IconShieldX}
      state={state}
      title={result?.summary ?? "Turn managed updates on or off"}
    />
  );
}

/** What the approval card shows while it waits: the same row, before anything changes. */
export function SetManagedUpdatesApproval({ change }: { change: ChangeView }) {
  return <AdminChangeDetails headline icon={IconShieldX} result={change} />;
}
