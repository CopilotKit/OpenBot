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
import { setAppsLockedDownMutationOptions } from "@/lib/enterprise/mutations";
import { appsSettingQueryOptions } from "@/lib/enterprise/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import { ControlsSection } from "./controls-section";

/**
 * Admin, Apps: whether the organization's apps are open (the default) or locked down.
 *
 * Opening is immediate: it takes nothing from anybody. Locking down asks first, because it changes
 * what giving does for everybody, and it is the one moment the admin can also take back what OpenBot
 * gave Bots by itself while apps were open. That is off unless they tick it.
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
                <DialogBody className="mt-4 flex flex-col gap-3">
                  <p className="text-muted-foreground text-sm">
                    Bots keep their existing access unless you take it back
                    here.
                  </p>
                  <label
                    className="flex items-start gap-2 text-sm"
                    htmlFor={takeBackId}
                  >
                    <Checkbox
                      checked={takeBack}
                      className="mt-0.5"
                      id={takeBackId}
                      onCheckedChange={(checked) =>
                        setTakeBack(checked === true)
                      }
                    />
                    <span>
                      Also take back access OpenBot gave automatically
                      <span className="mt-1 block text-muted-foreground">
                        This takes away each Bot's access to its owner's
                        connected accounts, plus access to connectors that need
                        no sign-in. Access set by hand stays.
                      </span>
                    </span>
                  </label>
                </DialogBody>
                <DialogFooter className="mt-4">
                  <Button
                    onClick={close}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    Keep automatic access
                  </Button>
                  <Button
                    disabled={lock.isPending}
                    onClick={() => {
                      lock.mutate({
                        lockedDown: true,
                        takeBackWhatOpenGave: takeBack,
                      });
                      close();
                    }}
                    size="sm"
                    type="button"
                  >
                    Require approval
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </>
        );
      }}
    </ControlsSection>
  );
}
