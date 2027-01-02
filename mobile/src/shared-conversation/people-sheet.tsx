/**
 * The People sheet of a shared conversation in the new design, opened from its header: the handoff's people panel,
 * on the phone.
 *
 * - A line saying everyone here sees the whole conversation, then People (the reader first, as "You") and Bots.
 * - A person is a circle; a Bot its orb in its finish. Under a name: Owner, or that they haven't signed in yet (S6's
 *   pending people).
 * - Leave on the reader's own row, in the alert colour; Remove (an X) on everyone else's, for the owner. Make owner
 *   beside it, for the owner, on anybody else who has signed in and can post: once the server has handed it over, the
 *   new owner is marked and the one before loses Remove and Make owner and gains Leave. A Bot comes out by the
 *   conversation's owner or its own while another stays. Every one of them asks first.
 * - "Add someone" and "Add a Bot" open a searchable multi-select with a count and one Add; Back cancels it.
 * - Tapping a Bot starts a message to it in the conversation ("Mention in conversation").
 * - Taken out while it is open, it says so in place at once (./access.ts).
 *
 * The design's values, phone: rows at least 50 tall, 10px between face and words, 5px 6px 5px 10px in, a hairline
 * between; names 15px at 555, lines under them 13px muted; the copy 16px muted at 1.65; section names 13px at 530
 * muted, 24px above and 5px below (9px above the first); icon buttons 44px with 19px glyphs.
 */
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { type ReactNode, useEffect, useState } from "react";
import { Alert, Pressable, View } from "react-native";
import type { Bot, OrganizationMember } from "../api/generated/model";
import type { FinishedBot } from "../bot-finish";
import {
  AccessLost,
  Icon,
  Notice,
  PrimaryButton,
  ScrollScreen,
  SearchField,
  SheetTitle,
  Text,
} from "../components";
import {
  IconCheck,
  IconCircle,
  IconPlus,
  IconUserPlus,
  IconX,
  type TablerIcon,
} from "../icons";
import { queries } from "../queries";
import { PEOPLE_IN_GROUP } from "../shared-copy/people-actions";
import { pressSaid } from "../unsent";
import { useLoad } from "../use-load";
import { usePickableBots } from "../use-pickable-bots";
import { useRedesign } from "../use-redesign";
import { markLost, onLost, refusedAsGone, wasLost } from "./access";
import { BotFace, PersonFace } from "./faces";
import { askToMention } from "./mention-request";
import { useSharedOffered } from "./offered";
import {
  addBot,
  addPerson,
  failureOf,
  membersQuery,
  removeBot,
  removePerson,
  setOwner,
} from "./people";
import {
  addUnavailable,
  type BotInIt,
  botsOf,
  botsToInvite,
  iStarted,
  mayRemoveBot,
  memberKeys,
  peopleOf,
  personName,
} from "./people-rules";
import {
  ADD,
  ADD_A_BOT,
  ADD_A_BOT_COPY,
  ADD_SOMEONE,
  ADD_SOMEONE_COPY,
  BOTS_SECTION,
  type Confirmation,
  conversationCalled,
  leaveConfirmation,
  MAKE_OWNER,
  MENTION_IN_CONVERSATION,
  makeOwnerConfirmation,
  OWNER_NOT_CHANGED,
  ownerNowSaid,
  PEOPLE_COPY,
  PEOPLE_SECTION,
  personRows,
  removeBotConfirmation,
  removePersonConfirmation,
  selectedCount,
} from "./people-words";
import { usePeopleSearch } from "./use-people-search";
import { sharedFailureSaid } from "./words";

/**
 * Ask first, as the design's dialogs do: Cancel, and the action, in the alert colour where it takes somebody out or
 * the person leaves (Make owner takes nobody out, so it is drawn plain, as the web app's is).
 */
