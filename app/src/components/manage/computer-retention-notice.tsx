import { useQuery } from "@tanstack/react-query";
import { IconAlertTriangle, IconInfoCircle } from "@/components/icons";
import { copyDay } from "@/components/manage/workspace-snapshots-section";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { ComputerRetention } from "@/lib/api/generated/model";
import { computerRetentionQueryOptions } from "@/lib/computers/queries";
import { cn } from "@/lib/utils";

/**
 * When OpenBot removes the computer a Bot runs on because no Bot has used it, said on the Bot's
 * Computer page, as GitHub Codespaces marks a stopped codespace "Expiring in N days" before it
 * deletes it.
 *
 * A computer that is off and unused for `removeUnusedAfterDays` days loses its files, browser sign-ins
 * and saved copies, and the next Bot that needs it starts on a fresh one. The page warns in the last
 * `WARN_DAYS` days, and says so for a while after it happened. Where this OpenBot never removes unused
 * computers, nothing is drawn.
 *
 * After a reset or a failed restore there may be no computer, only saved copies of the one before. When
 * those are to be deleted, the page names that day instead.
 */

/** How far ahead the page warns that a computer's files will be removed. */
export const WARN_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Which notice a computer's retention calls for, if any. */
export function retentionNotice(
  retention: ComputerRetention | undefined,
  now: number = Date.now(),
): "warning" | "copies" | "removed" | null {
  if (!retention || retention.removeUnusedAfterDays === null) return null;
  if (
    retention.removesAt !== null &&
    new Date(retention.removesAt).getTime() - now <= WARN_DAYS * DAY_MS
  )
    return "warning";
  if (retention.removesSavedCopiesAt) return "copies";
  if (retention.removedAt !== null) return "removed";
  return null;
}

/**
 * The notice for the computer this Bot runs on for the person reading. Drawn only while removal is
 * near, or after it happened; a refusal, an unread answer or retention turned off draws nothing.
 */
export function ComputerRetentionNotice({
  botId,
  className,
  enabled = true,
}: {
  botId: string;
  className?: string;
  /** False until the page knows this OpenBot has computers for Bots. */
  enabled?: boolean;
}) {
  const retention = useQuery({
    ...computerRetentionQueryOptions(botId),
    enabled,
  });
  const data = retention.data;
  const notice = retentionNotice(data);
  if (!data || notice === null) return null;

  if (notice === "warning" && data.removesAt !== null)
    return (
      <Alert
        className={cn(className)}
        data-slot="computer-retention"
        variant="warning"
      >
        <IconAlertTriangle />
        <AlertTitle>
          This computer's files and browser sign-ins will be removed on{" "}
          {copyDay(data.removesAt)}.
        </AlertTitle>
        <AlertDescription>
          {data.unusedSince !== null
            ? `No Bot has used it since ${copyDay(data.unusedSince)}. `
            : null}
          If a Bot uses it before then, everything stays.
        </AlertDescription>
      </Alert>
    );

  if (notice === "copies" && data.removesSavedCopiesAt)
    return (
      <Alert
        className={cn(className)}
        data-slot="computer-retention"
        variant="warning"
      >
        <IconAlertTriangle />
        <AlertTitle>
          Saved copies of this computer's earlier files will be deleted on{" "}
          {copyDay(data.removesSavedCopiesAt)}.
        </AlertTitle>
        <AlertDescription>
          If a Bot uses the computer before then, they're kept until newer daily
          copies replace them.
        </AlertDescription>
      </Alert>
    );

  if (data.removedAt === null) return null;
  return (
    <Alert
      className={cn(className)}
      data-slot="computer-retention"
      role="status"
    >
      <IconInfoCircle />
      <AlertTitle>
        On {copyDay(data.removedAt)}, OpenBot removed this computer's files and
        browser sign-ins.
      </AlertTitle>
      <AlertDescription>
        No Bot had used it for {data.removeUnusedAfterDays} days. Bots on it now
        start on a fresh computer.
      </AlertDescription>
    </Alert>
  );
}
