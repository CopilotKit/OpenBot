import { SHARED_NOTE } from "@openbot/shared/new-conversation-words";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { DEBOUNCE_MS, useDebounced } from "@/components/channels/invite-field";
import { PersonFace } from "@/components/shared-chat/person-face";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { opensAsGroup } from "@/lib/channels/kind";
import { useSharedConversations } from "@/lib/deployment/queries";
import {
  createGroupMutationOptions,
  createSharedConversationMutationOptions,
  SHARED_PEOPLE_MAX,
  sharedFailureSaid,
} from "@/lib/groups";
import { personName } from "@/lib/organizations/words";
import {
  type OrganizationPerson,
  peopleSearchQueryOptions,
  peopleSearchText,
} from "@/lib/teams/queries";
import { FormDialog, PickerBody, PickerRow } from "./people-dialogs";
import {
  DIALOG_ALERT,
  DIALOG_BUTTON,
  DIALOG_NOTE,
  PICKER,
  SUBHEAD,
} from "./people-look";

/** The line under Start a group's title, naming the Bot the person is with. */
export function startGroupScope(botName: string): string {
  return `Start a separate conversation with ${botName}. Your messages here stay private.`;
}

/**
 * START A GROUP, from a Bot's chat (the design's Chat options > Start a group): a separate
 * conversation with this Bot and the people and other Bots ticked, then Start group. The chat it is
 * started from stays as it is, and nothing said there is copied.
 *
 * With anybody ticked it is a shared conversation (createConversation with `shared`, the people by
 * address, `startedFrom` the chat); with Bots alone it is a group of Bots. People are offered only
 * where the server offers the person shared conversations, and only the organization's people who
 * have signed in: the server can't start one with anybody else. Once started, it opens, with its
 * empty transcript's start line, for the first message.
 *
 * Opened by whatever offers it: the one-Bot chat's Add people, and the chat's options menu. Give it
 * the Bot, and the chat it is started from when there is one.
 */
