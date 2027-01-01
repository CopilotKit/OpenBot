import { Redirect, router, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { useState } from "react";
import { Alert, View } from "react-native";
import type { Bot, OrganizationMember } from "../src/api/generated/model";
import { authClient } from "../src/auth";
import {
  BotOrb,
  Notice,
  PersonAvatar,
  Row,
  Rows,
  ScrollScreen,
  SearchField,
  Section,
  SheetTitle,
  Text,
} from "../src/components";
import { queries } from "../src/queries";
import { useSharedOffered } from "../src/shared-conversation/offered";
import {
  addBot,
  addPerson,
  failureOf,
  membersQuery,
  removeBot,
  removePerson,
} from "../src/shared-conversation/people";
import {
  ADD_PLACEHOLDER,
  addUnavailable,
  botAddedLine,
  botsOf,
  botsToInvite,
  DEACTIVATED,
  iStarted,
  mayRemoveBot,
  memberKeys,
  PEOPLE_DESCRIPTION,
  PEOPLE_TITLE,
  peopleOf,
  personAction,
  personAddedLine,
  personName,
} from "../src/shared-conversation/people-rules";
import { RedesignedPeople } from "../src/shared-conversation/people-sheet";
import { usePeopleSearch } from "../src/shared-conversation/use-people-search";
import { sharedFailureSaid } from "../src/shared-conversation/words";
import { useLoad } from "../src/use-load";
import { useRedesign } from "../src/use-redesign";

/** How big what leads a row is: the card's 32px tile. */
const LEAD = 32;

/**
 * A shared conversation's people, then its Bots, opened from its header as Slack's, Teams' and iMessage's member lists
 * are, with one field to add a person or a Bot, as the web app's People dialog (app/src/components/channels/
 * group-people.tsx). The person who started it can take anyone out; anyone else can leave, and leaving takes them back
 * to Chats. A Bot comes out by the starter or its owner while another remains. Leaving and taking someone out ask
 * first, as Teams and WhatsApp do.
 */
export default function ConversationPeople() {
  const { channelId = "" } = useLocalSearchParams<{ channelId: string }>();
  const { data: session, isPending } = authClient.useSession();
  const redesign = useRedesign(Boolean(session));
  if (!session && !isPending) return <Redirect href="/" />;
  // The new design's People sheet (../src/shared-conversation/people-sheet.tsx); off, today's, unchanged.
  if (redesign.on)
    return <RedesignedPeople channelId={channelId} me={session?.user.id} />;
  return <TodayPeople />;
}

/** Today's People sheet, kept as it was while the new design is off. */
function TodayPeople() {
  const { channelId = "" } = useLocalSearchParams<{ channelId: string }>();
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session && channelId);
  const me = session?.user.id;
  const offered = useSharedOffered(signedIn);
  const members = useLoad(membersQuery(channelId), signedIn);
  const bots = useLoad(queries.bots(), signedIn);
  const [typed, setTyped] = useState("");
  const [adding, setAdding] = useState<ReadonlySet<string>>(new Set());
  const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set());
  const [botBusy, setBotBusy] = useState("");
  const [added, setAdded] = useState("");
  const [failure, setFailure] = useState<{ code?: string; message: string }>();
  const found = usePeopleSearch(typed, { enabled: signedIn && offered });
  if (!session && !isPending) return <Redirect href="/" />;

  const people = peopleOf(members.data ?? []);
  const inBots = botsOf(members.data ?? []);
  const mine = bots.data ?? [];
  const iCreated = iStarted(people, me);
  const inIt = memberKeys(people);
  const myOwn = new Set(mine.filter((bot) => bot.mine).map((bot) => bot.id));
  // The person's own record of a Bot, else what the members list says it is drawn from, the same for everyone in it:
  // a Bot somebody else brought in is drawn in its own colours, as on the web app's People panel.
  const recordOf = (botId: string) =>
    mine.find((bot) => bot.id === botId) ??
    inBots.find((bot) => bot.id === botId);
  const seedOf = (botId: string) => recordOf(botId)?.avatarSeed ?? null;
  const finishOf = (botId: string) => recordOf(botId)?.finish ?? null;
  const invitable =
    offered && typed.trim() ? botsToInvite(mine, inBots, typed) : [];

  const mark = (
    set: (update: (now: ReadonlySet<string>) => ReadonlySet<string>) => void,
    id: string,
    on: boolean,
  ) =>
    set((now) => {
      const next = new Set(now);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const add = (person: OrganizationMember) => {
    setAdded("");
    setFailure(undefined);
    setTyped("");
    mark(setAdding, person.id, true);
    addPerson(channelId, {
      userId: person.id,
      email: person.email,
      name: person.name,
    })
      .then(() => setAdded(personAddedLine(person)))
      .catch((error: unknown) =>
        setFailure(failureOf(error, "That person could not be added.")),
      )
      .finally(() => mark(setAdding, person.id, false));
  };

  const bringIn = (bot: Bot) => {
    setAdded("");
    setFailure(undefined);
    setTyped("");
    setBotBusy(bot.id);
    addBot(channelId, bot.id)
      .then(() => setAdded(botAddedLine(bot.name)))
      .catch((error: unknown) =>
        setFailure(failureOf(error, "That Bot could not be added.")),
      )
      .finally(() => setBotBusy(""));
  };

  const takeOut = (userId: string, leaving: boolean) => {
    setFailure(undefined);
    mark(setRemoving, userId, true);
    removePerson(channelId, userId)
      .then(() => {
        // Out of it, the conversation is no longer theirs to open: back to Chats.
        if (leaving) router.dismissTo("/");
      })
      .catch((error: unknown) =>
        setFailure(
          failureOf(
            error,
            leaving
              ? "You could not leave this conversation."
              : "That person could not be removed.",
          ),
        ),
      )
      .finally(() => mark(setRemoving, userId, false));
  };

  const askToTakeOut = (userId: string, name: string, leaving: boolean) =>
    Alert.alert(
      leaving ? "Leave this conversation?" : `Remove ${name}?`,
      leaving
        ? "You won't see it or anything said in it any more, unless somebody adds you again."
        : "They won't see this conversation or anything said in it any more.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: leaving ? "Leave" : "Remove",
          style: "destructive",
          onPress: () => takeOut(userId, leaving),
        },
      ],
    );

  const takeBotOut = (botId: string) => {
    setFailure(undefined);
    setAdded("");
    setBotBusy(botId);
    removeBot(channelId, botId)
      .catch((error: unknown) =>
        setFailure(failureOf(error, "That Bot could not be taken out.")),
      )
      .finally(() => setBotBusy(""));
  };

  return (
    <ScrollScreen
      refreshing={members.pending && Boolean(members.data)}
      onRefresh={() => void members.refresh()}
    >
      <View className="gap-2">
        <SheetTitle title={PEOPLE_TITLE} />
        <Text tone="muted" className="px-1 text-sm">
          {PEOPLE_DESCRIPTION}
        </Text>
      </View>
      <Notice
        message={
          failure
            ? sharedFailureSaid(failure.code, failure.message)
            : members.error
        }
      />
      {people.length || inBots.length ? (
        <Rows>
          {[
            ...people.map((person) => {
              const self = person.userId === me;
              const joining = adding.has(person.userId);
              const action = personAction(person, people, { me, joining });
              const name = personName(person);
              return (
                <Row
                  key={`person:${person.userId}`}
                  leading={<PersonAvatar name={name} size={LEAD} />}
                  title={self ? "You" : name}
                  description={
                    joining
                      ? "Adding…"
                      : person.creator
                        ? "Started this conversation"
                        : person.email
                  }
                  trailing={
                    action ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        accessibilityLabel={
                          action === "Leave"
                            ? "Leave this conversation"
                            : `Remove ${person.email}`
                        }
                        isDisabled={removing.has(person.userId)}
                        onPress={() =>
                          askToTakeOut(person.userId, name, action === "Leave")
                        }
                      >
                        {action}
                      </Button>
                    ) : undefined
                  }
                />
              );
            }),
            ...inBots.map((bot) => (
              <Row
                key={`bot:${bot.id}`}
                leading={
                  <BotOrb
                    seed={seedOf(bot.id)}
                    finish={finishOf(bot.id)}
                    name={bot.name}
                    size={LEAD}
                  />
                }
                title={bot.name}
                description="Bot"
                trailing={
                  offered &&
                  mayRemoveBot(bot.id, {
                    botsInIt: inBots.length,
                    iCreated,
                    mine: myOwn,
                  }) ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      accessibilityLabel={`Remove ${bot.name}`}
                      isDisabled={Boolean(botBusy)}
                      onPress={() => takeBotOut(bot.id)}
                    >
                      Remove
                    </Button>
                  ) : undefined
                }
              />
            )),
          ]}
        </Rows>
      ) : null}
      {offered ? (
        <View className="gap-2">
          {/*
            Somebody is added from the organization's own members, found as they are typed: nobody outside it can be
            found or added here.
          */}
          <SearchField
            value={typed}
            onChangeText={setTyped}
            placeholder={ADD_PLACEHOLDER}
          />
          {added ? (
            <Text
              variant="caption"
              tone="muted"
              accessibilityLiveRegion="polite"
              className="px-1"
            >
              {added}
            </Text>
          ) : null}
          <Notice message={found.error} />
          {found.people.length ? (
            <Section title="People">
              <Rows>
                {found.people.map((person) => {
                  const why = addUnavailable(person, inIt, adding);
                  const name = personName(person);
                  return (
                    <Row
                      key={person.id}
                      leading={<PersonAvatar name={name} size={LEAD} />}
                      title={
                        person.deactivated ? `${name} · ${DEACTIVATED}` : name
                      }
                      description={
                        why ?? (person.name ? person.email : undefined)
                      }
                      chevron={false}
                      accessibilityLabel={[
                        name,
                        person.name ? person.email : null,
                        person.deactivated ? DEACTIVATED.toLowerCase() : null,
                        why?.toLowerCase() ?? null,
                      ]
                        .filter(Boolean)
                        .join(", ")}
                      onPress={why ? undefined : () => add(person)}
                    />
                  );
                })}
              </Rows>
            </Section>
          ) : null}
          {invitable.length ? (
            <Section title="Bots">
              <Rows>
                {invitable.map((bot) => (
                  <Row
                    key={bot.id}
                    leading={
                      <BotOrb
                        seed={bot.avatarSeed ?? null}
                        finish={bot.finish}
                        name={bot.name}
                        size={LEAD}
                      />
                    }
                    title={bot.name}
                    description={
                      bot.endpoint
                        ? `Everyone here will be able to ask ${bot.name}. It's connected from outside OpenBot, so what is said to it here is sent there too.`
                        : `Everyone here will be able to ask ${bot.name}.`
                    }
                    chevron={false}
                    accessibilityLabel={`Add ${bot.name}`}
                    onPress={botBusy ? undefined : () => bringIn(bot)}
                  />
                ))}
              </Rows>
            </Section>
          ) : null}
          {typed.trim() &&
          !found.searching &&
          !found.people.length &&
          !invitable.length ? (
            <Text tone="muted" className="px-1 text-sm">
              No matches
            </Text>
          ) : null}
        </View>
      ) : null}
    </ScrollScreen>
  );
}
