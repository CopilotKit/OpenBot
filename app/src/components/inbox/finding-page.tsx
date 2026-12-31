import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, Navigate, useNavigate } from "@tanstack/react-router";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { stashFirstMessage } from "@/components/channels/transcript-messages";
import { IconArrowLeft, IconArrowUpRight } from "@/components/icons";
import {
  ItemFeedback,
  useItemFeedback,
} from "@/components/suggestions/item-feedback";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { CheckInItem } from "@/lib/api/generated/model";
import {
  checkInItemKeys,
  checkInItemQueryOptions,
} from "@/lib/check-in-items/queries";
import { finishAttributes } from "@/lib/finish";
import { pressedKey } from "@/lib/hotkeys/hotkeys";
import { inBackground } from "@/lib/in-background";
import { inboxTitle } from "@/lib/inbox/model";
import { restoreFindingMutationOptions } from "@/lib/inbox/mutations";
import { inboxOffersQueryOptions } from "@/lib/inbox/queries";
import { failureSaid } from "@/lib/load-failure";
import { BotMarkdown } from "@/lib/markdown";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import {
  type ItemConversation,
  replyToItemMutationOptions,
  resolveSuggestionMutationOptions,
} from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";

/**
 * A FINDING, ON A PAGE OF ITS OWN IN INBOX: who found it and when, what it is, where it came from,
 * the replies its Bot suggests, a box to reply in, Work on it and Dismiss, and Useful / Not useful.
 *
 * Opening it reads and starts nothing. Only the person's own press starts work: Work on it, a
 * suggestion or a reply, each checked first against the plan (`stopIfNeedsCard`), so a person who
 * can't run Bots is told why instead of a run. Dismiss leaves the page where it is, with Restore.
 */
export function FindingPage({ itemId }: { itemId: string }) {
  const navigate = useNavigate();
  const read = useQuery(checkInItemQueryOptions(itemId));
  const roster = useQuery(agentListQueryOptions());
  const item = read.data;
  const title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const before = document.title;
    document.title = inboxTitle(item?.title ?? "Finding");
    return () => {
      document.title = before;
    };
  }, [item?.title]);

  const open = (conversation: ItemConversation, words?: string) => {
    if (!conversation.started && words)
      stashFirstMessage(conversation.id, words);
    void navigate({
      to: "/channel/$channelId",
      params: { channelId: conversation.id },
      replace: true,
    });
  };
  const work = useMutation(
    resolveSuggestionMutationOptions(queryClient, {
      openConversation: (conversation) =>
        open(conversation, conversation.message),
    }),
  );
  const reply = useMutation(replyToItemMutationOptions(queryClient));
  const restore = useMutation(restoreFindingMutationOptions(queryClient));
  // Restore finding needs the server's Inbox: an older one keeps a dismissed finding hidden.
  const offers = useQuery(inboxOffersQueryOptions()).data;
  const give = useItemFeedback();
  const sending = useRef(false);

  if (read.error)
    return (
      <Frame>
        <p className="inbox-note" role="alert">
          {failureSaid(read.error)}
        </p>
      </Frame>
    );
  if (!item) return <Frame />;
  if (item.status === "started" && item.conversationId)
    return (
      <Navigate
        params={{ channelId: item.conversationId }}
        replace
        to="/channel/$channelId"
      />
    );

  const botId = item.replyBotId ?? item.botId;
  const bot = roster.data?.find((one) => one.id === botId);
  const botName =
    bot?.name ??
    item.originBots?.find((one) => one.id === botId)?.name ??
    "Your Bot";
  const seed = bot?.avatarSeed ?? botId;
  const isOpen = item.status === "open";
  const busy = work.isPending || reply.isPending || sending.current;

  const send = (text: string) => {
    const words = text.trim();
    if (!words || sending.current || stopIfNeedsCard()) return;
    sending.current = true;
    reply.mutate(
      { id: item.id, reply: words },
      {
        onSuccess: (done) => {
          if (done.conversation) open(done.conversation, words);
        },
        onSettled: () => {
          sending.current = false;
        },
      },
    );
  };

  const dismissed = item.status === "dismissed";
  const restoreFinding = () =>
    restore.mutate(item.id, {
      onSettled: () =>
        inBackground(
          queryClient.invalidateQueries({ queryKey: checkInItemKeys.all }),
        ),
    });

  return (
    <Frame>
      <article
        {...finishAttributes(seed)}
        aria-labelledby="inbox-finding-title"
        className="inbox-finding"
      >
        <div className="inbox-finding-lead">
          <span aria-hidden="true" className="inbox-orb">
            <BotOrb name={botName} seed={seed} size={28} />
          </span>
          <span className="inbox-finding-who">
            <b>{botName}</b>
            <em>
              {[item.foundBy, relativeTime(item.createdAt)]
                .filter(Boolean)
                .join(" · ")}
            </em>
          </span>
        </div>
        <h3 id="inbox-finding-title" ref={title} tabIndex={-1}>
          {item.title}
        </h3>
        <div className="inbox-finding-body">
          <BotMarkdown>{item.detail}</BotMarkdown>
        </div>
        {item.sourceLink ? (
          <a
            className="inbox-finding-source"
            href={item.sourceLink}
            rel="noreferrer"
            target="_blank"
          >
            <span className="inbox-finding-where">
              <b>{item.sourceApp ?? "Where it was found"}</b>
              <em>{item.sourceRef ?? item.sourceLink}</em>
            </span>
            <IconArrowUpRight aria-hidden="true" />
          </a>
        ) : null}
        {isOpen ? (
          <>
            {item.nextSteps?.length ? (
              // biome-ignore lint/a11y/useSemanticElements: a named row of reply buttons, not a form's fieldset.
              <div
                aria-label="Suggested replies"
                className="inbox-suggestions"
                role="group"
              >
                {item.nextSteps.map((step) => (
                  <button
                    disabled={busy}
                    key={step}
                    onClick={() => send(step)}
                    type="button"
                  >
                    {step}
                  </button>
                ))}
              </div>
            ) : null}
            <ReplyBox
              botName={botName}
              disabled={busy}
              kept={reply.error ? reply.variables?.reply : undefined}
              onSend={send}
            />
            <div className="inbox-finding-buttons">
              <button
                className="inbox-act"
                data-primary=""
                disabled={busy}
                onClick={() => {
                  if (stopIfNeedsCard()) return;
                  work.mutate({ id: item.id, action: "start" });
                }}
                type="button"
              >
                {work.isPending && work.variables.action === "start"
                  ? "Starting…"
                  : "Work on it"}
              </button>
              <button
                className="inbox-act"
                disabled={busy}
                onClick={() => work.mutate({ id: item.id, action: "dismiss" })}
                type="button"
              >
                Dismiss
              </button>
            </div>
            <div className="inbox-finding-feedback">
              <ItemFeedback
                give={give}
                suggestion={{
                  id: item.id,
                  botId: item.botId,
                  feedback: item.feedback ?? null,
                }}
              />
            </div>
          </>
        ) : (
          <Ended
            dismissed={dismissed}
            item={item}
            {...(offers?.inbox ? { onRestore: restoreFinding } : {})}
            restoring={restore.isPending}
          />
        )}
        {(work.error ?? reply.error ?? restore.error) ? (
          <p className="inbox-note" role="alert">
            {failureSaid(work.error ?? reply.error ?? restore.error)}
          </p>
        ) : null}
      </article>
    </Frame>
  );
}

