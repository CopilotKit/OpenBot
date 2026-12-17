import { useMutation } from "@tanstack/react-query";
import { useId } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Separator } from "@/components/ui/separator";
import { setBotSharingPrincipalMutationOptions } from "@/lib/bot-sharing/mutations";
import {
  type BotSharingState,
  conversationLevelFor,
  learningFor,
  type SharingAudienceMember,
} from "@/lib/bot-sharing/queries";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import { LevelMenu } from "./parts";
import { LEARNING_CHECKS, PERSON_LEVELS, PERSON_SECTIONS } from "./words";

/**
 * The sharing part of a person's or team's popover (its Advanced section in Atai's design): their
 * level in the Bot's shared conversations, and whether they teach the Bot and benefit from what it
 * learned, as two checkboxes. While a switch is off for the whole Bot, its section says so in
 * place of its controls.
 */
export function PersonSharingSection({
  botId,
  sharing,
  member,
}: {
  botId: string;
  sharing: BotSharingState;
  member: SharingAudienceMember;
}) {
  const setFor = useMutation(
    setBotSharingPrincipalMutationOptions(queryClient),
  );
  const learning = learningFor(sharing, member.principal);
  const conversationsId = useId();
  const learningId = useId();
  return (
    <div className="flex flex-col gap-3" data-slot="person-sharing">
      <section
        aria-labelledby={conversationsId}
        className="flex flex-col gap-2"
      >
        <SectionHeading
          description={PERSON_SECTIONS.conversations.description}
          id={conversationsId}
          title={PERSON_SECTIONS.conversations.title}
        />
        {sharing.shareConversations ? (
          <div className="flex justify-start">
            <LevelMenu
              disabled={setFor.isPending}
              label={`Conversations for ${member.name}`}
              levels={PERSON_LEVELS}
              onChange={(level) =>
                setFor.mutate({
                  botId,
                  principal: member.principal,
                  change: { conversationLevel: level },
                })
              }
              value={conversationLevelFor(sharing, member.principal)}
            />
          </div>
        ) : (
          <OffForTheBot words={PERSON_SECTIONS.conversations.off} />
        )}
      </section>
      <Separator />
      <section aria-labelledby={learningId} className="flex flex-col gap-2">
        <SectionHeading
          description={PERSON_SECTIONS.learning.description}
          id={learningId}
          title={PERSON_SECTIONS.learning.title}
        />
        {sharing.shareLearning ? (
          <div className="flex flex-col gap-2">
            {(["teaches", "benefits"] as const).map((key) => (
              <LearningCheck
                checked={learning[key]}
                description={LEARNING_CHECKS[key].description}
                disabled={setFor.isPending}
                key={key}
                label={LEARNING_CHECKS[key].label}
                onChange={(checked) =>
                  setFor.mutate({
                    botId,
                    principal: member.principal,
                    change: { learning: { ...learning, [key]: checked } },
                  })
                }
              />
            ))}
          </div>
        ) : (
          <OffForTheBot words={PERSON_SECTIONS.learning.off} />
        )}
      </section>
      {setFor.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(setFor.error)}
        </p>
      ) : null}
    </div>
  );
}

function SectionHeading({
  id,
  title,
  description,
}: {
  id: string;
  title: string;
  description: string;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <h3 className="font-medium text-foreground text-sm" id={id}>
        {title}
      </h3>
      <p className="text-muted-foreground text-xs">{description}</p>
    </div>
  );
}

function OffForTheBot({ words }: { words: string }) {
  return (
    <p
      className="rounded-md bg-muted px-2.5 py-2 text-muted-foreground text-xs"
      data-slot="sharing-off"
    >
      {words}
    </p>
  );
}

function LearningCheck({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2.5">
      <Checkbox
        aria-describedby={`${id}-line`}
        checked={checked}
        className="mt-0.5"
        disabled={disabled}
        id={id}
        onCheckedChange={(next) => onChange(next === true)}
      />
      <label className="flex flex-col" htmlFor={id}>
        <span className="text-foreground text-sm">{label}</span>
        <span className="text-muted-foreground text-xs" id={`${id}-line`}>
          {description}
        </span>
      </label>
    </div>
  );
}