export function StartGroupDialog({
  open,
  onOpenChange,
  bot,
  from,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The Bot the person is with, which the new conversation starts with. */
  bot: { id: string; name: string };
  /** The chat it is started from, recorded as where it came from. */
  from?: string;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const peopleOffered = useSharedConversations();
  const me = useQuery(currentUserQueryOptions()).data?.id;
  const mine = useQuery(agentListQueryOptions()).data ?? [];
  const [typed, setTyped] = useState("");
  const [people, setPeople] = useState<Map<string, OrganizationPerson>>(
    new Map(),
  );
  const [bots, setBots] = useState<ReadonlySet<string>>(new Set());
  const shared = useMutation(
    createSharedConversationMutationOptions(queryClient),
  );
  const group = useMutation(createGroupMutationOptions(queryClient));
  const { reset: resetShared } = shared;
  const { reset: resetGroup } = group;
  useEffect(() => {
    if (!open) return;
    setTyped("");
    setPeople(new Map());
    setBots(new Set());
    resetShared();
    resetGroup();
  }, [open, resetShared, resetGroup]);

  const search = peopleSearchText(useDebounced(typed, DEBOUNCE_MS));
  const found = useQuery({
    ...peopleSearchQueryOptions(search),
    enabled: open && peopleOffered,
  });
  const listed = (found.data ?? []).filter((person) => person.id !== me);
  // Anybody ticked and no longer among those found stays ticked, and listed.
  const ticked = [...people.values()].filter(
    (person) => !listed.some((one) => one.id === person.id),
  );
  const otherBots = mine.filter((one) => one.id !== bot.id);
  const full = people.size + 1 > SHARED_PEOPLE_MAX;
  const pending = shared.isPending || group.isPending;
  const error = shared.error ?? group.error;
  const nothing = people.size === 0 && bots.size === 0;

  const togglePerson = (person: OrganizationPerson, on: boolean) =>
    setPeople((now) => {
      const next = new Map(now);
      if (on) next.set(person.id, person);
      else next.delete(person.id);
      return next;
    });
  const toggleBot = (id: string, on: boolean) =>
    setBots((now) => {
      const next = new Set(now);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const start = async () => {
    const botIds = [
      bot.id,
      ...otherBots.flatMap((one) => (bots.has(one.id) ? [one.id] : [])),
    ];
    let made: Awaited<ReturnType<typeof shared.mutateAsync>>;
    try {
      made =
        people.size > 0
          ? await shared.mutateAsync({
              agentIds: botIds,
              people: [...people.values()].map((person) => person.email),
              ...(from ? { startedFrom: from } : {}),
            })
          : await group.mutateAsync(botIds);
    } catch {
      // Said in the dialog; staying open says "not started".
      return;
    }
    onOpenChange(false);
    void navigate({
      to: opensAsGroup(made) ? "/group/$channelId" : "/channel/$channelId",
      params: { channelId: made.id },
    });
  };

  const personRow = (person: OrganizationPerson) => {
    const why = person.email.trim() ? null : "Hasn't signed in yet";
    const label = personName(person);
    return (
      <PickerRow
        checked={people.has(person.id)}
        disabled={why !== null}
        face={<PersonFace name={label} />}
        key={person.id}
        label={label}
        note={why}
        onChange={(on) => togglePerson(person, on)}
      />
    );
  };

  return (
    <FormDialog
      action={
        <Button
          className={DIALOG_BUTTON}
          disabled={nothing || full || pending}
          onClick={() => {
            void start();
          }}
          size="sm"
        >
          Start group
        </Button>
      }
      description={startGroupScope(bot.name)}
      onOpenChange={onOpenChange}
      open={open}
      title="Start a group"
    >
      <PickerBody>
        {peopleOffered ? (
          <SearchInput
            aria-label="Find someone"
            autoComplete="off"
            className="tap:min-h-11"
            onChange={(event) => setTyped(event.target.value)}
            placeholder="Name or email address"
            value={typed}
          />
        ) : null}
        {/* biome-ignore lint/a11y/useSemanticElements: one picker of tickboxes in two groups, as the design's groupPicker has it. */}
        <div aria-label="People and Bots" className={PICKER} role="group">
          {peopleOffered ? (
            // biome-ignore lint/a11y/useSemanticElements: a group of tickboxes with one name, as a fieldset would be, without its legend's box.
            <div aria-label="People" role="group">
              {listed.map(personRow)}
              {ticked.map(personRow)}
              {found.isSuccess && listed.length === 0 && ticked.length === 0 ? (
                <p className={DIALOG_NOTE}>
                  {search
                    ? "Nobody in your organization matches."
                    : "Nobody else is in your organization yet."}
                </p>
              ) : null}
            </div>
          ) : null}
          {otherBots.length > 0 ? (
            // biome-ignore lint/a11y/useSemanticElements: a group of tickboxes with one name, as a fieldset would be, without its legend's box.
            <div aria-labelledby="start-group-bots" role="group">
              {peopleOffered ? (
                <h3 className={SUBHEAD} id="start-group-bots">
                  Bots
                </h3>
              ) : (
                <span className="sr-only" id="start-group-bots">
                  Bots
                </span>
              )}
              {otherBots.map((one) => (
                <PickerRow
                  checked={bots.has(one.id)}
                  face={
                    <BotOrb
                      finish={one.finish ?? null}
                      name={one.name}
                      seed={one.avatarSeed ?? null}
                      size={24}
                    />
                  }
                  key={one.id}
                  label={one.name}
                  onChange={(on) => toggleBot(one.id, on)}
                />
              ))}
            </div>
          ) : null}
        </div>
        {/* What a shared conversation means for the Bots in it, said once somebody is ticked, as New chat said it. */}
        {people.size > 0 ? <p className={DIALOG_NOTE}>{SHARED_NOTE}</p> : null}
        {full ? (
          <p className={DIALOG_NOTE} role="status">
            A conversation holds at most {SHARED_PEOPLE_MAX} people.
          </p>
        ) : null}
        {error ? (
          <p className={DIALOG_ALERT} role="alert">
            {sharedFailureSaid(error)}
          </p>
        ) : null}
      </PickerBody>
    </FormDialog>
  );
}
