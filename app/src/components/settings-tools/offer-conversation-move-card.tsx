import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { BotTypeahead } from "@/components/agents/bot-typeahead";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  IconArrowDown,
  IconArrowsExchange,
  IconCheck,
  IconLoader,
  IconMessages,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { botsByIdQueryOptions } from "@/lib/agents/queries";
import { changeChannelBotMutationOptions } from "@/lib/channels/mutations";
import {
  channelListQueryOptions,
  channelQueryOptions,
} from "@/lib/channels/queries";
import { failureSaid } from "@/lib/load-failure";
import { useOnePress } from "@/lib/one-press";
import type { SettingsToolCardProps } from "./registry";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `offer_conversation_move`: moving a conversation to another Bot, as a card the person presses.
 * The conversation is the one the Bot runs in, or one the person named ("move my CEO talks chat to
 * the Sales Bot"), which the card names above its Bots. Its routines go with it, as a scheduled task
 * in ChatGPT belongs to its chat, and the card counts them.
 *
 * THE PERSON MOVES IT, NEVER THE BOT. The tool on the server only reads, as the model card's does
 * (`offer-model-choice-card.tsx`, David, 6 Dec 2026). A press here is the person's own Move to…:
 * `updateConversation`'s botId as the signed-in person, the same call the conversation's menu and
 * the composer's switcher make, so the press is the confirmation and nothing moves without it. It
 * goes once that conversation's own work has ended: a conversation moves with everything said in
 * it, and a Bot still answering there would be cut off.
 *
 * Any Bot can show it, connected over AG-UI or built in: it is drawn from the tool's answer, which
 * every Bot gets through OpenBot's settings app. After the move the card is read again from the new
 * Bot's copy of the conversation, and says where it went.
 */

type Offer = {
  conversationId: string;
  /** The conversation's name as the list shows it, or null from a server that doesn't say. */
  title: string | null;
  /** Whether it is the conversation the Bot runs in. True from a server that doesn't say. */
  current: boolean;
  /** How many routines go with it. 0 from a server that doesn't say. */
  routines: number;
  from: { id: string; name: string };
  suggested: { id: string; name: string } | null;
};

const TITLE = "Move this conversation";
/** A conversation the person named, not the one the Bot runs in. */
const TITLE_NAMED = "Move a conversation";

/** The tool's output as this card reads it, or null when it doesn't read as one. */
export function moveOfferOf(
  output: Record<string, unknown> | null,
): Offer | null {
  if (!output || typeof output !== "object") return null;
  const from = output.from as Offer["from"] | undefined;
  if (typeof output.conversationId !== "string") return null;
  if (!from || typeof from.id !== "string" || typeof from.name !== "string")
    return null;
  const suggested = output.suggested as Offer["suggested"] | undefined;
  const title =
    typeof output.title === "string" && output.title.trim() !== ""
      ? output.title.trim()
      : null;
  const routines =
    typeof output.routines === "number" &&
    Number.isInteger(output.routines) &&
    output.routines > 0
      ? output.routines
      : 0;
  return {
    conversationId: output.conversationId,
    title,
    // An older server offers only the conversation the Bot runs in.
    current: output.current !== false,
    routines,
    from,
    suggested:
      suggested &&
      typeof suggested.id === "string" &&
      typeof suggested.name === "string"
        ? suggested
        : null,
  };
}

/** Its routines, said once: they go with it (or went, once it moved). */
function routinesSaid(routines: number, moved: boolean): string | null {
  if (routines <= 0) return null;
  if (routines === 1)
    return moved ? "Its routine went with it." : "Its routine goes with it.";
  return `Its ${routines} routines ${moved ? "went" : "go"} with it.`;
}

/** The caption under the title, with its routines after it when it has any. */
function captionOf(line: string, routines: number, moved: boolean): string {
  const extra = routinesSaid(routines, moved);
  return extra ? `${line} ${extra}` : line;
}

export function OfferConversationMoveCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const offer = state === "done" ? moveOfferOf(output) : null;
  if (state !== "done" || !offer) {
    // While it reads, a conversation the person named is not "this" one.
    const named =
      typeof args?.conversation === "string" && args.conversation.trim() !== "";
    return (
      <SettingsReadCard
        icon={IconArrowsExchange}
        state={state === "done" ? "failed" : state}
        title={named ? TITLE_NAMED : TITLE}
        {...(reason ? { reason } : {})}
      />
    );
  }
  return <ConversationMove offer={offer} />;
}

