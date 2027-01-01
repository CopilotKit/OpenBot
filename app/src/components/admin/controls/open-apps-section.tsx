import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useEdition } from "@/components/edition/for-a-team";
import { PageRows } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import type {
  AppsLockDownPreviewApp,
  AppsTakenBackApp,
} from "@/lib/api/generated/model";
import { useOffersAppsLockDownPreview } from "@/lib/deployment/queries";
import { setAppsLockedDownMutationOptions } from "@/lib/enterprise/mutations";
import {
  appsLockDownPreviewQueryOptions,
  appsSettingQueryOptions,
} from "@/lib/enterprise/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import { ControlsSection } from "./controls-section";

/**
 * Admin, Apps: whether the organization's apps are open (the default) or locked down.
 *
 * Opening is immediate: it takes nothing from anybody. Locking down asks first, because it changes
 * what giving does for everybody, and it is the one moment the admin can also take back what OpenBot
 * gave Bots by itself while apps were open. That is off unless they tick it. Where the server says
 * so, locking down also takes each app off the Bots whose owners can no longer give it, and the
 * dialog says how many Bots lose which apps first (`ConfirmLockDown`). Once locked, the row says how
 * many Bots did lose which apps, from the server's count of what it removed (`takenBack`): the
 * preview can be short if a Bot was given an app in between. An older server, or a lock that took
 * nothing back, says nothing more.
 */
export function OpenAppsSection() {
  const [confirming, setConfirming] = useState(false);
  const [takeBack, setTakeBack] = useState(false);
  const takeBackId = useId();
  const edition = useEdition();
  // Its own resource: the switch is not one of the settings the overview reads.
  const setting = useQuery({
    ...appsSettingQueryOptions(),
    enabled: edition === "team",
  });
  const lock = useMutation(setAppsLockedDownMutationOptions(queryClient));
  const close = () => {
    setConfirming(false);
    setTakeBack(false);
  };
  return (
    <ControlsSection
      description="When access is automatic, each Bot can use its owner's connected accounts and connectors that need no sign-in. Rules for individual connectors and Bots still apply."
      title="Giving Bots access to connectors"
    >
      {() => {
        // What is in force, as the server last said: the row's words never claim it before.
        const open = setting.data?.lockedDown !== true;
        // The switch shows the pressed value at once, dimmed until the server has changed it.
        const pressed = lock.isPending ? !lock.variables.lockedDown : open;
        const failure = lock.error ?? setting.error;
        // What the lock just done took back, as the server counted it from what it removed. Only its
        // answer carries it, and only when it locked down apps that were open.
        const takenBack =
          !lock.isPending && lock.data?.lockedDown === true
            ? lock.data.takenBack
            : undefined;
        return (
          <>
            {failure ? (
              <p className="mt-4 text-destructive text-sm" role="alert">
                {lock.error
                  ? failureSaid(lock.error)
                  : loadFailure(
                      setting.error,
                      "Couldn't load connector access settings. Try again in a moment.",
                    )}
              </p>
            ) : null}
            <PageRows>
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>Give Bots access automatically</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    {open
                      ? "People's Bots can use every action available through their owners' connected accounts."
                      : "An admin approves each connector request. Approval gives the Bot only the read-only actions."}
                  </ItemDescription>
                  {takenBack && takenBack.bots > 0 ? (
                    <ItemDescription className="line-clamp-none" role="status">
                      {botsLost(takenBack.bots)} access to connectors their
                      owners can no longer give:{" "}
                      {connectorsWithCounts(takenBack.apps)}.
                    </ItemDescription>
                  ) : null}
                </ItemContent>
                <ItemActions>
                  <Switch
                    aria-label="Give Bots access automatically"
                    checked={pressed}
                    disabled={lock.isPending || !setting.data}
                    onCheckedChange={(checked) => {
                      if (checked) lock.mutate({ lockedDown: false });
                      else setConfirming(true);
                    }}
                  />
                </ItemActions>
              </Item>
            </PageRows>
            <Dialog
              onOpenChange={(next) => (next ? undefined : close())}
              open={confirming}
            >
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>
                    Require approval for connector access?
                  </DialogTitle>
                  <DialogDescription>
                    An admin will approve each connector request. Approval gives
                    the Bot only the read-only actions. Bot owners can give
                    access once an admin makes the connector available to them.
                  </DialogDescription>
                </DialogHeader>
                <ConfirmLockDown
                  confirm={() => {
                    lock.mutate({
                      lockedDown: true,
                      takeBackWhatOpenGave: takeBack,
                    });
                    close();
                  }}
                  keepOpen={close}
                  locking={lock.isPending}
                  setTakeBack={setTakeBack}
                  takeBack={takeBack}
                  takeBackId={takeBackId}
                />
              </DialogContent>
            </Dialog>
          </>
        );
      }}
    </ControlsSection>
  );
}

