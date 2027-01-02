import * as Crypto from "expo-crypto";
import { router } from "expo-router";
import { Button } from "heroui-native/button";
import { Linking, Pressable, View } from "react-native";
import { type CheckInItem, ORGANIZATION_ID, type Task } from "./api";
import {
  dismissCheckInItem,
  giveCheckInItemFeedback,
  workOnCheckInItem,
} from "./api/generated/check-ins/check-ins";
import {
  getConversation,
  sendConversationMessage,
} from "./api/generated/conversations/conversations";
import { authClient } from "./auth";
import { BotOrb, Card, cn, Icon, Notice, SwipeCard, Text } from "./components";
import { Badge } from "./gallery/frame";
import {
  IconArrowUpRight,
  IconCheck,
  IconEyeOff,
  IconRadar,
  IconThumbDown,
  IconThumbUp,
} from "./icons";
import {
  feedbackLine,
  itemConversationToOpen,
  itemOutcome,
  kindOf,
  offersFeedback,
  originWords,
  workOnMessage,
} from "./proactivity";
import { KINDS, queries } from "./queries";
import { readAgain } from "./query-client";
import { taskLine, WAITS_ON_YOU } from "./tasks";
import { useAction } from "./use-action";
import { useListedConversation } from "./use-listed-bots";
import { useLoad } from "./use-load";
import { useRedesign } from "./use-redesign";
import { webLink } from "./web-link";

/*
 * What a Bot's Proactivity found, on the phone: the rows on Notifications and on a Bot's own page, the card a
 * conversation draws where a Bot raised it (a Chief of Staff's first look across the person's Bots ends in these), and
 * the screen a notification about one item opens. As on the web, Work on it hands an item to its Bot, Hide takes it off
 * the list, and Useful and Not useful teach the Bot what is worth raising.
 */

/**
 * Work on an item and open the conversation the work goes on in. The server decides where: with task threads off, a
 * conversation of the item's own with the Bot that takes it on (the Bot it came from, or a Chief of Staff for what came
 * from several; a server from before used the person's one conversation with that Bot, shared by every item), where the
 * server starts the Bot on it and nothing is sent in the person's name (David, 2026-12-08: the
 * conversation shows the item as the app's own line, then the Bot picking it up); with them on, a task's conversation
 * of its own. A server from before answers with the item as a message to send there as theirs, and it still is.
 * Already in that conversation (`here`), the screen stays.
 */
export async function startItem(item: CheckInItem, here?: string) {
  const work = await workOnCheckInItem(ORGANIZATION_ID, item.id, {
    startInConversation: true,
  });
  const channelId = work.conversation?.id ?? work.task?.conversationId;
  if (!channelId) return;
  let botId = item.botId;
  if (work.conversation) {
    // The conversation is that Bot's alone: its own Bot answers, whichever Bot raised the item.
    const { conversation } = await getConversation(ORGANIZATION_ID, channelId);
    if (conversation.botIds.length === 1 && conversation.botIds[0])
      botId = conversation.botIds[0];
  }
  const asTheirs = workOnMessage(work);
  if (asTheirs !== null)
    await sendConversationMessage(ORGANIZATION_ID, channelId, {
      id: Crypto.randomUUID(),
      text: asTheirs,
      botId,
    });
  if (channelId === here) return;
  router.push({
    pathname: "/conversation",
    params: { channelId, agentId: botId },
  });
}

/** Hide an item: off every list, and remembered for 30 days. */
export async function hideItem(item: CheckInItem) {
  await dismissCheckInItem(ORGANIZATION_ID, item.id);
}

/** Read again everything that shows items: the lists, the badge, and each item's own card. */
const readItemsAgain = () => readAgain(KINDS.needsYou);

/**
 * What can be done to one item, with one press in flight at a time and its failure said under it. Not useful opens a
 * sheet for why (app/item-feedback.tsx), as ChatGPT's and Gemini's thumbs down do.
 */
