import { router, Stack, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { authClient } from "../src/auth";
import {
  BotOrb,
  EmptyState,
  Icon,
  ListHeading,
  Notice,
  PersonAvatar,
  RecipientChip,
  Screen,
  ScreenList,
  SearchField,
  SheetTitle,
  Text,
} from "../src/components";
import {
  IconChevronRight,
  IconCircle,
  IconCircleCheckFilled,
  IconRobot,
  IconUsersGroup,
} from "../src/icons";
import { mainChatsOffered } from "../src/main-chat/api";
import { newSubthreadHref } from "../src/main-chat/new-subthread";
import { openConversationWith, openMade } from "../src/open-conversation";
import { queries } from "../src/queries";
import { redesignOffer } from "../src/redesign";
import { useSharedOffered } from "../src/shared-conversation/offered";
import {
  failureOf,
  membersQuery,
  startShared,
} from "../src/shared-conversation/people";
import {
  morePeople,
  personName,
  SHARED_NOTE,
  type StartPlan,
  startedFromLine,
  startedFromOf,
  startLabel,
  startPlan,
  type ToBot,
  type ToPerson,
  toUnavailable,
  withPerson,
} from "../src/shared-conversation/people-rules";
import { usePeopleSearch } from "../src/shared-conversation/use-people-search";
import { sharedFailureSaid } from "../src/shared-conversation/words";
import { useLoad } from "../src/use-load";
import { usePickableBots } from "../src/use-pickable-bots";

/**
 * New conversation: tap a Bot to talk to it. "New group" turns the list into a choice of two or more
 * Bots, who all read what is sent and answer on one transcript, as the web app's group conversation.
 *
 * Where the person is offered shared conversations, the choice takes people too, found by the organization's own
 * search, as the web app's To: does: with a person in it, Start makes a shared conversation, which needs a Bot in To:.
 * Opened with `from` (a group's details, or a one-Bot chat's Add people), To: starts with that conversation's people and
 * the Bots of its the person can use; it stays as it is and nothing said there is copied, as Microsoft Teams and
 * ChatGPT start a new group chat from one. Nobody offered them sees the sheet as it has always been.
 */
export default function NewConversation() {
  const { from, subthread } = useLocalSearchParams<{
    from?: string;
    /** "1" where it was opened as New subthread (src/main-chat/new-subthread.ts). */
    subthread?: string;
  }>();
  const { data: session } = authClient.useSession();
  const me = session?.user.id;
  const insets = useSafeAreaInsets();
  const bots = useLoad(queries.bots(), Boolean(session));
  const offered = useSharedOffered(Boolean(session));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [grouping, setGrouping] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  // People in To:, only where shared conversations are offered.
  const [people, setPeople] = useState<ToPerson[]>([]);
  const [typed, setTyped] = useState("");
  const deployment = useLoad(queries.deployment(), Boolean(session));
  // Every Bot picker's Bots (../src/use-pickable-bots.ts): none hidden, not the coordinator's in the new design, in the
  // person's own order, as the Bots tab lists them.
  const pickable = usePickableBots(
    bots.data,
    redesignOffer(deployment.data),
    Boolean(session),
  );
  const listed = pickable ?? [];
  const choosing = offered && grouping;
  const found = usePeopleSearch(typed, {
    enabled: choosing && morePeople(people),
    beforeTyping: true,
  });

  // STARTED FROM ANOTHER CONVERSATION: its people and its Bots the person can use, put in To: once.
  const fromId = offered && from ? from : "";
  const source = useLoad(queries.conversation(fromId), Boolean(fromId));
  const sourceIsGroup = Boolean(
    source.data &&
      (source.data.conversation.shared === true ||
        source.data.conversation.botIds.length > 1),
  );
  const sourceMembers = useLoad(
    membersQuery(fromId),
    Boolean(fromId) && sourceIsGroup,
  );
  const startedFrom =
    fromId && source.data && bots.data && (!sourceIsGroup || sourceMembers.data)
      ? startedFromOf(
          source.data.conversation,
          sourceMembers.data,
          bots.data,
          me,
        )
      : undefined;
  const prefilled = useRef(false);
  useEffect(() => {
    if (!startedFrom || prefilled.current) return;
    prefilled.current = true;
    setGrouping(true);
    setPicked(startedFrom.bots.map((bot) => bot.id));
    setPeople(startedFrom.people);
  }, [startedFrom]);

  const toBots: ToBot[] = picked.map((id) => {
    const bot = bots.data?.find((one) => one.id === id);
    return {
      id,
      name: bot?.name ?? "Bot",
      seed: bot?.avatarSeed ?? null,
      finish: bot?.finish,
    };
  });
  const plan: StartPlan | undefined = choosing
    ? startPlan({
        bots: toBots,
        people,
        offered,
        ...(fromId ? { startedFrom: fromId } : {}),
      })
    : undefined;
  const needle = typed.trim().toLowerCase();
  const shown = choosing
    ? listed.filter((bot) => bot.name.toLowerCase().includes(needle))
    : listed;
  const inTo = new Set(people.map((person) => person.email.toLowerCase()));
  const offeredPeople = found.people.filter((person) => person.id !== me);

  function start(botIds: string[]) {
    // Opened as New subthread: one Bot picked opens a blank subthread with it, made on its first send.
    const only = botIds.length === 1 ? botIds[0] : undefined;
    if (subthread === "1" && only && mainChatsOffered()) {
      router.dismiss();
      router.push(newSubthreadHref(only));
      return;
    }
    setBusy(true);
    setError("");
    openConversationWith(botIds.length === 1 ? (botIds[0] ?? "") : botIds, true)
      .catch((failure: unknown) =>
        setError(
          failure instanceof Error
            ? failure.message
            : "Couldn't start the chat. Try again.",
        ),
      )
      .finally(() => setBusy(false));
  }
  function startPicked() {
    if (!plan) return start(picked);
    if (plan.kind === "one") return start([plan.botId]);
    if (plan.kind === "group") return start(plan.botIds);
    if (plan.kind !== "shared") return;
    setBusy(true);
    setError("");
    const { body } = plan;
    startShared(body)
      .then((channelId) =>
        openMade(channelId, body.botIds[0] ?? "", true, !fromId),
      )
      .catch((failure: unknown) => {
        const said = failureOf(
          failure,
          "Couldn't start the shared conversation. Try again.",
        );
        setError(sharedFailureSaid(said.code, said.message));
      })
      .finally(() => setBusy(false));
  }
  const toggle = (id: string) =>
    setPicked((now) =>
      now.includes(id) ? now.filter((item) => item !== id) : [...now, id],
    );
  const togglePerson = (person: ToPerson) =>
    setPeople((now) =>
      now.some((one) => one.email.toLowerCase() === person.email.toLowerCase())
        ? now.filter(
            (one) => one.email.toLowerCase() !== person.email.toLowerCase(),
          )
        : withPerson(now, person),
    );
  const groupLabel = grouping
    ? "Talk to one Bot"
    : offered
      ? "New group or shared conversation"
      : "New group";
  return (
    <Screen>
      {subthread === "1" ? (
        <Stack.Screen options={{ title: "New subthread" }} />
      ) : null}
      <ScreenList
        className="flex-1"
        data={shown}
        keyExtractor={(bot) => bot.id}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="pb-4"
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          <View className="gap-2 pb-2">
            <View className="px-4">
              <SheetTitle title="New chat" />
              <Notice message={error || bots.error || source.error} />
            </View>
            {listed.length > 1 || (offered && listed.length > 0) ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: grouping }}
                accessibilityLabel={groupLabel}
                onPress={() => {
                  setGrouping((now) => !now);
                  setPicked([]);
                  setPeople([]);
                  setTyped("");
                }}
                className="flex-row items-center gap-3 px-4 py-3 active:bg-fill"
              >
                <View className="size-9 items-center justify-center rounded-full bg-fill">
                  <Icon icon={IconUsersGroup} size={18} />
                </View>
                <View className="flex-1">
                  <Text variant="label">{groupLabel}</Text>
                  <Text variant="caption" tone="muted">
                    {grouping
                      ? offered
                        ? "Pick Bots and people, then start"
                        : "Pick two or more Bots, then start"
                      : offered
                        ? "Several Bots, or people and Bots, in one chat"
                        : "Several Bots in one chat"}
                  </Text>
                </View>
                {grouping ? null : (
                  <Icon
                    icon={IconChevronRight}
                    size={16}
                    color="accent-muted"
                  />
                )}
              </Pressable>
            ) : null}
            {choosing ? (
              <ChoosingHeader
                toBots={toBots}
                people={people}
                busy={busy}
                startedLine={startedFrom ? startedFromLine(startedFrom) : ""}
                shared={people.length > 0}
                typed={typed}
                onType={setTyped}
                onRemoveBot={toggle}
                onRemovePerson={togglePerson}
              />
            ) : null}
            {choosing && offeredPeople.length > 0 ? (
              <View>
                <ListHeading>People</ListHeading>
                {offeredPeople.map((person) => {
                  const name = personName(person);
                  const why = toUnavailable(person);
                  const chosen = inTo.has(person.email.toLowerCase());
                  return (
                    <Pressable
                      key={person.id}
                      accessibilityRole="checkbox"
                      accessibilityState={{
                        checked: chosen,
                        disabled: Boolean(why) || busy,
                      }}
                      accessibilityLabel={[
                        name,
                        person.name ? person.email : null,
                        why?.toLowerCase() ?? null,
                      ]
                        .filter(Boolean)
                        .join(", ")}
                      disabled={Boolean(why) || busy}
                      onPress={() =>
                        togglePerson({ email: person.email, name: person.name })
                      }
                      className="flex-row items-center gap-3 px-4 py-3 active:bg-fill"
                    >
                      <PersonAvatar name={name} size={36} />
                      <View className="flex-1">
                        <Text
                          variant="label"
                          tone={why ? "muted" : "default"}
                          numberOfLines={1}
                        >
                          {name}
                        </Text>
                        {why || person.name ? (
                          <Text
                            variant="caption"
                            tone="muted"
                            numberOfLines={1}
                          >
                            {why ?? person.email}
                          </Text>
                        ) : null}
                      </View>
                      {why ? null : (
                        <Icon
                          icon={chosen ? IconCircleCheckFilled : IconCircle}
                          size={22}
                          color={chosen ? "accent-foreground" : "accent-muted"}
                        />
                      )}
                    </Pressable>
                  );
                })}
              </View>
            ) : null}
            {choosing && found.error ? (
              <View className="px-4">
                <Notice message={found.error} />
              </View>
            ) : null}
            {choosing && shown.length > 0 ? (
              <ListHeading>Bots</ListHeading>
            ) : null}
          </View>
        }
        renderItem={({ item: bot }) => {
          const chosen = picked.includes(bot.id);
          return (
            <Pressable
              accessibilityRole={grouping ? "checkbox" : "button"}
              accessibilityState={grouping ? { checked: chosen } : undefined}
              accessibilityLabel={grouping ? bot.name : `Talk to ${bot.name}`}
              disabled={busy}
              onPress={() => (grouping ? toggle(bot.id) : start([bot.id]))}
              className="flex-row items-center gap-3 px-4 py-3 active:bg-fill"
            >
              <BotOrb
                seed={bot.avatarSeed ?? null}
                finish={bot.finish}
                name={bot.name}
                size={36}
              />
              <View className="flex-1">
                <Text variant="label">{bot.name}</Text>
                {bot.title ? (
                  <Text variant="caption" tone="muted" numberOfLines={1}>
                    {bot.title}
                  </Text>
                ) : null}
              </View>
              {grouping ? (
                <Icon
                  icon={chosen ? IconCircleCheckFilled : IconCircle}
                  size={22}
                  color={chosen ? "accent-foreground" : "accent-muted"}
                />
              ) : null}
            </Pressable>
          );
        }}
        ListEmptyComponent={
          pickable && !choosing ? (
            <EmptyState
              icon={IconRobot}
              title="No Bots yet"
              description="Create a Bot in OpenBot on your computer, then talk to it here."
            />
          ) : undefined
        }
      />
      {grouping ? (
        <View
          className="border-t border-border bg-background px-4 pt-3"
          style={{ paddingBottom: Math.max(insets.bottom, 12) }}
        >
          {plan ? (
            <Button
              isDisabled={
                busy ||
                !(
                  plan.kind === "one" ||
                  plan.kind === "group" ||
                  plan.kind === "shared"
                )
              }
              onPress={startPicked}
            >
              {startLabel(plan, { bots: toBots })}
            </Button>
          ) : (
            <Button
              isDisabled={picked.length < 2 || busy}
              onPress={() => start(picked)}
            >
              {picked.length < 2
                ? "Pick two or more Bots"
                : `Start group with ${picked.length} Bots`}
            </Button>
          )}
        </View>
      ) : null}
    </Screen>
  );
}

