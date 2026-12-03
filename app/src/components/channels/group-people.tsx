import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import { IconUsers } from "@/components/icons";
import { BotOrb } from "@/components/agents/bot-orb";
import { InviteField } from "@/components/channels/invite-field";
import { PersonAvatar } from "@/components/organizations/person-avatar";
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
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  addGroupBotMutationOptions,
  addGroupMemberMutationOptions,
  groupQueryOptions,
  removeGroupBotMutationOptions,
  removeGroupMemberMutationOptions,
} from "@/lib/groups";
import { failureSaid } from "@/lib/load-failure";
import { personName } from "@/lib/organizations/words";

/**
 * Who is in a group, from its top bar: how many people, and a dialog listing everyone in it, people
 * and then Bots, with one box under the list to invite more, as a chat app's member list does. The
 * creator can take someone out and anyone else can leave. Anyone in it invites a member of the
 * organization, found by name or address as they type, or one of their own Bots. Everyone added sees
 * the whole conversation. A person added to a group makes it a shared conversation; a Bot added to
 * one leaves it a group.
 */
export function GroupPeopleButton({
  channelId,
  shared = false,
}: {
  channelId: string;
  /** A shared conversation: its Bots work for everyone in it, not for each person on their own. */
  shared?: boolean;
}) {
  const queryClient = useQueryClient();
  // The transcript reads the conversation on a timer while it needs to; the list of people only reads it.
  const group = useQuery({
    ...groupQueryOptions(channelId, { shared }),
    refetchInterval: false,
  });
  const offersShared =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.sharedConversations ===
    true;
  const mine = useQuery(agentListQueryOptions()).data ?? [];
  const addBot = useMutation(
    addGroupBotMutationOptions(queryClient, channelId),
  );
  const removeBot = useMutation(
    removeGroupBotMutationOptions(queryClient, channelId),
  );
  const me = useQuery(currentUserQueryOptions()).data;
  const add = useMutation(
    addGroupMemberMutationOptions(queryClient, channelId),
  );
  const remove = useMutation(
    removeGroupMemberMutationOptions(queryClient, channelId),
  );
  const [open, setOpen] = useState(false);
  // Invited and not yet answered, and who was last brought in, for the line under the box.
  const [adding, setAdding] = useState<ReadonlySet<string>>(new Set());
  const [added, setAdded] = useState<string | null>(null);
  const people = group.data?.people ?? [];
  // Who is in it already, by id and by address, so they are offered as such.
  const inGroup = new Set(
    people.flatMap((person) => [person.userId, person.email.toLowerCase()]),
  );
  if (!group.data) return null;
  const iCreated = people.some(
    (person) => person.creator && person.userId === me?.id,
  );
  const count = `${people.length} ${people.length === 1 ? "person" : "people"}`;
  const bots = group.data.bots;
  const inIt = new Set(bots.map((bot) => bot.id));
  const invitable = mine.filter((bot) => !inIt.has(bot.id));
  const seedOf = (botId: string) =>
    mine.find((bot) => bot.id === botId)?.avatarSeed ?? botId;
  const mayRemoveBot = (botId: string) =>
    // The person who started it, or the Bot's owner (the server's own rule). A shared conversation
    // keeps one Bot, and a group two, since a group is two or more.
    bots.length > (shared ? 1 : 2) &&
    (iCreated || mine.some((bot) => bot.id === botId && bot.mine));
  const error = add.error ?? remove.error ?? addBot.error ?? removeBot.error;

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
          <DialogHeader>
            <DialogTitle>
              {shared ? "In this conversation" : "People in this group"}
            </DialogTitle>
            <DialogDescription>
              Everyone here sees the whole conversation and can ask any Bot in
              it.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="mt-4 grid gap-4 overflow-y-auto">
            <div className="overflow-hidden rounded-lg">
              {people.map((person, index) => {
                const self = person.userId === me?.id;
                const removable = self ? !person.creator : iCreated;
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
                          {person.creator
                            ? shared
                              ? "Started this conversation"
                              : "Started this group"
                            : person.email}
                        </ItemDescription>
                      </ItemContent>
                      {removable ? (
                        <ItemActions>
                          <Button
                            aria-label={
                              self
                                ? "Leave this group"
                                : `Remove ${person.email}`
                            }
                            disabled={remove.isPending}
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
                      <BotOrb name={bot.name} seed={seedOf(bot.id)} size={32} />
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
            <Separator />
            <div className="grid gap-2">
              {/*
                Somebody is invited from the organization's own members, found as they are typed:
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
                          shared
                            ? `${bot.name} was added. Everyone here can ask it now.`
                            : `${bot.name} was added.`,
                        ),
                    });
                    return;
                  }
                  const { person } = choice;
                  setAdding((now) => new Set([...now, person.id]));
                  add.mutate(person.email, {
                    onSuccess: () =>
                      setAdded(`${personName(person)} was added.`),
                    onSettled: () =>
                      setAdding(
                        (now) =>
                          new Set([...now].filter((one) => one !== person.id)),
                      ),
                  });
                }}
                pending={add.isPending || addBot.isPending}
                placeholder="Add a person or a Bot"
                sharesBots={shared}
                unavailable={(person) =>
                  inGroup.has(person.id) ||
                  inGroup.has(person.email.toLowerCase()) ||
                  adding.has(person.id)
                    ? shared
                      ? "In this conversation"
                      : "In this group"
                    : person.email.trim()
                      ? null
                      : "Hasn't signed in yet"
                }
              />
              {!shared && offersShared ? (
                <p className="text-sm text-muted-foreground">
                  Adding a person makes this a shared conversation. Its Bots
                  will work for everyone here, without your own accounts or
                  memory.
                </p>
              ) : null}
              {added ? (
                <p className="text-xs text-muted-foreground" role="status">
                  {added}
                </p>
              ) : null}
            </div>
            {error ? (
              <p className="text-destructive text-sm" role="alert">
                {failureSaid(error)}
              </p>
            ) : null}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}