function Ended({
  item,
  dismissed,
  onRestore,
  restoring,
}: {
  item: CheckInItem;
  dismissed: boolean;
  onRestore?: () => void;
  restoring: boolean;
}) {
  return (
    <div className="inbox-finding-buttons">
      <p className="inbox-note" role="status">
        {dismissed
          ? "You dismissed this."
          : item.status === "superseded"
            ? "Its Bot cleared this. It no longer needs you."
            : "This is done."}
      </p>
      {dismissed && onRestore ? (
        <button
          className="inbox-act"
          disabled={restoring}
          onClick={onRestore}
          type="button"
        >
          Restore finding
        </button>
      ) : null}
    </div>
  );
}

function ReplyBox({
  botName,
  disabled,
  kept,
  onSend,
}: {
  botName: string;
  disabled: boolean;
  kept: string | undefined;
  onSend: (text: string) => void;
}) {
  const [text, setText] = useState(kept ?? "");
  useEffect(() => {
    if (kept) setText(kept);
  }, [kept]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSend(text);
  };
  return (
    <form className="inbox-reply" onSubmit={submit}>
      <textarea
        aria-label={`Reply to ${botName}`}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (
            pressedKey(event.nativeEvent) === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            onSend(text);
          }
        }}
        placeholder={`Reply to ${botName}…`}
        rows={2}
        value={text}
      />
      <button
        className="inbox-act"
        disabled={disabled || !text.trim()}
        type="submit"
      >
        Send
      </button>
    </form>
  );
}

/** The page round a finding: Back to Inbox, the page's title, and the sheet. */
function Frame({ children }: { children?: ReactNode }) {
  return (
    <main
      aria-labelledby="inbox-title"
      className="inbox-page"
      data-finding=""
      data-inbox-page=""
    >
      <a className="inbox-skip" href="#inbox-title">
        Skip to Finding
      </a>
      <div className="inbox-bar">
        <Link aria-label="Back to Inbox" className="inbox-glyph" to="/inbox">
          <IconArrowLeft aria-hidden="true" />
        </Link>
      </div>
      <header className="inbox-heading">
        <h1 id="inbox-title" tabIndex={-1}>
          Finding
        </h1>
      </header>
      <div className="inbox-body">{children}</div>
    </main>
  );
}
