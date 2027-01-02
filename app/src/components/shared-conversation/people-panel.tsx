import { listSaid } from "@openbot/shared/membership-words";
import { useMutation, useMutationState, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { ReadOnlyTag } from "@/components/bot-admin/sharing/read-only";
import {
  IconPlus,
  IconUserPlus,
  IconUsersGroup,
  IconX,
} from "@/components/icons";
import { PersonFace } from "@/components/shared-chat/person-face";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { channelQueryOptions } from "@/lib/channels/queries";
import {
  useSharedConversations,
  useSharedConversationsStart,
} from "@/lib/deployment/queries";
import { useListedBots } from "@/lib/chief-of-staff/coordinator";
import {
  addGroupBotMutationOptions,
  addGroupMemberMutationOptions,
  type GroupBot,
  type GroupPerson,
  type GroupPersonToAdd,
  groupMemberWriteKeys,
  groupQueryOptions,
  groupRowOffers,
  readOnlyMember,
  removeGroupBotMutationOptions,
  removeGroupMemberMutationOptions,
  SHARED_PEOPLE_MAX,
  setConversationOwnerMutationOptions,
  sharedFailureSaid,
  usableHere,
} from "@/lib/groups";
import { personName } from "@/lib/organizations/words";
import { queryClient } from "@/query-client";
import { LeaveConversationDialog } from "./leave-conversation";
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
  ROW_NOTE_WRAP,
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
 * WHO IS IN A SHARED CONVERSATION OR A GROUP, in the new design's side panel ("People in this
 * conversation"), the design's one people panel for both.
 *
 * One line of what being here means, then People, with You first, then Bots, each with what the
 * person may do there. In a shared conversation the owner takes others out and makes somebody else the
 * owner; anyone else may leave; the owner may leave once nobody else is in it. In a plain group,
 * whoever started it takes others out and everyone else may leave, as every release has had it.
 * Taking somebody out, leaving and handing it over each ask first. Add someone and Add a Bot open
 * pickers; a plain group takes Bots too, where the server does (see `botsGrow`). Someone added before they signed in is listed as not signed in yet, counts toward the 50 a
 * conversation holds, and is taken out like anyone else.
 *
 * Every rule here is the server's, read from what it answers (`creator` is the owner, `status` says
 * pending), and every write is refused by the server in its own words if the screen is out of date.
 *
 * Drawn as the panel's body: the side panel gives it its title and its Back and Close.
 */
