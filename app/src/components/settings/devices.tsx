import { formatDateTime } from "@openbot/shared/time-text";
import {
  useInfiniteQuery,
  useMutation,
  useMutationState,
  useQuery,
} from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { IconDevices, IconSend } from "@/components/icons";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { updateRoutingQueryOptions } from "@/lib/bot-lifecycle/queries";
import {
  type Delivery,
  deliveriesQueryOptions,
  devicesQueryOptions,
  removePushDeviceKey,
  removePushDeviceMutationOptions,
} from "@/lib/delivery";
import { failureSaid, isHeld } from "@/lib/load-failure";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/**
 * Whether OpenBot holding off is already said on this page, by "Where updates go" above
 * (`UpdateRoutingSection`), whose read it holds off at the same time. Said there once, not again
 * under each section.
 */
function useHoldSaidAbove(): boolean {
  const routing = useQuery(updateRoutingQueryOptions());
  return routing.data === undefined && isHeld(routing.error);
}

const PLATFORM: Record<"ios" | "android", string> = {
  ios: "iOS",
  android: "Android",
};

/** Each channel as the switches under "Where updates go" name it. */
const CHANNEL: Record<Delivery["transport"], string> = {
  push: "Push",
  slack: "Slack",
  teams: "Microsoft Teams",
  sms: "SMS",
};

/**
 * What a delivery was about, as the kind of update it was routed under in "Where updates go", so a
 * row can be matched to the switch that let it through: a Bot's reply goes out as Progress, an
 * approval as a Decision, and a check-in ping as Something needs you.
 */
const KIND: Record<Delivery["kind"], string> = {
  reply: "Progress",
  approval: "Decision",
  question: "Question",
  attention: "Something needs you",
};

/**
 * Where a delivery got to. `accepted` is the provider taking it without saying yet that it arrived,
 * and `unknown` is a send that may or may not have gone; the error under the row says which.
 */
const STATE: Partial<Record<string, string>> = {
  queued: "Waiting to send",
  running: "Sending",
  accepted: "Sending",
  sent: "Sent",
  delivered: "Delivered",
  failed: "Failed",
  unknown: "Not confirmed",
  opted_out: "Not sent",
};

/**
 * A delivery's line under its kind: how it went out, where it got to, and when. A state a newer
 * server sends that this app doesn't know is left out.
 */
export function deliveryLine(
  delivery: Pick<Delivery, "transport" | "state" | "createdAt">,
): string {
  return [
    CHANNEL[delivery.transport],
    STATE[delivery.state],
    formatDateTime(delivery.createdAt),
  ]
    .filter(Boolean)
    .join(" · ");
}

/** The phones that receive push notifications for every one of the person's Bots. */
export function NativeDevices() {
  const devices = useQuery(devicesQueryOptions());
  const remove = useMutation(removePushDeviceMutationOptions(queryClient));
  // The phones being removed: each row waits on its own removal alone.
  const removing = useMutationState({
    filters: { mutationKey: removePushDeviceKey, status: "pending" },
    select: (write) => write.state.variables as string,
  });
  /** The phone asked about before it is removed, kept while the dialog closes. */
  const [dropping, setDropping] = useState<{ id: string; name: string } | null>(
    null,
  );
  const [asking, setAsking] = useState(false);
  const saidAbove = useHoldSaidAbove() && isHeld(devices.error);
  // A refused removal is said in the dialog that asked, while it is open.
  const error =
    (saidAbove ? null : devices.error) ?? (asking ? null : remove.error);
  return (
    <PageSection
      description="Sign in to the OpenBot app on your phone and turn on notifications to add it here."
      title="Your devices"
    >
      {error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
      {devices.isPending || !devices.data ? (
        <NotReadYet
          className="mt-4"
          loading="Loading your devices"
          read={devices}
          said="Couldn't load your devices. Try again in a moment."
          saidElsewhere
        />
      ) : devices.data.length === 0 ? (
        <PageEmpty icon={IconDevices} title="No devices yet">
          Phones and computers you sign in on show up here.
        </PageEmpty>
      ) : (
        <PageRows>
          {devices.data.map((device, index) => (
            <Fragment key={device.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{PLATFORM[device.platform]}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Button
                    disabled={removing.includes(device.id)}
                    onClick={() => {
                      remove.reset();
                      setDropping({
                        id: device.id,
                        name: PLATFORM[device.platform],
                      });
                      setAsking(true);
                    }}
                    size="sm"
                    variant="outline"
                  >
                    {removing.includes(device.id) ? "Removing…" : "Remove"}
                  </Button>
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
      <ConfirmDialog
        action="Remove"
        error={remove.error}
        onConfirm={() => {
          if (!dropping) return;
          remove.mutate(dropping.id, { onSuccess: () => setAsking(false) });
        }}
        onOpenChange={setAsking}
        open={asking}
        pending={dropping !== null && removing.includes(dropping.id)}
        pendingAction="Removing…"
        title={`Remove this ${dropping?.name ?? ""} device?`}
      >
        <p>
          It stops getting notifications from your Bots. Turn on notifications
          in the OpenBot app on it to add it again.
        </p>
      </ConfirmDialog>
    </PageSection>
  );
}

/**
 * What was sent to the person outside the web app, most recent first, with any failure: the newest
 * page, and older ones on Show more, so every delivery can be read back however long ago it went.
 */
export function RecentDeliveries() {
  const deliveries = useInfiniteQuery(deliveriesQueryOptions());
  const saidAbove = useHoldSaidAbove() && isHeld(deliveries.error);
  return (
    <PageSection title="Recent deliveries">
      {deliveries.error && !saidAbove && !deliveries.isFetchNextPageError ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(deliveries.error)}
        </p>
      ) : null}
      {deliveries.isPending || !deliveries.data ? (
        <NotReadYet
          className="mt-4"
          loading="Loading recent deliveries"
          read={deliveries}
          said="Couldn't load recent deliveries. Try again in a moment."
          saidElsewhere
        />
      ) : deliveries.data.length === 0 ? (
        <PageEmpty icon={IconSend} title="No deliveries yet">
          Notifications sent to your devices show up here.
        </PageEmpty>
      ) : (
        <PageRows>
          {deliveries.data.map((delivery, index) => (
            <Fragment key={delivery.id}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{KIND[delivery.kind]}</ItemTitle>
                  <ItemDescription>{deliveryLine(delivery)}</ItemDescription>
                  {delivery.error ? (
                    <ItemDescription className="line-clamp-none text-destructive">
                      {delivery.error}
                    </ItemDescription>
                  ) : null}
                </ItemContent>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
      {deliveries.hasNextPage ? (
        <div className="mt-3 flex flex-col items-start gap-2">
          {deliveries.isFetchNextPageError ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(deliveries.error)}
            </p>
          ) : null}
          <Button
            disabled={deliveries.isFetchingNextPage}
            onClick={() => void deliveries.fetchNextPage()}
            size="sm"
            type="button"
            variant="outline"
          >
            Show more
          </Button>
        </div>
      ) : null}
    </PageSection>
  );
}
