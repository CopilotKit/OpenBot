import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { IconLifebuoy } from "@/components/icons";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toast";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { saveTroubleshootingLogs } from "@/lib/troubleshooting/logs";

/** The one toast that says where the logs were saved; a second save replaces it. */
const SAVED_TOAST = "troubleshooting-logs-saved";

/**
 * Saving the troubleshooting logs (`lib/troubleshooting/logs.ts`), and the toast that says where they
 * were saved and what was taken out. Shared by the account menu's Help and Help in Settings.
 */
export function useSaveTroubleshootingLogs() {
  const { data: person } = useQuery(currentUserQueryOptions());
  const [saving, setSaving] = useState(false);
  const save = () => {
    setSaving(true);
    void saveTroubleshootingLogs(person ?? undefined, currentOrganizationId())
      .then(({ said }) =>
        toast.add({
          id: SAVED_TOAST,
          title: "Troubleshooting logs saved",
          description: said,
          type: "success",
        }),
      )
      .catch(() =>
        toast.add({
          id: SAVED_TOAST,
          title: "Couldn't save the troubleshooting logs. Try again.",
          type: "error",
        }),
      )
      .finally(() => setSaving(false));
  };
  return { save, saving };
}

/**
 * Get troubleshooting logs, in the account menu: one file to send in when something went wrong.
 */
export function TroubleshootingLogsMenuItem({
  className,
}: {
  className?: string;
}) {
  const { save, saving } = useSaveTroubleshootingLogs();
  return (
    <DropdownMenuItem className={className} disabled={saving} onClick={save}>
      <IconLifebuoy />
      Get troubleshooting logs
    </DropdownMenuItem>
  );
}