export function SharedPeoplePanel({
  channelId,
  shared = true,
  onMention,
  onLeft,
}: {
  channelId: string;
  /** A shared conversation; false for a plain group, whose rules are today's. */
  shared?: boolean;
  /** Mention a Bot in the message box: its row becomes "Mention in conversation". */
  onMention?: (bot: GroupBot) => void;
  /** After the person has left: the conversation is no longer theirs to show. */
  onLeft?: () => void;
}) {
  const group = useQuery({
    ...groupQueryOptions(channelId, { shared }),
    refetchInterval: false,
  });
  const adding = useAdding(channelId);
  const me = useQuery(currentUserQueryOptions()).data;
  const all = useQuery(agentListQueryOptions()).data;
  const mine = all ?? [];
  // The Bots that may be added: never the coordinator's, in the new design (the one rule).
  const addable = useListedBots(all) ?? [];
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
  // Whether the server takes a Bot into a plain group: shared conversations offered to the person.
  const sharedOffered = useSharedConversations();
  const channel = useQuery(channelQueryOptions(channelId)).data;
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
    groupRowOffers(person, people, me?.id, shared);
  const iReadOnly = botAdmin && readOnlyMember(self);
  const full = people.length >= SHARED_PEOPLE_MAX;
  const botsIn = new Set(bots.map((bot) => bot.id));
  /*
   * A group takes Bots as a shared conversation does (addConversationBot), the design's Add a Bot on
   * People in this group (P:18798). The server's rule: where shared conversations are offered, or in
   * the person's own subthread, which needs no offer; anywhere else it refuses, so nothing is offered.
   */
  const botsChange = shared || sharedOffered;
  const botsGrow = botsChange || Boolean(channel?.originConversationId);
  const invitable = botsGrow
    ? addable.filter((bot) => !botsIn.has(bot.id))
    : [];
  /*
   * The person's own record of a Bot, else what the members list says it is drawn from, the same for
   * everyone in it: a Bot somebody else brought in (their private one) is drawn in its own colours.
   */
  const recordOf = (botId: string) =>
    mine.find((bot) => bot.id === botId) ??
    bots.find((bot) => bot.id === botId);
  const seedOf = (botId: string) => recordOf(botId)?.avatarSeed ?? null;
  const finishOf = (botId: string) => recordOf(botId)?.finish ?? null;
  /*
   * EVERY BOT IN IT IS LISTED AND COUNTED, to everyone in it, as Slack, Teams and Google Chat list a
   * channel's apps. Only a Bot the reader may ask offers Mention: anyone in a shared conversation may
   * ask every Bot in it, and in a plain group only the Bots they may use (a private Bot another member
   * brought in stays its owner's alone, the members list's `canUse`).
   */
  const mentions = (bot: GroupBot) =>
    Boolean(onMention) && (shared || usableHere(bot));
  // The server's own rule: the owner or the Bot's owner, and one Bot always stays (two in a group).
  const mayRemoveBot = (botId: string) =>
    botsChange &&
    bots.length > (shared ? 1 : 2) &&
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
  /*
   * The row's small line: Owner, not signed in yet, or being added; otherwise their address, as
   * today's list shows it (the design's row has room for one small line and draws none there).
   */
  const subtitleOf = (person: GroupPerson) =>
    adding.has(person.userId)
      ? "Adding…"
      : person.creator
        ? "Owner"
        : person.status === "pending"
          ? "Hasn't signed in yet"
          : person.email && person.email !== nameOf(person)
            ? person.email
            : null;
  const selfLine = self ? (self.creator ? "Owner" : null) : null;

  return (
    <div
      data-kind={shared ? "shared" : "group"}
      data-slot="shared-people"
      data-conversation={channelId}
    >
      <p className={COPY}>
        {shared
          ? "Everyone here can see the whole conversation. Mention a Bot with @ to ask it a question."
          : "Everyone here can see the whole conversation. Every Bot in it answers them."}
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
              {selfLine ? <small className={SMALL}>{selfLine}</small> : null}
            </span>
            {botAdmin && readOnlyMember(self) ? <ReadOnlyTag /> : null}
            {/* A plain group's starter stays in it, so their row offers no Leave, as today's list. */}
            {shared || offersFor(self).leave ? (
              <button
                aria-label="Leave this conversation"
                className={LEAVE}
                disabled={removing.has(self.userId)}
                onClick={() => ask({ kind: "leave" })}
                type="button"
              >
                Leave
              </button>
            ) : null}
          </li>
        ) : null}
        {others.map((person, index) => {
          const pending = person.status === "pending";
          const offers = offersFor(person);
          const nameId = `${rowsId}-${index}`;
          const subtitle = subtitleOf(person);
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
                {subtitle ? <small className={SMALL}>{subtitle}</small> : null}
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
            className={mentions(bot) ? MEMBER_WITH_ROW : MEMBER}
            data-bot-id={bot.id}
            key={bot.id}
          >
            {onMention && mentions(bot) ? (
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
      {/*
       * A plain group starts a shared conversation with everyone in it, and stays as it is, as
       * today's list offers it: ChatGPT and Teams start a new group chat from one rather than
       * changing it.
       */}
      {!shared && canAddPeople ? (
        <Link
          // A link has no :enabled state for the row's hover to key on.
          className={`${ROW} hover:bg-accent`}
          search={{ from: channelId }}
          to="/channel/new"
        >
          <IconUsersGroup aria-hidden />
          <span className={ROW_TEXT}>
            <b className={ROW_LABEL}>Start a shared conversation</b>
            <em className={ROW_NOTE_WRAP}>
              A new conversation with everyone here. This group stays as it is.
            </em>
          </span>
        </Link>
      ) : null}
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
      {/*
       * The server's rule: the owner stays while anybody else is in it, until they hand it over. Leave
       * stays on their row and says so in the question, with the way out. The same Leave the chat's
       * options menu and a row's menu offer.
       */}
      <LeaveConversationDialog
        channelId={channelId}
        onLeft={onLeft}
        onOpenChange={(open) => (open ? null : close())}
        open={asking?.kind === "leave"}
        shared={shared}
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
        shared={shared}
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
          // In a group each person asks the Bots they may use (addConversationBot), so it says no more.
          setSaid(
            shared
              ? `${listSaid(added)} ${added.length === 1 ? "was" : "were"} added. Everyone here can ask ${added.length === 1 ? "it" : "them"} now.`
              : addedSaid(added, []),
          );
        }}
        onOpenChange={(open) => (open ? null : close())}
        open={asking?.kind === "add-bot"}
        pending={addBot.isPending}
        shared={shared}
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

/** Who is being added right now, each row waiting on its own write. */
function useAdding(channelId: string): ReadonlySet<string | undefined> {
  return new Set(
    useMutationState({
      filters: {
        mutationKey: groupMemberWriteKeys.add(channelId),
        status: "pending",
      },
      select: (write) =>
        (write.state.variables as GroupPersonToAdd | undefined)?.userId,
    }),
  );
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
