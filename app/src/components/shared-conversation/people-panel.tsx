import { listSaid } from "@openbot/shared/membership-words";
import { useMutation, useMutationState, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { ReadOnlyTag } from "@/components/bot-admin/sharing/read-only";
import { IconPlus, IconUserPlus, IconX } from "@/components/icons";
import { PersonFace } from "@/components/shared-chat/person-face";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { useSharedConversationsStart } from "@/lib/deployment/queries";
import {
  addGroupBotMutationOptions,
  addGroupMemberMutationOptions,
  type GroupBot,
  type GroupPerson,
  type GroupPersonToAdd,
  groupMemberWriteKeys,
  groupQueryOptions,
  readOnlyMember,
  removeGroupBotMutationOptions,
  removeGroupMemberMutationOptions,
  SHARED_PEOPLE_MAX,
  setConversationOwnerMutationOptions,
  sharedFailureSaid,
  sharedRowOffers,
} from "@/lib/groups";
import { personName } from "@/lib/organizations/words";
import { queryClient } from "@/query-client";
import { AddBotDialog, AddPeopleDialog, ConfirmDialog } from "./people-dialogs";
import {
  ACT,
  COPY,
  FIRST_SUBHEAD,
  GLYPH,
  LEAVE,
  LIST,
  MEMBER,
  MEMBER_WITH_ROW,
  NAME,
  NOTE,
  ROW,
  ROW_BOT,
  ROW_LABEL,
  ROW_NOTE,
  ROW_TEXT,
  SMALL,
  SUBHEAD,
  WHO,
} from "./people-look";

/** What the panel is asking about, one question at a time. */
type Asking =
  | { kind: "remove"; person: GroupPerson }
  | { kind: "owner"; person: GroupPerson }
  | { kind: "leave" }
  | { kind: "remove-bot"; bot: GroupBot }
  | { kind: "add-people" }
  | { kind: "add-bot" };

/**
 * WHO IS IN A SHARED CONVERSATION, in the new design's side panel ("People in this conversation").
 *
 * One line of what being here means, then People, with You first, then Bots, each with what the
 * person may do there: the owner takes others out and makes somebody else the owner; anyone else may
 * leave; the owner may leave once nobody else is in it. Taking somebody out, leaving and handing it
 * over each ask first. Add someone and Add a Bot open pickers. Someone added before they signed in is
 * listed as not signed in yet, counts toward the 50 a conversation holds, and is taken out like
 * anyone else.
 *
 * Every rule here is the server's, read from what it answers (`creator` is the owner, `status` says
 * pending), and every write is refused by the server in its own words if the screen is out of date.
 *
 * Drawn as the panel's body: the side panel gives it its title and its Back and Close.
 */
export function SharedPeoplePanel({
  channelId,
  title,
  onMention,
  onLeft,
}: {
  channelId: string;
  /** The conversation's title, for Leave's question. */
  title?: string;
  /** Mention a Bot in the message box: its row becomes "Mention in conversation". */
  onMention?: (bot: GroupBot) => void;
  /** After the person has left: the conversation is no longer theirs to show. */
  onLeft?: () => void;
}) {
  const group = useQuery({
    ...groupQueryOptions(channelId, { shared: true }),
    refetchInterval: false,
  });
  const me = useQuery(currentUserQueryOptions()).data;
  const mine = useQuery(agentListQueryOptions()).data ?? [];
  const add = useMutation(
    addGroupMemberMutationOptions(queryClient, channelId),
  );
  const remove = useMutation(
    removeGroupMemberMutationOptions(queryClient, channelId),
  );
  const owner = useMutation(
    setConversationOwnerMutationOptions(queryClient, channelId),
  );
  const addBot = useMutation(
    addGroupBotMutationOptions(queryClient, channelId),
  );
  const removeBot = useMutation(
    removeGroupBotMutationOptions(queryClient, channelId),
  );
  const removing = useRemoving(channelId);
  const botAdmin = useBotAdmin();
  // Nobody else in the organization to add: no Add someone (deployment/queries.ts).
  const canAddPeople = useSharedConversationsStart();
  const [asking, setAsking] = useState<Asking | null>(null);
  // What was last done, for the line under the list and a screen reader.
  const [said, setSaid] = useState<string | null>(null);
  const fullId = useId();
  const rowsId = useId();

  if (!group.data) return null;
  const people = group.data.people;
  const bots = group.data.bots;
  const self = people.find((person) => person.userId === me?.id);
  const others = people.filter((person) => person.userId !== me?.id);
  const iOwn = self?.creator === true;
  // What each row offers is the server's own rule, said once for the web app and the phone (shared/people-actions.ts):
  // nothing here is offered that the server would refuse.
  const offersFor = (person: GroupPerson) =>
    sharedRowOffers(person, people, me?.id);
  const iMayLeave = self ? offersFor(self).leave : false;
  const iReadOnly = botAdmin && readOnlyMember(self);
  const full = people.length >= SHARED_PEOPLE_MAX;
  const botsIn = new Set(bots.map((bot) => bot.id));
  const invitable = mine.filter((bot) => !botsIn.has(bot.id));
  /*
   * The person's own record of a Bot, else what the members list says it is drawn from, the same for
   * everyone in it: a Bot somebody else brought in (their private one) is drawn in its own colours.
   */
  const recordOf = (botId: string) =>
    mine.find((bot) => bot.id === botId) ??
    bots.find((bot) => bot.id === botId);
  const seedOf = (botId: string) => recordOf(botId)?.avatarSeed ?? null;
  const finishOf = (botId: string) => recordOf(botId)?.finish ?? null;
  // The server's own rule: the owner or the Bot's owner, and one Bot always stays.
  const mayRemoveBot = (botId: string) =>
    bots.length > 1 &&
    (iOwn || mine.some((bot) => bot.id === botId && bot.mine));
  const present = {
    ids: new Set(
      people.flatMap((person) => [person.userId, person.email.toLowerCase()]),
    ),
    count: people.length,
  };
  const close = () => {
    setAsking(null);
    add.reset();
    remove.reset();
    owner.reset();
    addBot.reset();
    removeBot.reset();
  };
  const ask = (next: Asking) => {
    close();
    setAsking(next);
  };
  const nameOf = (person: GroupPerson) => personName(person);

  return (
    <div data-slot="shared-people" data-conversation={channelId}>
      <p className={COPY}>
        Everyone here can see the whole conversation. Mention a Bot with @ to
        ask it a question.
      </p>
      <h3 className={FIRST_SUBHEAD}>People</h3>
      <ul aria-label="People" className={LIST}>
        {self ? (
          <li
            className={MEMBER}
            data-owner={iOwn ? "" : undefined}
            data-person-id={self.userId}
          >
            <PersonFace name="You" />
            <span className={WHO}>
              <b className={NAME}>You</b>
              {iOwn ? <small className={SMALL}>Owner</small> : null}
            </span>
            {botAdmin && readOnlyMember(self) ? <ReadOnlyTag /> : null}
            <button
              aria-label="Leave this conversation"
              className={LEAVE}
              disabled={removing.has(self.userId)}
              onClick={() => ask({ kind: "leave" })}
              type="button"
            >
              Leave
            </button>
          </li>
        ) : null}
        {others.map((person, index) => {
          const pending = person.status === "pending";
          const offers = offersFor(person);
          const nameId = `${rowsId}-${index}`;
          return (
            <li
              className={MEMBER}
              data-owner={person.creator ? "" : undefined}
              data-pending={pending ? "" : undefined}
              data-person-id={person.userId}
              key={person.userId}
            >
              <PersonFace name={nameOf(person)} />
              <span className={WHO}>
                <b className={NAME} id={nameId}>
                  {nameOf(person)}
                </b>
                {person.creator ? (
                  <small className={SMALL}>Owner</small>
                ) : pending ? (
                  <small className={SMALL}>Hasn't signed in yet</small>
                ) : null}
              </span>
              {botAdmin && readOnlyMember(person) ? <ReadOnlyTag /> : null}
              {offers.makeOwner ? (
                // Named "Make owner" exactly, as the screen guide finds it; whose row it is, its
                // description says. Not beside somebody pending or who only reads: they can't own it.
                <button
                  aria-describedby={nameId}
                  className={ACT}
                  onClick={() => ask({ kind: "owner", person })}
                  type="button"
                >
                  Make owner
                </button>
              ) : null}
              {offers.remove ? (
                <button
                  aria-label={`Remove ${nameOf(person)}`}
                  className={GLYPH}
                  disabled={removing.has(person.userId)}
                  onClick={() => ask({ kind: "remove", person })}
                  title={`Remove ${nameOf(person)}`}
                  type="button"
                >
                  <IconX aria-hidden />
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {iReadOnly || !canAddPeople ? null : (
        <>
          <button
            aria-describedby={full ? fullId : undefined}
            className={ROW}
            disabled={full}
            onClick={() => ask({ kind: "add-people" })}
            type="button"
          >
            <IconUserPlus aria-hidden />
            <span className={ROW_TEXT}>
              <b className={ROW_LABEL}>Add someone</b>
            </span>
          </button>
          {full ? (
            <p className={NOTE} id={fullId}>
              This conversation has {SHARED_PEOPLE_MAX} people, the most it can
              hold.
            </p>
          ) : null}
        </>
      )}
      <h3 className={SUBHEAD}>Bots</h3>
      <ul aria-label="Bots" className={LIST}>
        {bots.map((bot) => (
          <li
            className={onMention ? MEMBER_WITH_ROW : MEMBER}
            data-bot-id={bot.id}
            key={bot.id}
          >
            {onMention ? (
              <button
                className={ROW}
                onClick={() => onMention(bot)}
                type="button"
              >
                <BotOrb
                  finish={finishOf(bot.id)}
                  name={bot.name}
                  seed={seedOf(bot.id)}
                  size={24}
                />
                <span className={ROW_TEXT}>
                  <b className={ROW_BOT}>{bot.name}</b>
                  <em className={ROW_NOTE}>Mention in conversation</em>
                </span>
              </button>
            ) : (
              <>
                <BotOrb
                  finish={finishOf(bot.id)}
                  name={bot.name}
                  seed={seedOf(bot.id)}
                  size={24}
                />
                <span className={WHO}>
                  <b className={NAME}>{bot.name}</b>
                </span>
              </>
            )}
            {mayRemoveBot(bot.id) ? (
              <button
                aria-label={`Remove ${bot.name}`}
                className={GLYPH}
                disabled={removeBot.isPending}
                onClick={() => ask({ kind: "remove-bot", bot })}
                title={`Remove ${bot.name}`}
                type="button"
              >
                <IconX aria-hidden />
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {iReadOnly || invitable.length === 0 ? null : (
        <button
          className={ROW}
          onClick={() => ask({ kind: "add-bot" })}
          type="button"
        >
          <IconPlus aria-hidden />
          <span className={ROW_TEXT}>
            <b className={ROW_LABEL}>Add a Bot</b>
          </span>
        </button>
      )}
      {said ? (
        <p className={NOTE} role="status">
          {said}
        </p>
      ) : null}

      <ConfirmDialog
        action="Remove"
        description={
          asking?.kind === "remove-bot"
            ? "Everyone here will lose access to this Bot in this conversation. Previous messages will stay here."
            : "They'll lose access to this conversation. Previous messages will stay here."
        }
        destructive
        error={
          remove.error || removeBot.error
            ? sharedFailureSaid(remove.error ?? removeBot.error)
            : undefined
        }
        onConfirm={() => {
          if (asking?.kind === "remove") {
            const { person } = asking;
            remove.mutate(person.userId, {
              onSuccess: () => {
                setAsking(null);
                setSaid(`${nameOf(person)} was removed.`);
              },
            });
          }
          if (asking?.kind === "remove-bot") {
            const { bot } = asking;
            removeBot.mutate(bot.id, {
              onSuccess: () => {
                setAsking(null);
                setSaid(`${bot.name} was removed.`);
              },
            });
          }
        }}
        onOpenChange={(open) => (open ? null : close())}
        open={asking?.kind === "remove" || asking?.kind === "remove-bot"}
        pending={remove.isPending || removeBot.isPending}
        title={
          asking?.kind === "remove"
            ? `Remove ${nameOf(asking.person)}?`
            : asking?.kind === "remove-bot"
              ? `Remove ${asking.bot.name}?`
              : "Remove?"
        }
      />
      <ConfirmDialog
        action="Leave"
        description={`You'll lose access to ${title ? `“${title}”` : "this conversation"}. Everyone else keeps the conversation.`}
        destructive
        error={remove.error ? sharedFailureSaid(remove.error) : undefined}
        onConfirm={() => {
          if (!self) return;
          remove.mutate(self.userId, {
            onSuccess: () => {
              setAsking(null);
              onLeft?.();
            },
          });
        }}
        onOpenChange={(open) => (open ? null : close())}
        open={asking?.kind === "leave"}
        pending={remove.isPending}
        // The server's rule: the owner stays while anybody else is in it, until they hand it over. Leave
        // stays on their row and says so here, with the way out, as Google Chat tells its last manager.
        refusal={
          self && !iMayLeave
            ? "You own this conversation, so you can't leave while others are in it. Make someone else the owner first, with Make owner beside their name."
            : undefined
        }
        title="Leave this conversation?"
      />
      <ConfirmDialog
        action="Make owner"
        description="They'll decide who is in this conversation, and you'll be able to leave it."
        error={owner.error ? sharedFailureSaid(owner.error) : undefined}
        onConfirm={() => {
          if (asking?.kind !== "owner") return;
          const { person } = asking;
          owner.mutate(person.userId, {
            onSuccess: () => {
              setAsking(null);
              setSaid(`${nameOf(person)} is the owner now.`);
            },
          });
        }}
        onOpenChange={(open) => (open ? null : close())}
        open={asking?.kind === "owner"}
        pending={owner.isPending}
        title={
          asking?.kind === "owner"
            ? `Make ${nameOf(asking.person)} the owner?`
            : "Make owner?"
        }
      />
      <AddPeopleDialog
        error={add.error ? sharedFailureSaid(add.error) : undefined}
        onAdd={async (chosen: GroupPersonToAdd[]) => {
          add.reset();
          const added: string[] = [];
          const joining: string[] = [];
          for (const person of chosen) {
            try {
              const answer = await add.mutateAsync(person);
              (answer.pending ? joining : added).push(personName(person));
            } catch {
              // Said in the picker; whoever was added before it stays added.
              if (added.length + joining.length > 0)
                setSaid(addedSaid(added, joining));
              return;
            }
          }
          setAsking(null);
          setSaid(addedSaid(added, joining));
        }}
        onOpenChange={(open) => (open ? null : close())}
        open={asking?.kind === "add-people"}
        pending={add.isPending}
        present={present}
      />
      <AddBotDialog
        bots={invitable}
        error={addBot.error ? sharedFailureSaid(addBot.error) : undefined}
        onAdd={async (chosen) => {
          addBot.reset();
          const added: string[] = [];
          for (const bot of chosen) {
            try {
              await addBot.mutateAsync(bot.id);
              added.push(bot.name);
            } catch {
              if (added.length > 0) setSaid(addedSaid(added, []));
              return;
            }
          }
          setAsking(null);
          setSaid(
            `${listSaid(added)} ${added.length === 1 ? "was" : "were"} added. Everyone here can ask ${added.length === 1 ? "it" : "them"} now.`,
          );
        }}
        onOpenChange={(open) => (open ? null : close())}
        open={asking?.kind === "add-bot"}
        pending={addBot.isPending}
      />
    </div>
  );
}

/** "Ada was added.", "Ada and Lin were added. sam@example.com joins when they first sign in." */
function addedSaid(added: readonly string[], joining: readonly string[]) {
  const parts: string[] = [];
  if (added.length > 0)
    parts.push(
      `${listSaid(added)} ${added.length === 1 ? "was" : "were"} added.`,
    );
  if (joining.length > 0)
    parts.push(
      `${listSaid(joining)} ${joining.length === 1 ? "joins" : "join"} when they first sign in.`,
    );
  return parts.join(" ");
}

/** Who is being taken out right now, each row waiting on its own write. */
function useRemoving(channelId: string): ReadonlySet<string | undefined> {
  return new Set(
    useMutationState({
      filters: {
        mutationKey: groupMemberWriteKeys.remove(channelId),
        status: "pending",
      },
      select: (write) => write.state.variables as string | undefined,
    }),
  );
}
