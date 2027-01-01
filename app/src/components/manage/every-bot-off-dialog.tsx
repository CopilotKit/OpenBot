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
import { useOffersAppsNarrowingPreviewAllChanges } from "@/lib/deployment/queries";
import { appsNarrowingPreviewQueryOptions } from "@/lib/enterprise/queries";

/**
 * ASKED BEFORE EVERY BOT IS TURNED OFF, where the server says `appsNarrowingPreviewAllChanges`.
 * Turning it off takes the connector off every Bot it gave it to, an admin's included, since no
 * owner gave it. What a Bot was given any other way stays. So the admin sees how many Bots lose it
 * first (`BotsLoseAccess`), the way keeping a connector to admins says it.
 *
 * Mounted only while open, so the count is asked afresh each time.
 */
export function EveryBotOffDialog({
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
    useOffersAppsNarrowingPreviewAllChanges(),
    appsNarrowingPreviewQueryOptions({ app: appId, everyBot: false }),
  );
  return (
    <Dialog onOpenChange={(next) => !next && onCancel()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Stop giving {title} to every Bot?</DialogTitle>
          <DialogDescription>
            Only the Bots it's given to will be able to use it.
          </DialogDescription>
        </DialogHeader>
        {loss.takesAway ? (
          <DialogBody className="mt-4 flex flex-col gap-3 overflow-y-auto">
            <BotsLoseAccess
              loss={loss}
              why="given to every Bot"
              notBack="Turning Every Bot on again gives it to every Bot again."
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
            Turn off
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
