import {
  DOESNT_UPDATE_ITSELF,
  type DesktopUpdateChannel,
  type DesktopUpdateSettings,
  UPDATE_CHANNEL_LABEL,
} from "@openbot/shared/desktop-updates";
import { IconAlertTriangle } from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, useRef } from "react";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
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
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { setUpdateChannelMutationOptions } from "@/lib/desktop/mutations";
import { desktopUpdateSettingsQueryOptions } from "@/lib/desktop/queries";
import { loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

const DESCRIPTIONS: Record<DesktopUpdateChannel, string> = {
  stable: "Tested releases for everyday use.",
  nightly:
    "One successful snapshot of main each night. Builds are experimental.",
  dev: "Latest successful builds from main. Builds can be extremely unstable.",
};
export function UpdateChannelPage() {
  return (
    <PageShell
      title="Release channel"
      description="Choose which releases this desktop app follows."
      backButton={{ label: "Updates", linkProps: { to: "/settings/updates" } }}
    >
      <UpdateChannelSettings />
    </PageShell>
  );
}
/** Settings query state, separate from the route shell so the native read can be exercised directly. */
export function UpdateChannelSettings() {
  const settings = useQuery(desktopUpdateSettingsQueryOptions());
  if (settings.isPending) return null;
  if (settings.error && missingSettingsCommand(settings.error)) {
    return (
      <p className="text-muted-foreground">
        This version of OpenBot Desktop doesn't offer release channel settings.
      </p>
    );
  }
  return (
    <>
      {settings.error ? (
        <div className="space-y-3">
          <p className="text-destructive" role="alert">
            {loadFailure(
              settings.error,
              "Couldn't load release channel settings. Try again.",
            )}
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={settings.isFetching}
            onClick={() => void settings.refetch()}
          >
            {settings.isFetching ? "Retrying…" : "Retry"}
          </Button>
        </div>
      ) : null}
      {settings.data ? <UpdateChannelForm settings={settings.data} /> : null}
    </>
  );
}

/** Only an explicit missing-command response proves that an older shell lacks this capability. */
function missingSettingsCommand(error: unknown): boolean {
  const message =
    typeof error === "string"
      ? error
      : error instanceof Error
        ? error.message
        : "";
  return (
    /^(?:command ["'`]?)(?:plugin:openbot-desktop\|)?update_settings["'`]? not found\.?$/i.test(
      message,
    ) ||
    /^unknown command ["'`]?(?:plugin:openbot-desktop\|)?update_settings["'`]?\.?$/i.test(
      message,
    )
  );
}

/** Exposed separately for interaction tests using real native query/mutation behavior. */
export function UpdateChannelForm({
  settings,
}: {
  settings: DesktopUpdateSettings;
}) {
  const [selected, setSelected] = useState(settings.channel);
  const [confirm, setConfirm] = useState(false);
  const [saved, setSaved] = useState(false);
  const safe = useRef<HTMLButtonElement>(null);
  const write = useMutation(setUpdateChannelMutationOptions(queryClient));
  const label = UPDATE_CHANNEL_LABEL[selected];
  // Eligibility comes from native policy. Losing it while the confirmation is open removes the dialog.
  const allowed = settings.availableChannels.filter(
    (channel) => channel === "stable" || settings.previewEligible,
  );
  const preview = selected !== "stable";
  const currentLabel = UPDATE_CHANNEL_LABEL[settings.channel];
  const currentAvailable = allowed.includes(selected);
  const apply = (acknowledgedPreviewRisk: boolean) => {
    if (!currentAvailable || (preview && !settings.previewEligible)) return;
    write.mutate(
      { channel: selected, acknowledgedPreviewRisk },
      {
        onSuccess: () => {
          setConfirm(false);
          setSaved(true);
        },
      },
    );
  };
  if (!settings.updatesItself)
    return <p className="text-muted-foreground">{DOESNT_UPDATE_ITSELF}</p>;
  if (!settings.previewEligible && settings.channel === "stable")
    return (
      <p className="text-muted-foreground">
        This desktop app follows Stable releases.
      </p>
    );
  return (
    <>
      <PageSection>
        <PageRows>
          <fieldset disabled={write.isPending} aria-label="Release channel">
            <legend className="sr-only">Release channel</legend>
            {allowed.map((channel, index) => (
              <div key={channel}>
                {index ? <Separator /> : null}
                <label htmlFor={`update-channel-${channel}`}>
                  <Item size="sm">
                    <input
                      type="radio"
                      id={`update-channel-${channel}`}
                      name="release-channel"
                      value={channel}
                      checked={selected === channel}
                      onChange={() => {
                        setSelected(channel);
                        setSaved(false);
                        write.reset();
                      }}
                      className="size-4 accent-primary"
                    />
                    <ItemContent>
                      <ItemTitle>
                        {UPDATE_CHANNEL_LABEL[channel]}
                        {channel === "stable" ? (
                          <span className="text-muted-foreground font-normal">
                            {" "}
                            · Recommended
                          </span>
                        ) : null}
                      </ItemTitle>
                      <ItemDescription>{DESCRIPTIONS[channel]}</ItemDescription>
                    </ItemContent>
                  </Item>
                </label>
              </div>
            ))}
          </fieldset>
        </PageRows>
      </PageSection>
      {preview ? (
        <PageSection>
          <PreviewRisk channel={selected} />
        </PageSection>
      ) : settings.channel !== "stable" ? (
        <PageSection>
          <p className="text-muted-foreground">
            Your installed version stays in place until a compatible stable
            release is available.
          </p>
        </PageSection>
      ) : null}
      {write.error ? (
        <p className="text-destructive" role="alert">
          {loadFailure(
            write.error,
            "Couldn't change the release channel. Try again.",
          )}
        </p>
      ) : null}
      {saved ? <p role="status">OpenBot now follows {label} updates.</p> : null}
      <div className="mt-6 flex justify-end gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={write.isPending}
          onClick={() => {
            setSelected(settings.channel);
            setSaved(false);
            setConfirm(false);
          }}
        >
          Cancel
        </Button>
        <Button
          size="sm"
          disabled={
            write.isPending ||
            !currentAvailable ||
            selected === settings.channel
          }
          onClick={() => (preview ? setConfirm(true) : apply(false))}
        >
          {write.isPending
            ? "Saving…"
            : preview
              ? `Enable ${label} updates`
              : "Use Stable updates"}
        </Button>
      </div>
      <p className="mt-4 text-sm text-muted-foreground">
        This preference applies to this desktop app, including when connected to
        OpenBot Cloud.
      </p>
      <Dialog
        open={confirm && settings.previewEligible && currentAvailable}
        onOpenChange={(open) => {
          if (!write.isPending) setConfirm(open);
        }}
      >
        <DialogContent
          role="alertdialog"
          initialFocus={safe}
          showCloseButton={false}
        >
          <DialogHeader>
            <DialogTitle>
              <span className="flex items-start gap-3">
                <IconAlertTriangle className="size-5 shrink-0 text-warning" />
                Are you sure you want to enable {label}?
              </span>
            </DialogTitle>
            <DialogDescription>
              {label} follows main. It can be extremely unstable.
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <PreviewRisk channel={selected} />
            {write.error ? (
              <p className="text-destructive" role="alert">
                {loadFailure(
                  write.error,
                  "Couldn't change the release channel. Try again.",
                )}
              </p>
            ) : null}
          </DialogBody>
          <DialogFooter className="flex-col items-stretch">
            <Button
              ref={safe}
              size="sm"
              disabled={write.isPending}
              onClick={() => setConfirm(false)}
            >
              {settings.channel === "stable"
                ? "Stay on Stable"
                : `Keep ${currentLabel}`}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={write.isPending}
              onClick={() => apply(true)}
            >
              {write.isPending ? "Saving…" : `I understand, enable ${label}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
function PreviewRisk({ channel }: { channel: DesktopUpdateChannel }) {
  const label = UPDATE_CHANNEL_LABEL[channel];
  return (
    <div className="space-y-3 text-sm text-muted-foreground">
      <p className="font-medium text-foreground">
        {label} follows main and can be extremely unstable.
      </p>
      <p>
        Features and behavior can change or disappear. Some changes may never
        ship in a stable release.
      </p>
      <p>
        These builds can break core functionality or prevent OpenBot from
        starting.
      </p>
      <p>
        {channel === "nightly"
          ? "Nightly provides one successful snapshot each night. A nightly schedule does not make the build stable."
          : "Dev receives successful main builds continuously."}{" "}
        You choose when to install and restart.
      </p>
      <p>
        You may not be able to return to Stable immediately. OpenBot waits for a
        compatible stable release to catch up.
      </p>
    </div>
  );
}