/** "1 Bot loses", "3 Bots lose". */
function botsLose(count: number): string {
  return count === 1 ? "1 Bot loses" : `${count} Bots lose`;
}

/** "1 Bot lost", "3 Bots lost": what a lock that is done took back. */
function botsLost(count: number): string {
  return count === 1 ? "1 Bot lost" : `${count} Bots lost`;
}

/** "GitHub (2), Notion (1)": each connector with how many Bots, a count never wrapped from its name. */
function connectorsWithCounts(
  apps: (AppsLockDownPreviewApp | AppsTakenBackApp)[],
): string {
  return apps.map((app) => `${app.name}\u00a0(${app.bots})`).join(", ");
}

/**
 * The dialog's body and footer. Drawn only while the dialog is open, so the count it asks for is
 * asked afresh each time it opens (`appsLockDownPreviewQueryOptions`).
 *
 * Where the server says `appsLockDownPreview`, locking down takes each connector off the Bots whose
 * owners can no longer give it, and nothing comes back when access is automatic again. So the dialog
 * says how many Bots lose which connectors before the admin confirms, and Require approval waits for
 * that count: it never confirms on a count that isn't there yet. If the count can't be loaded, the
 * dialog says so and still lets the admin go on. A server that doesn't say takes nothing back
 * by itself, so nothing is asked and nothing claimed there.
 */
function ConfirmLockDown({
  confirm,
  keepOpen,
  locking,
  setTakeBack,
  takeBack,
  takeBackId,
}: {
  confirm: () => void;
  keepOpen: () => void;
  locking: boolean;
  setTakeBack: (takeBack: boolean) => void;
  takeBack: boolean;
  takeBackId: string;
}) {
  const offers = useOffersAppsLockDownPreview();
  const preview = useQuery({
    ...appsLockDownPreviewQueryOptions(),
    enabled: offers === true,
  });
  // Whether this lock-down takes connectors off Bots: as the count says, or, when it couldn't be
  // loaded, as the server promises.
  const takesAway =
    offers === true &&
    (preview.isError || (preview.data !== undefined && preview.data.bots > 0));
  const waiting =
    offers === undefined ||
    (offers === true && (preview.isPending || preview.isFetching));
  return (
    <>
      <DialogBody className="mt-4 flex flex-col gap-3 overflow-y-auto">
        {offers === true && preview.isError ? (
          <p className="text-destructive text-sm" role="alert">
            {loadFailure(
              preview.error,
              "Couldn't load which Bots would lose access.",
            )}{" "}
            Bots still lose connectors their owners can no longer give.
          </p>
        ) : offers === true && preview.data && preview.data.bots > 0 ? (
          <p className="text-sm">
            {botsLose(preview.data.bots)} access to connectors their owners can
            no longer give: {connectorsWithCounts(preview.data.apps)}.
          </p>
        ) : null}
        {takesAway ? (
          <p className="text-muted-foreground text-sm">
            Turning automatic access back on won't give it back.
          </p>
        ) : null}
        <p className="text-muted-foreground text-sm">
          {takesAway
            ? "Other access stays unless you take it back here."
            : "Bots keep their existing access unless you take it back here."}
        </p>
        <label className="flex items-start gap-2 text-sm" htmlFor={takeBackId}>
          <Checkbox
            checked={takeBack}
            className="mt-0.5"
            id={takeBackId}
            onCheckedChange={(checked) => setTakeBack(checked === true)}
          />
          <span>
            Also take back access OpenBot gave automatically
            <span className="mt-1 block text-muted-foreground">
              This takes away each Bot's access to its owner's connected
              accounts, plus access to connectors that need no sign-in. Access
              set by hand stays.
            </span>
          </span>
        </label>
      </DialogBody>
      <DialogFooter className="mt-4">
        <Button onClick={keepOpen} size="sm" type="button" variant="outline">
          Keep automatic access
        </Button>
        <Button
          disabled={locking || waiting}
          onClick={confirm}
          size="sm"
          type="button"
        >
          Require approval
        </Button>
      </DialogFooter>
    </>
  );
}
