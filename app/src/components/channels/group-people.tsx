import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { IconUser, IconUsers } from "@/components/icons";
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
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  addGroupBotMutationOptions,
  addGroupMemberMutationOptions,
  type GroupBot,
  groupQueryOptions,
  removeGroupBotMutationOptions,
  removeGroupMemberMutationOptions,
} from "@/lib/groups";
import { failureSaid } from "@/lib/load-failure";
import { personName } from "@/lib/organizations/words";
import type { OrganizationPerson } from "@/lib/teams/queries";
import { WhenNobodyNamedRow } from "./when-nobody-named";

/**
 * Who is in a group, from its top bar: how many people, and a dialog listing them where the creator
 * can take someone out, anyone else can leave, and anyone in it can add a member of the
 * organization, found by name or address as they type. Everyone added sees the whole conversation.
 */
export function GroupPeopleButton({
  channelId,
  shared = false,
}: {
  channelId: string;
  /** A shared conversation: its Bots are listed too, and any member can add one they may use. */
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
  const [addedBot, setAddedBot] = useState<string | null>(null);
  const me = useQuery(currentUserQueryOptions()).data;
  const add = useMutation(
    addGroupMemberMutationOptions(queryClient, channelId),
  );
  const remove = useMutation(
    removeGroupMemberMutationOptions(queryClient, channelId),
  );
  const [open, setOpen] = useState(false);
  // Chosen and not yet answered, and the last person added, for a screen reader.
  const [adding, setAdding] = useState<ReadonlySet<string>>(new Set());
  const [last, setLast] = useState<OrganizationPerson | null>(null);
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
              {shared
                ? "Everyone here sees the whole conversation and can ask any Bot in it."
                : "Everyone here sees the whole conversation. Every Bot in it answers them."}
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
                      <ItemMedia variant="icon">
                        <IconUser />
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
            </div>
            {shared ? (
              <WhenNobodyNamedRow channelId={channelId} canChange={iCreated} />
            ) : null}
            {shared ? (
              <SharedBots
                addedBot={addedBot}
                bots={group.data.bots}
                canRemove={(botId) =>
                  // The person who started it, or the Bot's owner (the server's own rule).
                  iCreated || mine.some((bot) => bot.id === botId && bot.mine)
                }
                mine={mine}
                onAdd={(bot) =>
                  addBot.mutate(bot.id, {
                    onSuccess: () => setAddedBot(bot.name),
                  })
                }
                onRemove={(botId) => removeBot.mutate(botId)}
                pending={addBot.isPending || removeBot.isPending}
              />
            ) : null}
            {!shared && offersShared ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1 text-sm text-muted-foreground">
                  To add people, start a shared conversation with these Bots.
                </p>
                <Button
                  render={
                    <Link
                      search={{ agent: group.data.bots[0]?.id }}
                      to="/channel/new"
                    />
                  }
                  size="sm"
                  variant="outline"
                >
                  Start shared conversation
                </Button>
              </div>
            ) : (
              /*
              Somebody is added from the organization's own members, found as they are typed:
              nobody outside it can be found or added here.
            */
              <PeopleTypeahead
                announcement={
                  last ? `${personName(last)} added to this group` : undefined
                }
                autoFocus={false}
                label="People to add to this group"
                onChoose={(person) => {
                  setAdding((now) => new Set([...now, person.id]));
                  add.mutate(person.email, {
                    onSuccess: () => setLast(person),
                    onSettled: () =>
                      setAdding(
                        (now) =>
                          new Set([...now].filter((one) => one !== person.id)),
                      ),
                  });
                }}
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
            )}
            {add.error || remove.error || addBot.error || removeBot.error ? (
              <p className="text-destructive text-sm" role="alert">
                {failureSaid(
                  add.error ?? remove.error ?? addBot.error ?? removeBot.error,
                )}
              </p>
            ) : null}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** A shared conversation's Bots, and the reader's own Bots that can be added to it. */
function SharedBots({
  bots,
  mine,
  canRemove,
  onAdd,
  onRemove,
  pending,
  addedBot,
}: {
  bots: GroupBot[];
  mine: { id: string; name: string; endpoint?: string | null }[];
  canRemove: (botId: string) => boolean;
  onAdd: (bot: { id: string; name: string }) => void;
  onRemove: (botId: string) => void;
  pending: boolean;
  addedBot: string | null;
}) {
  const inIt = new Set(bots.map((bot) => bot.id));
  const addable = mine.filter((bot) => !inIt.has(bot.id));
  /*
   * Adding a Bot shares it with everyone here, so what that means is said first and the Bot is added
   * only once the person says so.
   */
  const [choosing, setChoosing] = useState<(typeof mine)[number] | null>(null);
  return (
    <div className="grid gap-2">
      <div className="overflow-hidden rounded-lg">
        {bots.map((bot, index) => (
          <Fragment key={bot.id}>
            {index > 0 ? <Separator /> : null}
            <Item size="sm" variant="muted">
              <ItemContent>
                <ItemTitle>{bot.name}</ItemTitle>
              </ItemContent>
              {canRemove(bot.id) && bots.length > 1 ? (
                <ItemActions>
                  <Button
                    aria-label={`Remove ${bot.name}`}
                    disabled={pending}
                    onClick={() => onRemove(bot.id)}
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
      {choosing ? (
        <div className="grid gap-2">
          <p className="text-sm text-muted-foreground">
            Everyone in this conversation will be able to ask {choosing.name}{" "}
            here.
          </p>
          {choosing.endpoint ? (
            <p className="text-sm text-muted-foreground">
              {choosing.name} is connected from outside OpenBot, so what is said
              to it here is sent there too.
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button
              onClick={() => setChoosing(null)}
              size="sm"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={pending}
              onClick={() => {
                onAdd(choosing);
                setChoosing(null);
              }}
              size="sm"
            >
              Add
            </Button>
          </div>
        </div>
      ) : addable.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {addable.map((bot) => (
            <Button
              aria-label={`Add ${bot.name}`}
              disabled={pending}
              key={bot.id}
              onClick={() => setChoosing(bot)}
              size="sm"
              variant="outline"
            >
              {bot.name}
            </Button>
          ))}
        </div>
      ) : null}
      {addedBot && !choosing ? (
        <p className="text-xs text-muted-foreground" role="status">
          {addedBot} was added. Everyone here can ask it now.
        </p>
      ) : null}
    </div>
  );
}
