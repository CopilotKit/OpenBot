import {
  infiniteQueryOptions,
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import { listDeliveries } from "@/lib/api/generated/deliveries/deliveries";
import {
  confirmPhoneDestination,
  connectEmailDestination,
  deleteDestination,
  linkChatDestination,
  listDestinations,
  verifyPhoneDestination,
} from "@/lib/api/generated/destinations/destinations";
import { deleteDevice, listDevices } from "@/lib/api/generated/devices/devices";
import type {
  ConnectEmailDestinationRequest,
  Delivery,
  Destination,
  Device,
} from "@/lib/api/generated/model";
import { listNotificationTransports } from "@/lib/api/generated/notification-settings/notification-settings";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import type { UpdateTransport } from "@/lib/bot-lifecycle/queries";
import { ClientError } from "@/lib/client";
import { inBackground } from "@/lib/in-background";
import { hinted } from "@/lib/live/hinted";

/**
 * How a person's Bots reach them outside OpenBot, through the API: their phones for push
 * notifications, the Slack, Teams, email and phone destinations their conversations continue in,
 * what was sent to them, and which of those ways this deployment has. Each is the person's own
 * (`me`).
 */

export type { Delivery, Destination, Device };

/** Whether each way of reaching a person is set up on this deployment. */
export type Transports = Record<UpdateTransport, boolean>;

export const deliveryKeys = {
  all: ["delivery"] as const,
  destinations: ["delivery", "destinations"] as const,
  devices: ["delivery", "devices"] as const,
  deliveries: ["delivery", "deliveries"] as const,
  transports: ["delivery", "transports"] as const,
};

const ME = "me";
const FALLBACK = "Could not load reachability";

/** Every page of a list that holds a handful at most, so a screen reads it whole. */
async function everyPage<T>(
  page: (cursor: string | undefined) => Promise<{
    items: T[];
    nextCursor: string | null;
  }>,
): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | undefined;
  do {
    const next = await page(cursor);
    all.push(...next.items);
    cursor = next.nextCursor ?? undefined;
  } while (cursor);
  return all;
}

const paging = (cursor: string | undefined) => ({
  limit: 100,
  ...(cursor ? { cursor } : {}),
});

/** Where the person's conversations continue now, the first connected first. */
export function destinationsQueryOptions() {
  return queryOptions({
    queryKey: deliveryKeys.destinations,
    queryFn: ({ signal }): Promise<Destination[]> =>
      everyPage(async (cursor) => {
        const page = await listDestinations(
          organizationId(),
          ME,
          paging(cursor),
          { signal, fallback: FALLBACK },
        );
        return { items: page.destinations, nextCursor: page.nextCursor };
      }),
    // A Slack or Teams link is finished from the chat app: the server says so (`deliveries`), and the
    // list is read again then, not every ten seconds.
    ...hinted("deliveries"),
  });
}

/** The person's phones that get push notifications. */
export function devicesQueryOptions() {
  return queryOptions({
    queryKey: deliveryKeys.devices,
    queryFn: ({ signal }): Promise<Device[]> =>
      everyPage(async (cursor) => {
        const page = await listDevices(organizationId(), ME, paging(cursor), {
          signal,
          fallback: FALLBACK,
        });
        return { items: page.devices, nextCursor: page.nextCursor };
      }),
    ...hinted("deliveries"),
  });
}

/** How many deliveries one page shows: the API's own default page. */
const DELIVERIES_PAGE = 50;

/** One page of what was sent, and where the next one starts. */
export type DeliveriesPage = {
  deliveries: Delivery[];
  nextCursor: string | null;
};

/**
 * What was sent to the person outside OpenBot, newest first, a page at a time: the newest page, and
 * each older page when asked for (`fetchNextPage`). The outbox grows for as long as the person has
 * Bots, so it is never read to its end by itself; it was once the newest hundred, and nothing older
 * could be seen.
 */
export function deliveriesQueryOptions() {
  return infiniteQueryOptions({
    queryKey: deliveryKeys.deliveries,
    queryFn: async ({ pageParam, signal }): Promise<DeliveriesPage> => {
      const page = await listDeliveries(
        organizationId(),
        ME,
        {
          limit: DELIVERIES_PAGE,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal, fallback: FALLBACK },
      );
      return { deliveries: page.deliveries, nextCursor: page.nextCursor };
    },
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    select: (data): Delivery[] => data.pages.flatMap((page) => page.deliveries),
    ...hinted("deliveries"),
  });
}

/** Which of push, Slack, Teams, email and text messages this deployment has set up. */
export function transportsQueryOptions() {
  return queryOptions({
    queryKey: deliveryKeys.transports,
    queryFn: async ({ signal }): Promise<Transports> => {
      const offered = await everyPage(async (cursor) => {
        const page = await listNotificationTransports(
          organizationId(),
          paging(cursor),
          { signal, fallback: FALLBACK },
        );
        return {
          items: page.notificationTransports,
          nextCursor: page.nextCursor,
        };
      });
      const set = new Set(offered.map((transport) => transport.id));
      return {
        push: set.has("push"),
        slack: set.has("slack"),
        teams: set.has("teams"),
        email: set.has("email"),
        sms: set.has("sms"),
      };
    },
    // Set where OpenBot runs and read at its start, so it doesn't change while a screen is open.
    staleTime: 60_000,
  });
}

/** A one-time `link <code>` message for the OpenBot app in Slack or Teams. */
export type ChatLink = {
  platform: "slack" | "teams";
  code: string;
  command: string;
  /** When the code stops working, in milliseconds since the epoch. */
  expiresAt: number;
};

