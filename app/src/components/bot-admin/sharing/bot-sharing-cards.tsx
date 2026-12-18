import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { useMutation } from "@tanstack/react-query";
import type * as React from "react";
import { useId } from "react";
import { IconMessages, IconSchool, IconSettings } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  type BotSharingInput,
  setBotSharingPrincipalMutationOptions,
  updateBotSharingMutationOptions,
} from "@/lib/bot-sharing/mutations";
import {
  type BotSharingState,
  type ConversationLevel,
  conversationLevelFor,
  learningFor,
  levelOf,
  type SharingAudienceMember,
} from "@/lib/bot-sharing/queries";
import { useViewerId } from "@/lib/bot-admin/use-viewer-id";
import { memberRowWords } from "@/lib/bot-admin/viewer-words";
import { failureSaid } from "@/lib/load-failure";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { LevelMenu, PrincipalAvatar } from "./parts";
import {
  CARD_SUMMARY,
  CONVERSATIONS_DESCRIPTION,
  CONVERSATIONS_TITLE,
  EVERYONE_LEVELS,
  EVERYONE_WITH_ACCESS,
  LEARNING_GROUPS,
  LEARNING_MODES,
  ONLY_SOME,
  PERSON_LEVELS,
  SETTINGS_PER_PERSON,
  SHARE_CONVERSATIONS,
  SHARE_LEARNING,
} from "./words";

type Kind = "conversations" | "learning";
type Principal = SharingAudienceMember["principal"];

/** Whether Share conversations is set any way but the default: everyone with access, Read. */
export function conversationsCustom(sharing: BotSharingState): boolean {
  return (
    sharing.conversationAudience === "some" ||
    levelOf(sharing.defaultConversationLevel) !== "read" ||
    sharing.principals.some((one) => one.conversationLevel !== null)
  );
}

/** Whether Share learning is set any way but the default: everyone teaches and benefits. */
export function learningCustom(sharing: BotSharingState): boolean {
  const { teaches, benefits } = sharing.defaultLearning;
  return (
    !teaches ||
    !benefits ||
    sharing.principals.some(
      (one) =>
        one.learning.teaches !== teaches || one.learning.benefits !== benefits,
    )
  );
}

/**
 * Bot Admin's two sharing cards, side by side: Share conversations and Share learning. Each is a
 * switch, and while on, a gear that opens its settings per person (Atai's design, the prototype's
 * sharing cards). Off by default; turning one off keeps what was set per person for next time.
 *
 * `audience` is who the Bot is shared with, the rows the per-person settings list. Drawn only for
 * someone the server answers `getBotSharing` for: the Bot's owner, a Bot admin of it, or an admin.
 */
export function BotSharingCards({
  botId,
  sharing,
  audience,
}: {
  botId: string;
  sharing: BotSharingState;
  audience: readonly SharingAudienceMember[];
}) {
  const update = useMutation(updateBotSharingMutationOptions(queryClient));
  const setFor = useMutation(
    setBotSharingPrincipalMutationOptions(queryClient),
  );
  const change = (next: BotSharingInput) =>
    update.mutate({ botId, change: next });
  const setPrincipal = (
    principal: Principal,
    next: Parameters<typeof setFor.mutate>[0]["change"],
  ) => setFor.mutate({ botId, principal, change: next });
  const failure = update.error ?? setFor.error;

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <SharingCard
          custom={conversationsCustom(sharing)}
          icon={<IconMessages />}
          kind="conversations"
          on={sharing.shareConversations}
          onToggle={(on) => change({ shareConversations: on })}
          pending={update.isPending}
        >
          <ConversationsSettings
            audience={audience}
            onChange={change}
            onPrincipal={(principal, level) =>
              setPrincipal(principal, { conversationLevel: level })
            }
            pending={update.isPending || setFor.isPending}
            sharing={sharing}
          />
        </SharingCard>
        <SharingCard
          custom={learningCustom(sharing)}
          icon={<IconSchool />}
          kind="learning"
          on={sharing.shareLearning}
          onToggle={(on) => change({ shareLearning: on })}
          pending={update.isPending}
        >
          <LearningSettings
            audience={audience}
            onChange={change}
            onPrincipal={(principal, learning) =>
              setPrincipal(principal, { learning })
            }
            pending={update.isPending || setFor.isPending}
            sharing={sharing}
          />
        </SharingCard>
      </div>
      {failure ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(failure)}
        </p>
      ) : null}
    </div>
  );
}

