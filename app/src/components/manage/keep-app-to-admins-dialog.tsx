import {
  BotsLoseAccess,
  useBotsLoseAccess,
} from "@/components/plugins/bots-lose-access";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useOffersAppsNarrowingPreview } from "@/lib/deployment/queries";
import { appsNarrowingPreviewQueryOptions } from "@/lib/enterprise/queries";

/**
 * ASKED BEFORE AN APP IS KEPT TO ADMINS, where the server says `appsNarrowingPreview`. Turning "Bot
 * owners can give it to their Bots" off takes the connector off every Bot whose owner gave it and
 * can no longer give it, and turning it on again gives none of it back. So the admin sees how many
 * Bots lose it first (`BotsLoseAccess`), the way locking connectors down says it.
 *
 * Mounted only while open, so the count is asked afresh each time.
 */
export function KeepAppToAdminsDialog({
  appId,
  title,
  onCancel,
  onConfirm,
}: {
  /** The app's id, as the list of apps answers it. */
  appId: string;
  title: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const loss = useBotsLoseAccess(
    useOffersAppsNarrowingPreview(),
    appsNarrowingPreviewQueryOptions({ app: appId, ownerGrants: "admin" }),
  );
  return (
    <Dialog onOpenChange={(next) => !next && onCancel()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Keep {title} to admins?</DialogTitle>
          <DialogDescription>
            Only an admin will be able to give it to a Bot.
          </DialogDescription>
        </DialogHeader>
        {loss.takesAway ? (
          <DialogBody className="mt-4 flex flex-col gap-3 overflow-y-auto">
            <BotsLoseAccess
              loss={loss}
              notBack="Letting Bot owners give it again won't give it back."
            />
          </DialogBody>
        ) : null}
        <DialogFooter className="mt-4">
          <Button onClick={onCancel} size="sm" type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={loss.waiting}
            onClick={onConfirm}
            size="sm"
            type="button"
          >
            Keep to admins
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