/**
 * Over the choice, where shared conversations are offered: who is in To: (Bots first, in the order picked, then
 * people), where it was started from, what a shared conversation means for its Bots, and the one field that finds Bots
 * by name and people by the organization's search.
 */
function ChoosingHeader({
  toBots,
  people,
  busy,
  startedLine,
  shared,
  typed,
  onType,
  onRemoveBot,
  onRemovePerson,
}: {
  toBots: readonly ToBot[];
  people: readonly ToPerson[];
  busy: boolean;
  startedLine: string;
  shared: boolean;
  typed: string;
  onType: (text: string) => void;
  onRemoveBot: (id: string) => void;
  onRemovePerson: (person: ToPerson) => void;
}) {
  const any = toBots.length + people.length > 0;
  return (
    <View className="gap-3 px-4">
      {any ? (
        <View
          accessibilityLabel="To:"
          className="flex-row flex-wrap items-center gap-1.5"
        >
          <Text tone="muted" className="mr-1 text-sm">
            To:
          </Text>
          {toBots.map((bot) => (
            <RecipientChip
              key={`bot:${bot.id}`}
              leading={
                <BotOrb
                  seed={bot.seed}
                  finish={bot.finish}
                  name={bot.name}
                  size={20}
                />
              }
              name={bot.name}
              disabled={busy}
              onRemove={() => onRemoveBot(bot.id)}
            />
          ))}
          {people.map((person) => (
            <RecipientChip
              key={`person:${person.email.toLowerCase()}`}
              leading={<PersonAvatar name={personName(person)} size={20} />}
              name={personName(person)}
              disabled={busy}
              onRemove={() => onRemovePerson(person)}
            />
          ))}
        </View>
      ) : null}
      {startedLine ? (
        <Text variant="caption" tone="muted">
          {startedLine}
        </Text>
      ) : null}
      {shared ? (
        <Text variant="caption" tone="muted">
          {SHARED_NOTE}
        </Text>
      ) : null}
      <SearchField
        value={typed}
        onChangeText={onType}
        placeholder={
          any ? "Add another Bot or person" : "Choose Bots and people"
        }
      />
    </View>
  );
}