function confirm(asked: Confirmation, then: () => void, destructive = true) {
  Alert.alert(asked.title, asked.body, [
    { text: "Cancel", style: "cancel" },
    {
      text: asked.action,
      style: destructive ? "destructive" : "default",
      onPress: then,
    },
  ]);
}

/** Make owner: the design's bordered action (people.css `.people-act`, phone): 14px at 510, muted, 44 tall. */
function MakeOwnerButton({
  name,
  busy,
  onPress,
}: {
  name: string;
  busy: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${MAKE_OWNER}: ${name}`}
      accessibilityState={{ disabled: busy }}
      disabled={busy}
      onPress={onPress}
      className="items-center justify-center rounded-[3px] border border-border active:bg-fill"
      style={{
        minHeight: 44,
        minWidth: 44,
        paddingHorizontal: 11,
        opacity: busy ? 0.5 : 1,
      }}
    >
      <Text className="font-medium text-muted" style={{ fontSize: 14 }}>
        {MAKE_OWNER}
      </Text>
    </Pressable>
  );
}

/** A section's name: 13px at 530, muted. */
function SectionName({ title, first }: { title: string; first?: boolean }) {
  return (
    <Text
      accessibilityRole="header"
      className="font-medium text-muted"
      style={{
        fontSize: 13,
        marginTop: first ? 9 : 24,
        marginBottom: 5,
        paddingLeft: 2,
      }}
    >
      {title}
    </Text>
  );
}

/** A square 44px button with a 19px glyph. */
function GlyphButton({
  icon,
  label,
  onPress,
  disabled,
}: {
  icon: TablerIcon;
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      className="items-center justify-center rounded-full active:bg-fill"
      style={{ width: 44, height: 44, opacity: disabled ? 0.5 : 1 }}
    >
      <Icon icon={icon} size={19} color="accent-muted" />
    </Pressable>
  );
}

/** One member's row: face, name, the line under it, and what it offers. */
export function MemberRow({
  face,
  title,
  line,
  trailing,
  onPress,
  first,
  accessibilityLabel,
}: {
  face: ReactNode;
  title: string;
  line?: string;
  trailing?: ReactNode;
  onPress?: () => void;
  first: boolean;
  accessibilityLabel?: string;
}) {
  const words = (
    <View className="min-w-0 flex-1 flex-row items-center" style={{ gap: 10 }}>
      {face}
      <View className="min-w-0 flex-1">
        <Text className="font-medium" style={{ fontSize: 15, lineHeight: 20 }}>
          {title}
        </Text>
        {line ? (
          <Text className="text-muted" style={{ fontSize: 13, lineHeight: 18 }}>
            {line}
          </Text>
        ) : null}
      </View>
    </View>
  );
  return (
    <View
      className={
        first
          ? "flex-row items-center"
          : "flex-row items-center border-border border-t"
      }
      style={{
        minHeight: 50,
        gap: 10,
        paddingTop: 5,
        paddingBottom: 5,
        paddingRight: 6,
        paddingLeft: 10,
      }}
    >
      {onPress ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel ?? title}
          accessibilityHint={line}
          onPress={onPress}
          className="min-w-0 flex-1 active:opacity-60"
          style={{ minHeight: 44, justifyContent: "center" }}
        >
          {words}
        </Pressable>
      ) : (
        words
      )}
      {trailing}
    </View>
  );
}

/** "Add someone", "Add a Bot": a glyph, then the words. */
function AddRow({
  icon,
  title,
  onPress,
}: {
  icon: TablerIcon;
  title: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className="flex-row items-center rounded-[3px] active:bg-fill"
      style={{ gap: 14, paddingVertical: 11, paddingRight: 6, paddingLeft: 10 }}
    >
      <Icon icon={icon} size={19} color="accent-muted" />
      <Text style={{ fontSize: 15, lineHeight: 21 }}>{title}</Text>
    </Pressable>
  );
}

type SheetBot = FinishedBot & { name: string };

/**
 * A Bot from the reader's list, or as the member list names and draws it: a Bot somebody else brought in is drawn in
 * its own finish, from the reader's own record whole or the members list's whole, never a mix.
 */
function botOf(member: BotInIt, mine: readonly Bot[]): SheetBot {
  const held = mine.find((bot) => bot.id === member.id);
  const look = held ?? member;
  return {
    id: member.id,
    name: held?.name || member.name || "Bot",
    avatarSeed: look.avatarSeed ?? null,
    finish: look.finish ?? null,
  };
}

type Adding = { kind: "people" | "bots"; picked: ReadonlySet<string> };

export function RedesignedPeople({
  channelId,
  me,
}: {
  channelId: string;
  me: string | undefined;
}) {
  const signedIn = Boolean(me && channelId);
  const offered = useSharedOffered(signedIn);
  const members = useQuery({ ...membersQuery(channelId), enabled: signedIn });
  const conversation = useLoad(queries.conversation(channelId), signedIn);
  const bots = useLoad(queries.bots(), signedIn);
  // The Bots Add Bots offers: every picker's (../use-pickable-bots.ts), in the person's own order, none hidden.
  const pickable = usePickableBots(bots.data, useRedesign(signedIn), signedIn);
  const [told, setTold] = useState(() => wasLost(channelId));
  useEffect(() => onLost(channelId, () => setTold(true)), [channelId]);
  const [failure, setFailure] = useState<{ code?: string; message: string }>();
  // What was last done, for the line under the list and a screen reader: the web app's.
  const [said, setSaid] = useState<string>();
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState<Adding | null>(null);
  const [typed, setTyped] = useState("");
  const found = usePeopleSearch(typed, {
    enabled: signedIn && offered && adding?.kind === "people",
    beforeTyping: true,
  });

  // Taken out while it is open: the socket said so, or its people were refused as not found.
  const gone = told || refusedAsGone(members.error);
  useEffect(() => {
    if (refusedAsGone(members.error)) markLost(channelId);
  }, [members.error, channelId]);
  if (gone)
    return (
      <ScrollScreen>
        <AccessLost onBack={() => router.dismissTo("/")} />
      </ScrollScreen>
    );

  const list = members.data ?? [];
  const people = peopleOf(list);
  const inBots = botsOf(list);
  const mine = bots.data ?? [];
  const iCreated = iStarted(people, me);
  const myOwn = new Set(mine.filter((bot) => bot.mine).map((bot) => bot.id));
  const title = conversationCalled(
    conversation.data?.conversation.name,
    people.filter((person) => person.userId !== me).map(personName),
  );

  const mark = (id: string, on: boolean) =>
    setBusy((now) => {
      const next = new Set(now);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const failed = (fallback: string) => (error: unknown) =>
    setFailure(failureOf(error, fallback));

  const leave = () =>
    confirm(leaveConfirmation(title), () => {
      if (!me) return;
      setFailure(undefined);
      mark(me, true);
      removePerson(channelId, me)
        .then(() => router.dismissTo("/"))
        .catch(failed("You could not leave this conversation."))
        .finally(() => mark(me, false));
    });
  const remove = (userId: string, name: string) =>
    confirm(removePersonConfirmation(name), () => {
      setFailure(undefined);
      mark(userId, true);
      removePerson(channelId, userId)
        .catch(failed("That person could not be removed."))
        .finally(() => mark(userId, false));
    });
  const makeOwner = (userId: string, name: string) =>
    confirm(
      makeOwnerConfirmation(name),
      () => {
        setFailure(undefined);
        setSaid(undefined);
        mark(userId, true);
        setOwner(channelId, userId)
          .then(() => setSaid(ownerNowSaid(name)))
          .catch(failed(OWNER_NOT_CHANGED))
          .finally(() => mark(userId, false));
      },
      false,
    );
  const removeOneBot = (bot: SheetBot) =>
    confirm(removeBotConfirmation(bot.name), () => {
      setFailure(undefined);
      mark(bot.id, true);
      removeBot(channelId, bot.id)
        .catch(failed("That Bot could not be taken out."))
        .finally(() => mark(bot.id, false));
    });
  const mention = (pick: {
    kind: "bot" | "person";
    id: string;
    name: string;
  }) => {
    askToMention(channelId, pick);
    router.back();
  };

  if (adding) {
    const inIt = memberKeys(people);
    const choices =
      adding.kind === "people"
        ? found.people.map((person) => ({
            id: person.id,
            title: personName(person),
            line: person.name ? person.email : undefined,
            why: addUnavailable(person, inIt, busy),
            face: <PersonFace name={personName(person)} size={25} />,
            person,
          }))
        : botsToInvite(pickable ?? [], inBots, typed).map((bot) => ({
            id: bot.id,
            title: bot.name,
            line: bot.endpoint
              ? "It's connected from outside OpenBot, so what is said to it here is sent there too."
              : undefined,
            why: null,
            face: <BotFace bot={bot} size={24} />,
            person: undefined as OrganizationMember | undefined,
          }));
    const toggle = (id: string) =>
      setAdding((now) => {
        if (!now) return now;
        const picked = new Set(now.picked);
        if (picked.has(id)) picked.delete(id);
        else picked.add(id);
        return { ...now, picked };
      });
    const submit = () => {
      const picked = choices.filter((one) => adding.picked.has(one.id));
      setAdding(null);
      setTyped("");
      setFailure(undefined);
      for (const one of picked) {
        mark(one.id, true);
        const write = one.person
          ? addPerson(channelId, {
              userId: one.person.id,
              email: one.person.email,
              name: one.person.name,
            })
          : addBot(channelId, one.id);
        write
          .catch(
            failed(
              one.person
                ? "That person could not be added."
                : "That Bot could not be added.",
            ),
          )
          .finally(() => mark(one.id, false));
      }
    };
    return (
      <ScrollScreen>
        <AddPicker
          title={adding.kind === "people" ? ADD_SOMEONE : ADD_A_BOT}
          copy={adding.kind === "people" ? ADD_SOMEONE_COPY : ADD_A_BOT_COPY}
          typed={typed}
          onType={setTyped}
          error={found.error}
          choices={choices}
          picked={adding.picked}
          onToggle={toggle}
          onCancel={() => {
            setAdding(null);
            setTyped("");
          }}
          onAdd={submit}
        />
      </ScrollScreen>
    );
  }

  return (
    <ScrollScreen>
      <PeopleSheetView
        said={said}
        failure={
          failure
            ? sharedFailureSaid(failure.code, failure.message)
            : members.error
              ? pressSaid(
                  members.error,
                  "Couldn't load the people here. Try again in a moment.",
                )
              : undefined
        }
        people={personRows(list, { me, busy, offered }).map(
          ({
            person,
            title: name,
            self,
            status,
            line,
            action,
            makeOwner: handOver,
          }) => {
            return {
              id: person.userId,
              title: name,
              face: personName(person),
              line,
              action,
              busy: busy.has(person.userId),
              onMakeOwner: handOver
                ? () => makeOwner(person.userId, personName(person))
                : undefined,
              onAction:
                action === "Leave"
                  ? leave
                  : action === "Remove"
                    ? () => remove(person.userId, personName(person))
                    : undefined,
              onPress:
                self || status === "pending"
                  ? undefined
                  : () =>
                      mention({
                        kind: "person",
                        id: person.userId,
                        name: personName(person),
                      }),
            };
          },
        )}
        bots={inBots.map((member) => {
          const bot = botOf(member, mine);
          const removable =
            offered &&
            mayRemoveBot(bot.id, {
              botsInIt: inBots.length,
              iCreated,
              mine: myOwn,
            });
          return {
            bot,
            busy: busy.has(bot.id),
            onRemove: removable ? () => removeOneBot(bot) : undefined,
            onPress: () => mention({ kind: "bot", id: bot.id, name: bot.name }),
          };
        })}
        onAddSomeone={
          offered
            ? () => setAdding({ kind: "people", picked: new Set() })
            : undefined
        }
        onAddBot={
          offered && botsToInvite(pickable ?? [], inBots, "").length
            ? () => setAdding({ kind: "bots", picked: new Set() })
            : undefined
        }
      />
    </ScrollScreen>
  );
}

export type SheetPerson = {
  id: string;
  title: string;
  /** Whose initials the circle shows. */
  face: string;
  line?: string;
  action: "Leave" | "Remove" | null;
  busy: boolean;
  onAction?: () => void;
  /** Make owner: offered to the owner on the row of anybody else in it who can own it. */
  onMakeOwner?: () => void;
  onPress?: () => void;
};
export type SheetBotRow = {
  bot: SheetBot;
  busy: boolean;
  onRemove?: () => void;
  onPress: () => void;
};

/** The sheet as drawn: the gallery shows it with sample rows. */
export function PeopleSheetView({
  failure,
  said,
  people,
  bots,
  onAddSomeone,
  onAddBot,
}: {
  failure?: string;
  /** What was last done, under the list: "Grace is the owner now." */
  said?: string;
  people: readonly SheetPerson[];
  bots: readonly SheetBotRow[];
  onAddSomeone?: () => void;
  onAddBot?: () => void;
}) {
  return (
    <View className="gap-4">
      {/* The options menu's row that opens it says the same (chat-menu.ts): one wording. */}
      <SheetTitle title={PEOPLE_IN_GROUP} />
      <Text
        className="text-muted"
        style={{ fontSize: 16, lineHeight: 26, marginHorizontal: 10 }}
      >
        {PEOPLE_COPY}
      </Text>
      <Notice message={failure} />
      <View>
        <SectionName title={PEOPLE_SECTION} first />
        {people.map((person, index) => (
          <MemberRow
            key={person.id}
            first={index === 0}
            face={<PersonFace name={person.face} size={25} />}
            title={person.title}
            line={person.line}
            onPress={person.onPress}
            trailing={
              person.action === "Leave" ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Leave this conversation"
                  accessibilityState={{ disabled: person.busy }}
                  disabled={person.busy}
                  onPress={person.onAction}
                  className="items-center justify-center rounded-full px-3 active:bg-fill"
                  style={{ minHeight: 44, minWidth: 44 }}
                >
                  <Text
                    className="font-medium text-danger"
                    style={{ fontSize: 15 }}
                  >
                    Leave
                  </Text>
                </Pressable>
              ) : person.onMakeOwner ||
                (person.action === "Remove" && person.onAction) ? (
                <View className="flex-row items-center" style={{ gap: 4 }}>
                  {person.onMakeOwner ? (
                    <MakeOwnerButton
                      name={person.title}
                      busy={person.busy}
                      onPress={person.onMakeOwner}
                    />
                  ) : null}
                  {person.action === "Remove" && person.onAction ? (
                    <GlyphButton
                      icon={IconX}
                      label={`Remove ${person.title}`}
                      disabled={person.busy}
                      onPress={person.onAction}
                    />
                  ) : null}
                </View>
              ) : undefined
            }
          />
        ))}
        {said ? (
          <Text
            accessibilityLiveRegion="polite"
            className="text-muted"
            style={{
              fontSize: 13,
              lineHeight: 18,
              marginTop: 4,
              marginHorizontal: 10,
            }}
          >
            {said}
          </Text>
        ) : null}
        {onAddSomeone ? (
          <AddRow
            icon={IconUserPlus}
            title={ADD_SOMEONE}
            onPress={onAddSomeone}
          />
        ) : null}
        <SectionName title={BOTS_SECTION} />
        {bots.map((row, index) => (
          <MemberRow
            key={row.bot.id}
            first={index === 0}
            face={<BotFace bot={row.bot} size={24} />}
            title={row.bot.name}
            line={MENTION_IN_CONVERSATION}
            onPress={row.onPress}
            accessibilityLabel={`Mention ${row.bot.name}`}
            trailing={
              row.onRemove ? (
                <GlyphButton
                  icon={IconX}
                  label={`Remove ${row.bot.name}`}
                  disabled={row.busy}
                  onPress={row.onRemove}
                />
              ) : undefined
            }
          />
        ))}
        {onAddBot ? (
          <AddRow icon={IconPlus} title={ADD_A_BOT} onPress={onAddBot} />
        ) : null}
      </View>
    </View>
  );
}

export type AddChoice = {
  id: string;
  title: string;
  line?: string;
  /** Why it can't be picked, or null. */
  why: string | null;
  face: ReactNode;
};

/**
 * Add someone, or a Bot: search, tick as many as wanted, see how many, then Add. Cancel (or Back) adds nobody: the
 * handoff's "searchable multi-select sheet with a visible audience count, readable identities and a clear
 * confirmation".
 */
export function AddPicker({
  title,
  copy,
  typed,
  onType,
  error,
  choices,
  picked,
  onToggle,
  onCancel,
  onAdd,
}: {
  title: string;
  copy: string;
  typed: string;
  onType: (typed: string) => void;
  error?: string;
  choices: readonly AddChoice[];
  picked: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onCancel: () => void;
  onAdd: () => void;
}) {
  return (
    <View className="gap-4">
      <View className="gap-2">
        <Text accessibilityRole="header" variant="heading">
          {title}
        </Text>
        <Text className="text-muted" style={{ fontSize: 16, lineHeight: 26 }}>
          {copy}
        </Text>
      </View>
      <SearchField value={typed} onChangeText={onType} placeholder="Search" />
      <Notice message={error} />
      <View className="flex-row items-center justify-between">
        <Text className="font-medium text-muted" style={{ fontSize: 13 }}>
          {selectedCount(picked.size)}
        </Text>
      </View>
      <View>
        {choices.map((one, index) => {
          const on = picked.has(one.id);
          return (
            <Pressable
              key={one.id}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: on, disabled: Boolean(one.why) }}
              accessibilityLabel={[one.title, one.line, one.why]
                .filter(Boolean)
                .join(", ")}
              disabled={Boolean(one.why)}
              onPress={() => onToggle(one.id)}
              className={
                index === 0
                  ? "flex-row items-center"
                  : "flex-row items-center border-border border-t"
              }
              style={{
                minHeight: 50,
                gap: 10,
                paddingVertical: 5,
                paddingRight: 6,
                paddingLeft: 10,
                opacity: one.why ? 0.6 : 1,
              }}
            >
              {one.face}
              <View className="min-w-0 flex-1">
                <Text style={{ fontSize: 15, lineHeight: 20 }}>
                  {one.title}
                </Text>
                {one.why || one.line ? (
                  <Text
                    className="text-muted"
                    style={{ fontSize: 13, lineHeight: 18 }}
                  >
                    {one.why ?? one.line}
                  </Text>
                ) : null}
              </View>
              <Icon
                icon={on ? IconCheck : IconCircle}
                size={19}
                color={on ? "accent-foreground" : "accent-muted"}
              />
            </Pressable>
          );
        })}
      </View>
      <View className="flex-row justify-end gap-2">
        <Pressable
          accessibilityRole="button"
          onPress={onCancel}
          className="items-center justify-center rounded-full px-4 active:bg-fill"
          style={{ minHeight: 44 }}
        >
          <Text style={{ fontSize: 15 }}>Cancel</Text>
        </Pressable>
        <PrimaryButton onPress={onAdd} disabled={picked.size === 0}>
          {ADD}
        </PrimaryButton>
      </View>
    </View>
  );
}