export async function startChatLink(target: {
  channelId: string;
  agentId: string;
  platform: "slack" | "teams";
}): Promise<ChatLink> {
  const link = await linkChatDestination(
    organizationId(),
    ME,
    {
      platform: target.platform,
      conversationId: target.channelId,
      botId: target.agentId,
    },
    { "Idempotency-Key": idempotencyKey() },
    {
      fallback: `Could not start linking ${target.platform === "teams" ? "Teams" : "Slack"}`,
    },
  );
  return { ...link, expiresAt: Date.parse(link.expiresAt) };
}

/** Text a verification code to a phone. The verification's id is what confirms it. */
export async function startSms(target: {
  channelId: string;
  agentId: string;
  phone: string;
}): Promise<string> {
  const verification = await verifyPhoneDestination(
    organizationId(),
    ME,
    {
      phone: target.phone,
      conversationId: target.channelId,
      botId: target.agentId,
    },
    { "Idempotency-Key": idempotencyKey() },
    { fallback: "Could not verify this phone" },
  );
  return verification.verificationId;
}

export function confirmSms(challengeId: string, code: string) {
  return confirmPhoneDestination(
    organizationId(),
    ME,
    { verificationId: challengeId, code },
    { "Idempotency-Key": idempotencyKey() },
    { fallback: "Could not confirm this phone" },
  );
}

/** Something already gone is done: the API answers it as not found. */
async function gone(remove: () => Promise<unknown>) {
  try {
    await remove();
  } catch (error) {
    if (error instanceof ClientError && error.status === 404) return;
    throw error;
  }
}

export function removeDeliveryBinding(id: string) {
  return gone(() =>
    deleteDestination(
      organizationId(),
      ME,
      id,
      { "Idempotency-Key": idempotencyKey() },
      { fallback: "Could not disconnect" },
    ),
  );
}

export function removePushDevice(id: string) {
  return gone(() =>
    deleteDevice(
      organizationId(),
      ME,
      id,
      { "Idempotency-Key": idempotencyKey() },
      { fallback: "Could not remove this device" },
    ),
  );
}

/** The removals of a phone that are out, read by each phone's row (`variables` is its id). */
export const removePushDeviceKey = [...deliveryKeys.devices, "remove"] as const;

/**
 * A row that leaves its list once the server has removed it, not before: until then it still gets
 * what is sent. The rest of the list is read again behind the screen, after a refusal too.
 */
function removedFrom<Row extends { id: string }>(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
) {
  return {
    onSuccess: (_answer: unknown, id: string) => {
      queryClient.setQueryData<Row[]>(queryKey, (rows) =>
        rows?.filter((row) => row.id !== id),
      );
      inBackground(queryClient.invalidateQueries({ queryKey }));
    },
    onError: () => inBackground(queryClient.invalidateQueries({ queryKey })),
  };
}

export function removePushDeviceMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: removePushDeviceKey,
    mutationFn: removePushDevice,
    ...removedFrom<Device>(queryClient, deliveryKeys.devices),
  });
}

export function removeDeliveryBindingMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: removeDeliveryBinding,
    ...removedFrom<Destination>(queryClient, deliveryKeys.destinations),
  });
}

/**
 * Ask for a one-time `link <code>` message. No `queryClient`: nothing is linked until the code is
 * sent from Slack or Teams, so nothing cached has changed yet and there is nothing to invalidate.
 */
export function startChatLinkMutationOptions() {
  return mutationOptions({ mutationFn: startChatLink });
}

/**
 * Text a verification code to a phone. No `queryClient`, for the same reason as a link message: the
 * phone is not connected until the code comes back through `confirmSms`.
 */
export function startSmsMutationOptions() {
  return mutationOptions({ mutationFn: startSms });
}

export function confirmSmsMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      challengeId,
      code,
    }: {
      challengeId: string;
      code: string;
    }) => confirmSms(challengeId, code),
    // The phone the server connected is listed on its answer; the list is read again behind it.
    onSuccess: ({ destination }) => {
      queryClient.setQueryData<Destination[]>(
        deliveryKeys.destinations,
        (destinations) =>
          destinations && [
            ...destinations.filter((each) => each.id !== destination.id),
            destination,
          ],
      );
      inBackground(
        queryClient.invalidateQueries({ queryKey: deliveryKeys.destinations }),
      );
    },
  });
}

/**
 * A one-time `link <code>` email after OpenBot accepted Gmail OAuth or IMAP credentials.
 * Credentials are never returned; outbound defaults to draft mode.
 */
export type EmailLink = {
  mailbox: string;
  provider: "gmail" | "imap";
  code: string;
  command: string;
  sendMode: "draft" | "auto";
  /** When the code stops working, in milliseconds since the epoch. */
  expiresAt: number;
};

/**
 * Accept Gmail OAuth or IMAP/SMTP credentials and answer with the message to email. No
 * `queryClient`: the mailbox is not connected until the code is emailed from an allow-listed
 * address.
 */
export async function startEmail(
  target: {
    channelId: string;
    agentId: string;
  } & Omit<ConnectEmailDestinationRequest, "conversationId" | "botId">,
): Promise<EmailLink> {
  const { channelId, agentId, ...credentials } = target;
  const link = await connectEmailDestination(
    organizationId(),
    ME,
    {
      ...credentials,
      conversationId: channelId,
      botId: agentId,
    },
    { "Idempotency-Key": idempotencyKey() },
    { fallback: "Could not connect this mailbox" },
  );
  return {
    mailbox: link.mailbox,
    provider: link.provider,
    code: link.code,
    command: link.command,
    sendMode: link.sendMode,
    expiresAt: Date.parse(link.expiresAt),
  };
}

export function startEmailMutationOptions() {
  return mutationOptions({ mutationFn: startEmail });
}