/** One card: its icon tile, title and line, a Custom pill, the gear while on, and its switch. */
function SharingCard({
  kind,
  icon,
  on,
  custom,
  pending,
  onToggle,
  children,
}: {
  kind: Kind;
  icon: React.ReactNode;
  on: boolean;
  custom: boolean;
  pending: boolean;
  onToggle: (on: boolean) => void;
  children: React.ReactNode;
}) {
  const title = kind === "conversations" ? SHARE_CONVERSATIONS : SHARE_LEARNING;
  const titleId = useId();
  return (
    <Card
      aria-labelledby={titleId}
      className="flex flex-row items-start gap-3 p-4"
      data-slot="sharing-card"
      data-state={on ? "on" : "off"}
      role="group"
    >
      <span
        aria-hidden="true"
        className={cn(
          "flex size-10 shrink-0 items-center justify-center rounded-lg transition-colors [&_svg]:size-5",
          on ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
        )}
      >
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-h-6 items-center gap-2">
          <span className="font-medium text-foreground text-sm" id={titleId}>
            {title}
          </span>
          {on && custom ? <Badge variant="muted">Custom</Badge> : null}
        </div>
        <p className="text-muted-foreground text-sm">{CARD_SUMMARY[kind]}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {on ? (
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  aria-label={SETTINGS_PER_PERSON[kind]}
                  size="icon-sm"
                  variant="ghost"
                />
              }
            >
              <IconSettings />
            </PopoverTrigger>
            <PopoverContent
              align="end"
              aria-label={SETTINGS_PER_PERSON[kind]}
              className="w-md gap-3 p-4"
            >
              {children}
              <div className="flex justify-end">
                <PopoverPrimitive.Close
                  render={<Button size="sm" variant="outline" />}
                >
                  Close
                </PopoverPrimitive.Close>
              </div>
            </PopoverContent>
          </Popover>
        ) : null}
        <Switch
          aria-label={title}
          checked={on}
          className="ml-1"
          disabled={pending}
          onCheckedChange={onToggle}
        />
      </div>
    </Card>
  );
}

/** Someone's row in a per-person list: their mark, their name and line, and what sits at the end. */
function MemberRow({
  member,
  children,
}: {
  member: SharingAudienceMember;
  children: React.ReactNode;
}) {
  const name = memberRowWords(member, useViewerId());
  return (
    <li className="flex min-h-9 items-center gap-2.5 py-1">
      <PrincipalAvatar member={member} />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-foreground text-sm">{name}</span>
        {member.detail ? (
          <span className="truncate text-muted-foreground text-xs">
            {member.detail}
          </span>
        ) : null}
      </span>
      {children}
    </li>
  );
}

function NobodyYet() {
  return (
    <p className="py-1 text-muted-foreground text-sm">
      This Bot isn’t shared with anyone yet.
    </p>
  );
}

/** The Conversations popover: everyone with access at one level, or only some, each at theirs. */
function ConversationsSettings({
  sharing,
  audience,
  pending,
  onChange,
  onPrincipal,
}: {
  sharing: BotSharingState;
  audience: readonly SharingAudienceMember[];
  pending: boolean;
  onChange: (change: BotSharingInput) => void;
  onPrincipal: (principal: Principal, level: ConversationLevel) => void;
}) {
  const mode = sharing.conversationAudience === "some" ? "some" : "everyone";
  const everyoneId = useId();
  const someId = useId();
  return (
    <>
      <PopoverHeader>
        <PopoverTitle>{CONVERSATIONS_TITLE}</PopoverTitle>
        <PopoverDescription>{CONVERSATIONS_DESCRIPTION}</PopoverDescription>
      </PopoverHeader>
      <RadioGroup
        aria-label="Who can see conversations"
        className="gap-1"
        disabled={pending}
        onValueChange={(value) =>
          value !== mode &&
          onChange({ conversationAudience: value as "everyone" | "some" })
        }
        value={mode}
      >
        <div className="flex min-h-9 items-center gap-2.5">
          <RadioGroupItem aria-labelledby={everyoneId} value="everyone" />
          <span className="text-sm" id={everyoneId}>
            {EVERYONE_WITH_ACCESS}
          </span>
          {mode === "everyone" ? (
            <span className="ml-auto flex items-center gap-1 text-muted-foreground text-sm">
              can
              <LevelMenu
                disabled={pending}
                label="Level for everyone with access"
                levels={EVERYONE_LEVELS}
                onChange={(level) =>
                  onChange({
                    defaultConversationLevel: level as "read" | "read_reply",
                  })
                }
                value={levelOf(sharing.defaultConversationLevel)}
              />
            </span>
          ) : null}
        </div>
        <div className="flex min-h-9 items-center gap-2.5">
          <RadioGroupItem aria-labelledby={someId} value="some" />
          <span className="text-sm" id={someId}>
            {ONLY_SOME}
          </span>
        </div>
      </RadioGroup>
      {mode === "some" ? (
        <>
          <Separator />
          {audience.length === 0 ? (
            <NobodyYet />
          ) : (
            <ul className="flex max-h-72 flex-col overflow-y-auto">
              {audience.map((member) => (
                <MemberRow
                  key={`${member.principal.type}:${member.principal.id}`}
                  member={member}
                >
                  <LevelMenu
                    disabled={pending}
                    label={`Conversations for ${member.name}`}
                    levels={PERSON_LEVELS}
                    onChange={(level) => onPrincipal(member.principal, level)}
                    value={conversationLevelFor(sharing, member.principal)}
                  />
                </MemberRow>
              ))}
            </ul>
          )}
        </>
      ) : null}
    </>
  );
}

