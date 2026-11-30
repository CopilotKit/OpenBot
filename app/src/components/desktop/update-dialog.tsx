import {
  DOESNT_UPDATE_ITSELF,
  updateOffered,
} from "@openbot/shared/desktop-updates";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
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
import { Progress, ProgressLabel } from "@/components/ui/progress";
import {
  desktopAppUpdateQueryOptions,
  invokeDesktop,
} from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import {
  checkForDesktopUpdate,
  closeUpdateDialog,
  installDesktopUpdate,
  useUpdateDialog,
} from "@/lib/desktop/update-dialog";

/** One host above routes. Its native operation survives a closed dialog and navigation. */
export function DesktopUpdateDialog() {
  const dialog = useUpdateDialog();
  const offer = useQuery({
    ...desktopAppUpdateQueryOptions(),
    refetchInterval: dialog.open || dialog.installing ? 500 : 60_000,
  });
  useEffect(() => {
    const open = () => {
      void checkForDesktopUpdate();
    };
    window.addEventListener("openbot:show-update", open);
    if (desktopShell())
      void invokeDesktop("set_update_ui", { ready: true }).catch(() => {});
    return () => {
      window.removeEventListener("openbot:show-update", open);
      if (desktopShell())
        void invokeDesktop("set_update_ui", { ready: false }).catch(() => {});
    };
  }, []);
  const data = offer.data;
  const checked = dialog.checked;
  // A legacy shell cannot distinguish a dismissed banner from a withdrawn offer. Keep an
  // explicit dismissed check only while this check has never observed a visible native offer.
  // Once native polling displayed an offer, a later null retires that checked snapshot too.
  const legacyOffer = useRef({ checked, observedVisibleOffer: false });
  if (legacyOffer.current.checked !== checked) {
    legacyOffer.current = { checked, observedVisibleOffer: false };
  }
  if (data?.version) legacyOffer.current.observedVisibleOffer = true;
  if (!desktopShell()) return null;
  const checkedVersion =
    checked?.found === "available" || checked?.found === "installing"
      ? checked.version
      : null;
  const checkStillAvailable =
    checkedVersion &&
    (data?.availableVersion !== undefined
      ? data.availableVersion === checkedVersion
      : !legacyOffer.current.observedVisibleOffer);
  const version =
    data?.version ?? (checkStillAvailable ? checkedVersion : null);
  const matchingCheck =
    checked?.found === "available" && checked.version === version
      ? checked
      : null;
  const nativeMatches = version !== null && data?.version === version;
  const readiness = (nativeMatches ? data.ready : null) ?? matchingCheck?.ready;
  const installing = data?.installing;
  const busy = dialog.installing || !!installing;
  const phase = data?.phase;
  const progress = installing?.total
    ? Math.min(
        100,
        Math.floor((installing.downloaded / installing.total) * 100),
      )
    : null;
  const error = dialog.checkError ?? dialog.installError;
  const notOffered =
    data?.updatesItself === false || checked?.found === "notOffered";
  const title = error
    ? "Couldn't update OpenBot"
    : dialog.checking
      ? "Checking for updates…"
      : busy
        ? installing?.restarting || phase === "restarting"
          ? "Restarting OpenBot…"
          : phase === "verifying"
            ? "Verifying update…"
            : phase === "installing"
              ? "Installing update…"
              : "Downloading update…"
        : notOffered
          ? "This version doesn't update itself"
          : version
            ? "Update available"
            : "OpenBot is up to date";
  const notes =
    nativeMatches && data.notes !== undefined
      ? data.notes
      : matchingCheck?.notes;
  return (
    <Dialog
      open={dialog.open}
      onOpenChange={(open) => {
        if (!open) closeUpdateDialog();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {version
              ? `OpenBot ${version}`
              : data?.current
                ? `OpenBot ${data.current}`
                : "OpenBot Desktop"}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {error ? (
            <p className="text-destructive" role="alert">
              {error}
            </p>
          ) : busy ? (
            <p className="text-muted-foreground">
              {installing?.restarting || phase === "restarting"
                ? "OpenBot will restart into the new version."
                : "You can close this window and check progress again later."}
            </p>
          ) : notOffered ? (
            <p role="status">{DOESNT_UPDATE_ITSELF}</p>
          ) : dialog.checking ? (
            <p className="text-muted-foreground">
              Looking for a newer release.
            </p>
          ) : version ? (
            <>
              <p className="text-muted-foreground" role="status">
                {updateOffered(version, readiness)}
              </p>
              <p className="text-muted-foreground">
                Updating installs the new version and restarts OpenBot.
              </p>
            </>
          ) : (
            <p className="text-muted-foreground" role="status">
              OpenBot {data?.current ?? (checked ? checked.current : "")} is up
              to date.
            </p>
          )}
          {dialog.checking || busy ? (
            <Progress
              value={
                busy &&
                phase !== "verifying" &&
                phase !== "installing" &&
                !installing?.restarting
                  ? progress
                  : null
              }
            >
              <ProgressLabel>
                {title}
                {progress !== null &&
                phase !== "verifying" &&
                phase !== "installing" &&
                !installing?.restarting
                  ? ` ${progress}%`
                  : ""}
              </ProgressLabel>
            </Progress>
          ) : null}
          {notes && !busy && !dialog.checking ? (
            <details>
              <summary className="cursor-pointer">Release notes</summary>
              <p className="mt-3 whitespace-pre-wrap text-muted-foreground">
                {notes}
              </p>
            </details>
          ) : null}
        </DialogBody>
        <DialogFooter>
          <Button size="sm" variant="outline" onClick={closeUpdateDialog}>
            {busy || dialog.checking ? "Close" : version ? "Later" : "Done"}
          </Button>
          {!busy && !dialog.checking && !notOffered && (error || version) ? (
            <Button
              size="sm"
              onClick={() => {
                if (!version || (error && !dialog.installError))
                  void checkForDesktopUpdate();
                else void installDesktopUpdate(version);
              }}
            >
              {error ? "Retry" : "Update now"}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