function useItemActions(item: CheckInItem, here?: string) {
  const action = useAction();
  return {
    busy: action.busy,
    error: action.error,
    work: () =>
      void action.run("start", async () => {
        await startItem(item, here);
        readItemsAgain();
      }),
    hide: () =>
      void action.run("hide", async () => {
        await hideItem(item);
        readItemsAgain();
      }),
    useful: () =>
      void action.run("useful", async () => {
        await giveCheckInItemFeedback(ORGANIZATION_ID, item.id, {
          verdict: "useful",
        });
        readItemsAgain();
      }),
    notUseful: () =>
      router.push({ pathname: "/item-feedback", params: { itemId: item.id } }),
  };
}

/** The Bots an item came from: their orbs, overlapping a little as a group's faces do, then their names. */
export function OriginBots({
  item,
  seedOf,
  finishOf,
}: {
  item: Pick<CheckInItem, "originBots">;
  seedOf?: (botId: string) => string | null | undefined;
  /** The finish each Bot saved, by id, drawn with its seed. */
  finishOf?: (botId: string) => string | null | undefined;
}) {
  const signedIn = Boolean(authClient.useSession().data);
  const names = useListedConversation(useRedesign().on, signedIn);
  // Each Bot named through the one rule: the coordinator's is the checks across Bots, with no orb of its own.
  const bots = item.originBots?.map((bot) => {
    const said = names.shown(bot.id, bot.name);
    return { id: bot.id, name: said.name, checks: said.checks };
  });
  if (!bots?.length) return null;
  return (
    <View className="flex-row items-center gap-1.5">
      <View className="flex-row">
        {bots.slice(0, 4).map((bot, index) => (
          <View
            key={bot.id}
            className={cn(
              "rounded-full border-2 border-surface",
              index > 0 && "-ml-1.5",
            )}
          >
            <BotOrb
              seed={bot.checks ? null : (seedOf?.(bot.id) ?? null)}
              finish={bot.checks ? null : finishOf?.(bot.id)}
              name={bot.name}
              size={16}
            />
          </View>
        ))}
      </View>
      <Text variant="caption" tone="muted" numberOfLines={1} className="flex-1">
        {originWords(bots)}
      </Text>
    </View>
  );
}

/**
 * What an item says: its kind (a Decision waits on the person's choice, so it is the one with a color), its title,
 * the detail after the kind, then where it came from: the Bots it came from, the app it was read in, and a link to it.
 */
