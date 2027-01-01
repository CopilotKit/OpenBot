import {
  useMutation,
  useMutationState,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { ReadOnlyTag } from "@/components/bot-admin/sharing/read-only";
import { InviteField } from "@/components/channels/invite-field";
import { IconUser, IconUserPlus, IconUsers } from "@/components/icons";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { PeopleTypeahead } from "@/components/teams/people-typeahead";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { useListedBots } from "@/lib/chief-of-staff/coordinator";
import { useSharedConversations } from "@/lib/deployment/queries";
import {
  addGroupBotMutationOptions,
  addGroupMemberMutationOptions,
  type GroupPersonToAdd,
  groupMemberWriteKeys,
  groupQueryOptions,
  readOnlyMember,
  removeGroupBotMutationOptions,
  removeGroupMemberMutationOptions,
  sharedFailureSaid,
  sharedRowOffers,
} from "@/lib/groups";
import { failureSaid } from "@/lib/load-failure";
import { personName } from "@/lib/organizations/words";
import type { OrganizationPerson } from "@/lib/teams/queries";

/**
 * Who is in a group, from its top bar: how many people, and a dialog listing them where the creator
 * can take someone out, anyone else can leave, and anyone in it can add a member of the
 * organization, found by name or address as they type. Everyone added sees the whole conversation.
 *
 * A person the server offers shared conversations to also finds Start a shared conversation here,
 * which opens New conversation with this group's people and Bots in To:. The group stays as it is,
 * as ChatGPT and Microsoft Teams start a new group chat from one rather than changing it.
 *
 * In a shared conversation the same dialog lists its people and then its Bots, as Slack's and
 * Teams' member lists do, with one box to add either.
 */
export function GroupPeopleButton({
  channelId,
  shared = false,
}: {
  channelId: string;
  /** A shared conversation offered to this person: its Bots work for everyone in it. */
  shared?: boolean;
}) {
  const group = useQuery({
    ...groupQueryOptions(channelId, { shared }),
    // The transcript reads the conversation on a timer while it needs to; the list only reads it.
    refetchInterval: false,
  });
  const [open, setOpen] = useState(false);
  if (!group.data) return null;
  const people = group.data.people;
  const count = `${people.length} ${people.length === 1 ? "person" : "people"}`;
  return (
    <>
      <Button
        className="ml-auto"
        onClick={() => setOpen(true)}
        size="sm"
        variant="ghost"
      >
        <IconUsers />
        {count}
      </Button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent>
          {shared ? (
            <SharedPeople channelId={channelId} />
          ) : (
            <GroupPeople channelId={channelId} />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** A plain group's people, as every release has drawn them, and Start a shared conversation. */
function GroupPeople({ channelId }: { channelId: string }) {
  const queryClient = useQueryClient();
  const group = useQuery({
    ...groupQueryOptions(channelId),
    refetchInterval: false,
  });
  const me = useQuery(currentUserQueryOptions()).data;
  const offered = useSharedConversations();
  const add = useMutation(
    addGroupMemberMutationOptions(queryClient, channelId),
  );
  const remove = useMutation(
    removeGroupMemberMutationOptions(queryClient, channelId),
  );
  const { adding, removing } = usePendingMembers(channelId);
  // The last person added, for a screen reader.
  const [last, setLast] = useState<OrganizationPerson | null>(null);
  const people = group.data?.people ?? [];
  const inGroup = membersOf(people);
  const iCreated = people.some(
    (person) => person.creator && person.userId === me?.id,
  );

  return (
    <>
      <DialogHeader>
        <DialogTitle>People in this group</DialogTitle>
        <DialogDescription>
          Everyone here sees the whole conversation. Every Bot in it answers
          them.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="mt-4 grid gap-4 overflow-y-auto">
        <div className="overflow-hidden rounded-lg">
          {people.map((person, index) => {
            const self = person.userId === me?.id;
            const joining = adding.has(person.userId);
            const removable = !joining && (self ? !person.creator : iCreated);
            return (
              <Fragment key={person.userId}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm" variant="muted">
                  <ItemMedia variant="icon">
                    <IconUser />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>
                      {self ? "You" : (person.name ?? person.email)}
                    </ItemTitle>
                    <ItemDescription>
                      {joining
                        ? "Adding…"
                        : person.creator
                          ? "Started this group"
                          : person.email}
                    </ItemDescription>
                  </ItemContent>
                  {removable ? (
                    <ItemActions>
                      <Button
                        aria-label={
                          self ? "Leave this group" : `Remove ${person.email}`
                        }
                        disabled={removing.has(person.userId)}
                        onClick={() => remove.mutate(person.userId)}
                        size="sm"
                        variant="outline"
                      >
                        {self ? "Leave" : "Remove"}
                      </Button>
                    </ItemActions>
                  ) : null}
                </Item>
              </Fragment>
            );
          })}
        </div>
        {/*
          Somebody is added from the organization's own members, found as they are typed:
          nobody outside it can be found or added here.
        */}
        <PeopleTypeahead
          announcement={
            last ? `${personName(last)} added to this group` : undefined
          }
          autoFocus={false}
          label="People to add to this group"
          onChoose={(person) =>
            add.mutate(
              {
                userId: person.id,
                email: person.email,
                name: person.name ?? null,
              },
              { onSuccess: () => setLast(person) },
            )
          }
          unavailable={(person) =>
            inGroup.has(person.id) ||
            inGroup.has(person.email.toLowerCase()) ||
            adding.has(person.id)
              ? "In this group"
              : person.email.trim()
                ? null
                : "Hasn't signed in yet"
          }
        />
        {add.error || remove.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(add.error ?? remove.error)}
          </p>
        ) : null}
        {offered ? (
          <>
            <Separator />
            <Item size="sm" variant="muted">
              <ItemContent>
                <ItemTitle>Start a shared conversation</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  Starts a new conversation with everyone here. This group stays
                  as it is.
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  render={
                    <Link search={{ from: channelId }} to="/channel/new" />
                  }
                  size="sm"
                  variant="outline"
                >
                  <IconUserPlus />
                  Start
                </Button>
              </ItemActions>
            </Item>
          </>
        ) : null}
      </DialogBody>
    </>
  );
}

/**
 * A shared conversation's people, then its Bots, with one box to add a person or one of your own
 * Bots, as Microsoft Teams' "Add people, agents, and bots" does. The person who started it can take
 * anyone out, and anyone else can leave. A Bot comes out by the starter or its owner while another
 * remains.
 */
function SharedPeople({ channelId }: { channelId: string }) {
  const queryClient = useQueryClient();
  const group = useQuery({
    ...groupQueryOptions(channelId, { shared: true }),
    refetchInterval: false,
  });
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
  const addBot = useMutation(
    addGroupBotMutationOptions(queryClient, channelId),
  );
  const removeBot = useMutation(
    removeGroupBotMutationOptions(queryClient, channelId),
  );
  const { adding, removing } = usePendingMembers(channelId);
  // Who or what was last brought in, for the line under the box and a screen reader.
  const [added, setAdded] = useState<string | null>(null);
  const people = group.data?.people ?? [];
  const bots = group.data?.bots ?? [];
  const inIt = membersOf(people);
  const iCreated = people.some(
    (person) => person.creator && person.userId === me?.id,
  );
  const botsIn = new Set(bots.map((bot) => bot.id));
  const invitable = addable.filter((bot) => !botsIn.has(bot.id));
  const seedOf = (botId: string) =>
    mine.find((bot) => bot.id === botId)?.avatarSeed ?? null;
  const finishOf = (botId: string) =>
    mine.find((bot) => bot.id === botId)?.finish;
  // The server's own rule: the starter or the Bot's owner, and one Bot always stays.
  const mayRemoveBot = (botId: string) =>
    bots.length > 1 &&
    (iCreated || mine.some((bot) => bot.id === botId && bot.mine));
  const error = add.error ?? remove.error ?? addBot.error ?? removeBot.error;
  // Bot Admin's read only: tagged in the list, and a person who may only read adds nobody.
  const botAdmin = useBotAdmin();
  const iReadOnly =
    botAdmin &&
    readOnlyMember(people.find((person) => person.userId === me?.id));

  return (
    <>
      <DialogHeader>
        <DialogTitle>People in this conversation</DialogTitle>
        <DialogDescription>
          Everyone here sees the whole conversation. To ask a Bot, start a
          message with @ and its name.
        </DialogDescription>
      </DialogHeader>
      <DialogBody className="mt-4 grid gap-4 overflow-y-auto">
        <div className="overflow-hidden rounded-lg">
          {people.map((person, index) => {
            const self = person.userId === me?.id;
            const joining = adding.has(person.userId);
            // The server's rule, the new design's and the phone's too (shared/people-actions.ts).
            const offers = sharedRowOffers(person, people, me?.id);
            const removable = !joining && (self ? offers.leave : offers.remove);
            return (
              <Fragment key={person.userId}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm" variant="muted">
                  <ItemMedia>
                    <PersonAvatar person={{ ...person, image: null }} />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>
                      {self ? "You" : (person.name ?? person.email)}
                    </ItemTitle>
                    <ItemDescription>
                      {joining
                        ? "Adding…"
                        : person.creator
                          ? "Started this conversation"
                          : person.email}
                    </ItemDescription>
                  </ItemContent>
                  {botAdmin && readOnlyMember(person) ? <ReadOnlyTag /> : null}
                  {removable ? (
                    <ItemActions>
                      <Button
                        aria-label={
                          self
                            ? "Leave this conversation"
                            : `Remove ${person.email}`
                        }
                        disabled={removing.has(person.userId)}
                        onClick={() => remove.mutate(person.userId)}
                        size="sm"
                        variant="outline"
                      >
                        {self ? "Leave" : "Remove"}
                      </Button>
                    </ItemActions>
                  ) : null}
                </Item>
              </Fragment>
            );
          })}
          {bots.map((bot) => (
            <Fragment key={bot.id}>
              <Separator />
              <Item size="sm" variant="muted">
                <ItemMedia>
                  <BotOrb
                    finish={finishOf(bot.id)}
                    name={bot.name}
                    seed={seedOf(bot.id)}
                    size={32}
                  />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{bot.name}</ItemTitle>
                  <ItemDescription>Bot</ItemDescription>
                </ItemContent>
                {mayRemoveBot(bot.id) ? (
                  <ItemActions>
                    <Button
                      aria-label={`Remove ${bot.name}`}
                      disabled={removeBot.isPending}
                      onClick={() => removeBot.mutate(bot.id)}
                      size="sm"
                      variant="outline"
                    >
                      Remove
                    </Button>
                  </ItemActions>
                ) : null}
              </Item>
            </Fragment>
          ))}
        </div>
        {iReadOnly ? null : (
          <div className="grid gap-2">
            {/*
            Somebody is added from the organization's own members, found as they are typed:
            nobody outside it can be found or added here.
          */}
            <InviteField
              bots={invitable}
              onInvite={(choice) => {
                setAdded(null);
                if (choice.kind === "bot") {
                  const { bot } = choice;
                  addBot.mutate(bot.id, {
                    onSuccess: () =>
                      setAdded(
                        `${bot.name} was added. Everyone here can ask it now.`,
                      ),
                  });
                  return;
                }
                const { person } = choice;
                add.mutate(
                  {
                    userId: person.id,
                    email: person.email,
                    name: person.name ?? null,
                  },
                  {
                    onSuccess: () =>
                      setAdded(`${personName(person)} was added.`),
                  },
                );
              }}
              pending={add.isPending || addBot.isPending}
              placeholder="Add a person or a Bot"
              sharesBots
              unavailable={(person) =>
                inIt.has(person.id) ||
                inIt.has(person.email.toLowerCase()) ||
                adding.has(person.id)
                  ? "In this conversation"
                  : person.email.trim()
                    ? null
                    : "Hasn't signed in yet"
              }
            />
            {added ? (
              <p className="text-muted-foreground text-xs" role="status">
                {added}
              </p>
            ) : null}
          </div>
        )}
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {sharedFailureSaid(error)}
          </p>
        ) : null}
      </DialogBody>
    </>
  );
}

/** Who is being added and who taken out, each row waiting on its own write. */
function usePendingMembers(channelId: string) {
  const adding = new Set(
    useMutationState({
      filters: {
        mutationKey: groupMemberWriteKeys.add(channelId),
        status: "pending",
      },
      select: (write) =>
        (write.state.variables as GroupPersonToAdd | undefined)?.userId,
    }),
  );
  const removing = new Set(
    useMutationState({
      filters: {
        mutationKey: groupMemberWriteKeys.remove(channelId),
        status: "pending",
      },
      select: (write) => write.state.variables as string | undefined,
    }),
  );
  return { adding, removing };
}

/** Who is in it already, by id and by address, so they are offered as such. */
function membersOf(people: readonly { userId: string; email: string }[]) {
  return new Set(
    people.flatMap((person) => [person.userId, person.email.toLowerCase()]),
  );
}