/** The conversation that moves, named as the list names it: shown when it isn't the one open here. */
function ConversationLine({ id, title }: { id: string; title: string }) {
  return (
    <div
      className="flex min-w-0 items-center gap-2.5 rounded-lg border border-border bg-background px-3 py-2"
      data-move-conversation={id}
    >
      <span className="flex size-6 shrink-0 items-center justify-center">
        <IconMessages aria-hidden className="size-4 text-muted-foreground" />
      </span>
      <span className="line-clamp-2 min-w-0 flex-1 break-words font-medium text-sm">
        {title}
      </span>
      <span className="shrink-0 text-muted-foreground text-xs">
        Conversation
      </span>
    </div>
  );
}

/** A Bot as the composer's switcher draws it: its orb and its name. */
function BotLine({
  id,
  name,
  label,
}: {
  id: string;
  name: string;
  label: ReactNode;
}) {
  return (
    <div
      className="flex min-w-0 items-center gap-2.5 rounded-lg border border-border bg-background px-3 py-2"
      data-move-bot={id}
    >
      <span className="flex shrink-0">
        <ChannelAvatar participantIds={[id]} size={24} />
      </span>
      <span className="min-w-0 flex-1 truncate font-medium text-sm">
        {name}
      </span>
      <span className="shrink-0 text-muted-foreground text-xs">{label}</span>
    </div>
  );
}