/** The Share learning popover: Teachers and Beneficiaries, each everyone with access or only some. */
function LearningSettings({
  sharing,
  audience,
  pending,
  onChange,
  onPrincipal,
}: {
  sharing: BotSharingState;
  audience: readonly SharingAudienceMember[];
  pending: boolean;
  onChange: (change: BotSharingInput) => void;
  onPrincipal: (
    principal: Principal,
    learning: { teaches: boolean; benefits: boolean },
  ) => void;
}) {
  return (
    <>
      {(["teaches", "benefits"] as const).map((key, index) => (
        <LearningGroup
          audience={audience}
          first={index === 0}
          groupKey={key}
          key={key}
          onChange={onChange}
          onPrincipal={onPrincipal}
          pending={pending}
          sharing={sharing}
        />
      ))}
    </>
  );
}

function LearningGroup({
  groupKey,
  first,
  sharing,
  audience,
  pending,
  onChange,
  onPrincipal,
}: {
  groupKey: "teaches" | "benefits";
  first: boolean;
  sharing: BotSharingState;
  audience: readonly SharingAudienceMember[];
  pending: boolean;
  onChange: (change: BotSharingInput) => void;
  onPrincipal: (
    principal: Principal,
    learning: { teaches: boolean; benefits: boolean },
  ) => void;
}) {
  const group = LEARNING_GROUPS[groupKey];
  const mode = sharing.defaultLearning[groupKey] ? "everyone" : "some";
  const everyoneId = useId();
  const someId = useId();
  const ids = { everyone: everyoneId, some: someId };
  return (
    <section className="flex flex-col gap-2">
      {first ? null : <Separator />}
      <PopoverHeader>
        <h3 className="font-medium text-sm">{group.title}</h3>
        <p className="text-muted-foreground text-sm">{group.description}</p>
      </PopoverHeader>
      <RadioGroup
        aria-label={group.title}
        className="gap-1"
        disabled={pending}
        onValueChange={(value) =>
          value !== mode &&
          onChange({
            defaultLearning: {
              ...sharing.defaultLearning,
              [groupKey]: value === "everyone",
            },
          })
        }
        value={mode}
      >
        {(["everyone", "some"] as const).map((value) => (
          <div className="flex items-start gap-2.5 py-1" key={value}>
            <RadioGroupItem
              aria-describedby={`${ids[value]}-line`}
              aria-labelledby={ids[value]}
              className="mt-0.5"
              value={value}
            />
            <span className="flex flex-col">
              <span className="text-sm" id={ids[value]}>
                {LEARNING_MODES[value].label}
              </span>
              <span
                className="text-muted-foreground text-xs"
                id={`${ids[value]}-line`}
              >
                {LEARNING_MODES[value].description}
              </span>
            </span>
          </div>
        ))}
      </RadioGroup>
      {mode === "some" ? (
        audience.length === 0 ? (
          <NobodyYet />
        ) : (
          <ul className="ml-6 flex max-h-56 flex-col overflow-y-auto">
            {audience.map((member) => {
              const learning = learningFor(sharing, member.principal);
              return (
                <MemberRow
                  key={`${member.principal.type}:${member.principal.id}`}
                  member={member}
                >
                  <Checkbox
                    aria-label={`${group.title}: ${member.name}`}
                    checked={learning[groupKey]}
                    disabled={pending}
                    onCheckedChange={(checked) =>
                      onPrincipal(member.principal, {
                        ...learning,
                        [groupKey]: checked === true,
                      })
                    }
                  />
                </MemberRow>
              );
            })}
          </ul>
        )
      ) : null}
    </section>
  );
}