function ItemBody({
  item,
  caption,
  seedOf,
  finishOf,
  now,
}: {
  item: CheckInItem;
  /** Which Bot raised it, on a list of every Bot's. */
  caption?: string;
  seedOf?: (botId: string) => string | null | undefined;
  /** The finish each Bot saved, by id, drawn with its seed. */
  finishOf?: (botId: string) => string | null | undefined;
  /** It can't wait for the morning brief: marked Now, as the Tasks list puts it first. */
  now?: boolean;
}) {
  const { kind, rest } = kindOf(item.detail);
  const link = webLink(item.sourceLink);
  const source = [caption, item.sourceApp ? `From ${item.sourceApp}` : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <View className="gap-1.5">
      {kind || now ? (
        <View className="flex-row flex-wrap gap-1.5">
          {now ? <Badge tone="caution">Now</Badge> : null}
          {kind ? (
            <Badge tone={kind === "Decision" ? "caution" : "neutral"}>
              {kind}
            </Badge>
          ) : null}
        </View>
      ) : null}
      {source ? (
        <Text variant="caption" tone="muted" numberOfLines={1}>
          {source}
        </Text>
      ) : null}
      <Text variant="label">{item.title}</Text>
      {rest.trim() ? (
        <Text tone="muted" className="text-sm leading-5">
          {rest.trim()}
        </Text>
      ) : null}
      <OriginBots item={item} seedOf={seedOf} finishOf={finishOf} />
      {link ? (
        <Pressable
          accessibilityRole="link"
          accessibilityHint="Opens in your browser"
          onPress={() => void Linking.openURL(link.href)}
          className="flex-row items-center gap-1 self-start active:opacity-60"
        >
          <Text variant="caption" className="font-medium">
            {`Open ${link.hostname.replace(/^www\./, "")}`}
          </Text>
          <Icon icon={IconArrowUpRight} size={12} color="accent-foreground" />
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * What the person can do with an item, stacked for the narrow screen: Work on it, the one filled button, and Hide; then
 * Useful and Not useful where the server takes them. Once it isn't open, what became of it in their place, and what
 * the person said of it.
 */
function ItemActions({
  item,
  here,
  onHide,
}: {
  item: CheckInItem;
  here?: string;
  /** Hide it the list's way, with Undo (../pending-hide.ts), in place of at once. */
  onHide?: () => void;
}) {
  const act = useItemActions(item, here);
  const hide = onHide ?? act.hide;
  const outcome = itemOutcome(item);
  const said = feedbackLine(item.feedback);
  const feedback = offersFeedback(item);
  const useful = item.feedback?.verdict === "useful";
  // Started in a conversation of its own: Open goes back there, never to another item's.
  const own = itemConversationToOpen(item, here);
  return (
    <View className="gap-2">
      {outcome ? (
        <View className="gap-2">
          <View
            accessibilityRole="text"
            className="flex-row items-center gap-2"
          >
            <Icon
              icon={outcome.done ? IconCheck : IconEyeOff}
              size={16}
              color={outcome.done ? "accent-success" : "accent-muted"}
            />
            <Text tone="muted" className="flex-1 text-sm leading-5">
              {outcome.text}
            </Text>
          </View>
          {own ? (
            <Button
              size="sm"
              variant="secondary"
              accessibilityLabel={`Open: ${item.title}`}
              onPress={() =>
                router.push({
                  pathname: "/conversation",
                  params: { channelId: own },
                })
              }
            >
              Open
            </Button>
          ) : null}
        </View>
      ) : (
        <View className="flex-row gap-2">
          <Button
            size="sm"
            className="flex-1"
            isDisabled={Boolean(act.busy)}
            onPress={act.work}
          >
            {act.busy === "start" ? "Starting…" : "Work on it"}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="flex-1"
            isDisabled={Boolean(act.busy)}
            onPress={hide}
          >
            {act.busy === "hide" ? "Hiding…" : "Hide"}
          </Button>
        </View>
      )}
      {feedback && (item.status === "open" || item.status === "started") ? (
        <View className="flex-row gap-2">
          <Button
            size="sm"
            variant="ghost"
            className="flex-1"
            accessibilityState={{ selected: useful }}
            isDisabled={Boolean(act.busy) || useful}
            onPress={act.useful}
          >
            <Icon
              icon={IconThumbUp}
              size={16}
              color={useful ? "accent-success" : "accent-muted"}
            />
            <Button.Label>
              {act.busy === "useful" ? "Saving…" : "Useful"}
            </Button.Label>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="flex-1"
            isDisabled={Boolean(act.busy)}
            onPress={act.notUseful}
          >
            <Icon icon={IconThumbDown} size={16} color="accent-muted" />
            <Button.Label>Not useful</Button.Label>
          </Button>
        </View>
      ) : null}
      {said ? (
        <Text variant="caption" tone="muted">
          {said}
        </Text>
      ) : null}
      <Notice message={act.error} />
    </View>
  );
}

/**
 * One item, as a row like a chat's: the Bot that raised it (its orb, where the list holds more than one Bot's), what
 * it is and why, where it came from, and what the person can do with it.
 */
export function ItemRow({
  item,
  botName,
  seed,
  finish,
  seedOf,
  finishOf,
  className,
  now,
  onHide,
}: {
  item: CheckInItem;
  botName: string;
  /** The Bot's orb seed: drawn where the list mixes Bots, left out on the Bot's own page. */
  seed?: string | null;
  /** The finish the Bot saved, drawn with `seed`. */
  finish?: string | null;
  seedOf?: (botId: string) => string | null | undefined;
  /** The finish each Bot saved, by id, drawn with its seed. */
  finishOf?: (botId: string) => string | null | undefined;
  className?: string;
  /** Marked Now: it can't wait for the morning brief. */
  now?: boolean;
  /** Hide it with Undo, as the list's swipe does, in place of at once. */
  onHide?: () => void;
}) {
  return (
    <View className={cn("flex-row gap-3 px-4 py-3", className)}>
      {seed ? (
        <BotOrb seed={seed} finish={finish} name={botName} size={40} />
      ) : null}
      <View className="flex-1 gap-3">
        <ItemBody
          item={item}
          caption={seed ? botName : undefined}
          seedOf={seedOf}
          finishOf={finishOf}
          now={now}
        />
        <ItemActions item={item} onHide={onHide} />
      </View>
    </View>
  );
}

/**
 * An item on a list: swiped left, it hides (with Undo, `onHide`). No swipe starts work, in either design: a swipe can
 * fire by accident, and Work on it hands the item to its Bot, which spends. Work on it is its button, pressed, and a
 * screen reader offers it on the item too. Useful and Not useful stay on it. A failure is said under the item.
 */
export function SwipeItemRow(props: Parameters<typeof ItemRow>[0]) {
  const { item, onHide } = props;
  const action = useAction();
  const open = item.status === "open";
  return (
    <View>
      <SwipeCard
        disabled={!open || Boolean(action.busy)}
        actions={
          open && !action.busy
            ? [
                {
                  name: "work",
                  label: "Work on it",
                  onPress: () =>
                    void action.run("start", async () => {
                      await startItem(item);
                      readItemsAgain();
                    }),
                },
              ]
            : []
        }
        dismiss={
          onHide
            ? { label: "Hide", icon: IconEyeOff, onSwipe: onHide }
            : undefined
        }
      >
        <ItemRow {...props} />
      </SwipeCard>
      {action.error ? (
        <View className="px-4 pb-3">
          <Notice message={action.error} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * An item's review in an Inbox row (./inbox/review.tsx): what it says and where it came from, and what the person can
 * do with it. Work on it is a button pressed here, never a swipe.
 */
export function ItemReview({
  item,
  seedOf,
  finishOf,
  onHide,
}: {
  item: CheckInItem;
  seedOf?: (botId: string) => string | null | undefined;
  /** The finish each Bot saved, by id, drawn with its seed. */
  finishOf?: (botId: string) => string | null | undefined;
  onHide?: () => void;
}) {
  return (
    <View className="gap-3">
      <ItemBody item={item} seedOf={seedOf} finishOf={finishOf} />
      <ItemActions item={item} onHide={onHide} />
    </View>
  );
}

/**
 * One item as a card of its own: in a conversation, where a Bot raised it (`suggest_next_step`), and on the screen a
 * notification about it opens. What it shows is the item as it stands now, so a conversation opened again shows what
 * became of each one. The radar is Proactivity's mark, as on the web app's card.
 */
export function ItemCard({
  item,
  botName,
  here,
  highlighted,
  seedOf,
  finishOf,
}: {
  item: CheckInItem;
  /** The Bot that raised it, said over the item where the card stands alone. */
  botName?: string;
  /** The conversation the card is in, so Work on it there sends in place. */
  here?: string;
  highlighted?: boolean;
  seedOf?: (botId: string) => string | null | undefined;
  /** The finish each Bot saved, by id, drawn with its seed. */
  finishOf?: (botId: string) => string | null | undefined;
}) {
  return (
    <Card highlighted={highlighted} className="gap-3">
      <View className="flex-row items-center gap-2">
        <View className="size-7 items-center justify-center rounded-md border border-border bg-background">
          <Icon icon={IconRadar} size={16} color="accent-muted" />
        </View>
        <Text
          variant="caption"
          tone="muted"
          numberOfLines={1}
          className="flex-1"
        >
          {botName ? `${botName} · Proactivity` : "Proactivity"}
        </Text>
      </View>
      <ItemBody item={item} seedOf={seedOf} finishOf={finishOf} />
      <View className="h-px bg-border" />
      <ItemActions item={item} here={here} />
    </Card>
  );
}

/**
 * The card a Bot's `suggest_next_step` draws where it raised the item, read by the item's id so it shows what became
 * of it, on this phone or after a reload. While the item is read, its frame stands with nothing to press yet.
 */
export function NextStepCard({
  itemId,
  here,
}: {
  itemId: string;
  here?: string;
}) {
  const item = useLoad(queries.checkInItem(itemId));
  const bots = useLoad(queries.bots());
  const names = useListedConversation(useRedesign().on, true);
  const seedOf = (botId: string) =>
    bots.data?.find((bot) => bot.id === botId)?.avatarSeed || undefined;
  const finishOf = (botId: string) =>
    bots.data?.find((bot) => bot.id === botId)?.finish;
  const bot = bots.data?.find((one) => one.id === item.data?.botId);
  if (item.data)
    return (
      <ItemCard
        item={item.data}
        botName={bot ? names.from(bot.id, bot.name) : undefined}
        here={here}
        seedOf={seedOf}
        finishOf={finishOf}
      />
    );
  return (
    <Card className="gap-3">
      <View className="flex-row items-center gap-2">
        <View className="size-7 items-center justify-center rounded-md border border-border bg-background">
          <Icon icon={IconRadar} size={16} color="accent-muted" />
        </View>
        <Text variant="caption" tone="muted" className="flex-1">
          Proactivity
        </Text>
      </View>
      {item.error ? (
        <Notice message={item.error} />
      ) : (
        <View className="gap-2">
          <View className="h-4 w-3/4 rounded bg-fill" />
          <View className="h-3 w-full rounded bg-fill" />
        </View>
      )}
    </Card>
  );
}

/**
 * One task that waits on the person, as a chat's row: its Bot's orb, the Bot and where the task
 * stands, its name, and what it needs. The whole row opens its conversation, where they read and
 * reply.
 */
export function TaskRow({
  task,
  botName,
  seed,
  finish,
}: {
  task: Task;
  botName: string;
  seed: string | null;
  /** The finish the Bot saved, drawn with `seed`. */
  finish: string | null | undefined;
}) {
  const next =
    task.status === "failed"
      ? task.failure
        ? `Couldn't finish: ${task.failure}.`
        : "Couldn't finish."
      : task.status === "stopped"
        ? // OpenBot stopped it: the server's sentence on why and how it carries on.
          task.failure?.trim() || "Reply in its conversation to carry it on."
        : task.next?.trim() || null;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`Open ${task.title}`}
      onPress={() =>
        router.push({
          pathname: "/conversation",
          params: { channelId: task.conversationId, agentId: task.botId },
        })
      }
      className="flex-row gap-3 px-4 py-3 active:bg-fill"
    >
      <BotOrb seed={seed} finish={finish} name={botName} size={40} />
      <View className="flex-1 gap-0.5">
        <Text
          variant="caption"
          // Failed in the scheme's failure color, waiting on the person in its "needs you" color; under way or done, quiet.
          tone={
            task.status === "failed"
              ? "danger"
              : (WAITS_ON_YOU as readonly string[]).includes(task.status)
                ? "warning"
                : "muted"
          }
          numberOfLines={1}
        >
          {taskLine(botName, task.status, task.stopReason)}
        </Text>
        <Text variant="label" numberOfLines={2}>
          {task.title}
        </Text>
        {next ? (
          <Text tone="muted" numberOfLines={3} className="text-sm leading-5">
            {next}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}