function ConversationMove({ offer }: { offer: Offer }) {
  const queryClient = useQueryClient();
  const { conversationId, from, suggested, current, routines } = offer;
  // The conversation the person named, when it isn't the one this card is drawn in.
  const named = current ? null : offer.title;
  /*
   * The conversation as it is now, read by its id so one past the list's first page reads too:
   * which Bot has it, so a reload shows where it went, and the work the server knows is running
   * there (a routine firing, a Bot asked by its Bot).
   */
  const channel = useQuery(channelQueryOptions(conversationId)).data;
  // Its row in the list, when the list has it: a reply streaming there, and who started it.
  const row = useInfiniteQuery({
    ...channelListQueryOptions(),
    select: (data) => {
      const found = data.pages
        .flatMap((page) => page.channels)
        .find((candidate) => candidate.id === conversationId);
      return found
        ? { busy: found.busy === true, startedByYou: found.canRename }
        : undefined;
    },
  }).data;
  const now = channel?.agentIds.length === 1 ? channel.agentIds[0] : undefined;
  const moved = now !== undefined && now !== from.id;
  const nowBot = useQuery({
    ...botsByIdQueryOptions(now ? [now] : []),
    enabled: moved,
    select: (bots) => bots.find((one) => one.id === now),
  }).data;
  const move = useMutation(changeChannelBotMutationOptions(queryClient));
  const once = useOnePress();
  const [choosing, setChoosing] = useState(suggested === null);
  /*
   * That conversation's own work, never this Bot's reply somewhere else. A row the list hasn't read
   * says nothing, and the press goes: the server refuses a Bot still working (CONFLICT), and the
   * note says so in its words.
   */
  const busy = row?.busy === true || (channel?.work?.length ?? 0) > 0;
  const notYours = row?.startedByYou === false;
  const holding = busy || move.isPending || channel === undefined || notYours;

  const moveTo = (botId: string) => {
    if (holding || botId === now) return;
    once.press((done) =>
      move.mutate(
        {
          channelId: conversationId,
          botId,
          key: once.keyFor(`${conversationId}\u001f${now}\u001f${botId}`),
        },
        {
          onSettled: (_moved, error) => {
            once.answered(error);
            done();
          },
        },
      ),
    );
  };

  if (moved)
    return (
      <SettingsReadCard
        caption={captionOf(
          "It answers from here on with its own instructions, connectors and memory.",
          routines,
          true,
        )}
        icon={IconArrowsExchange}
        state="done"
        title={`Moved to ${nowBot?.name ?? "another Bot"}`}
        wrapTitle
      >
        <div className="flex flex-col gap-3" data-move-card={conversationId}>
          {named ? (
            <ConversationLine id={conversationId} title={named} />
          ) : null}
          <div className="flex flex-col gap-2">
            <BotLine id={from.id} label="Before" name={from.name} />
            <IconArrowDown
              aria-hidden
              className="mx-auto size-4 text-muted-foreground"
            />
            <BotLine
              id={now}
              label={
                <span className="flex items-center gap-1">
                  <IconCheck aria-hidden className="size-3.5" />
                  Now
                </span>
              }
              name={nowBot?.name ?? "Another Bot"}
            />
          </div>
        </div>
      </SettingsReadCard>
    );

  return (
    <SettingsReadCard
      caption={captionOf(
        "The Bot you choose gets everything said so far.",
        routines,
        false,
      )}
      icon={IconArrowsExchange}
      state="done"
      title={current ? TITLE : TITLE_NAMED}
      wrapTitle
    >
      <div
        className="flex flex-col gap-3"
        data-busy={holding ? "" : undefined}
        data-move-card={conversationId}
      >
        {named ? <ConversationLine id={conversationId} title={named} /> : null}
        <div className="flex flex-col gap-2">
          <BotLine id={from.id} label="Now" name={from.name} />
          {suggested && !choosing ? (
            <>
              <IconArrowDown
                aria-hidden
                className="mx-auto size-4 text-muted-foreground"
              />
              <BotLine
                id={suggested.id}
                label="Suggested"
                name={suggested.name}
              />
            </>
          ) : null}
        </div>
        {suggested && !choosing ? (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              className="w-full sm:w-auto"
              data-move-to={suggested.id}
              disabled={holding}
              onClick={() => moveTo(suggested.id)}
              size="sm"
            >
              {move.isPending ? (
                <IconLoader aria-hidden className="animate-spin" />
              ) : (
                <IconArrowsExchange aria-hidden />
              )}
              Move to {suggested.name}
            </Button>
            <Button
              className="w-full sm:w-auto"
              disabled={move.isPending || notYours}
              onClick={() => setChoosing(true)}
              size="sm"
              variant="outline"
            >
              Choose another Bot
            </Button>
          </div>
        ) : notYours || busy ? null : (
          <BotTypeahead
            avatar={(one) => (
              <ChannelAvatar participantIds={[one.id]} size={20} />
            )}
            chooseWord="Move"
            label="Bots to move it to"
            name="Search your Bots"
            onChoose={(one) => moveTo(one.id)}
            unavailable={(one) => (one.id === now ? "Current" : null)}
            variant="inline"
          />
        )}
        <p
          aria-live="polite"
          className={
            move.error
              ? "text-destructive text-xs"
              : "text-muted-foreground text-xs"
          }
          data-move-card-note
          role={move.error ? "alert" : undefined}
        >
          {move.error
            ? failureSaid(move.error)
            : move.isPending
              ? "Moving the conversation…"
              : notYours
                ? current
                  ? "Only the person who started this conversation can move it."
                  : "Only the person who started that conversation can move it."
                : busy
                  ? current
                    ? `You can move it once ${from.name} finishes this reply.`
                    : `You can move it once ${from.name} finishes its work there.`
                  : "Only you can move it. The Bot you choose answers with its own instructions, connectors and memory."}
        </p>
      </div>
    </SettingsReadCard>
  );
}
