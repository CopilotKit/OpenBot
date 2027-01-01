import type { TriggerConfig, TriggerSuggestion } from "prompt-area/helpers";
import { commandTrigger, mentionTrigger } from "prompt-area/helpers";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { shownSubtitle } from "@/lib/agents/subtitle";
import {
  AGENT_TRIGGER,
  COMMAND_TRIGGER,
  type CommandOption,
  PERSON_MENTION,
} from "./draft";

/**
 * The composer's trigger registry.
 *
 * Adding a trigger means adding a factory here and passing its source down; composer rendering stays
 * independent of trigger semantics.
 */

export type AgentOption = {
  id: string;
  name: string;
  description?: string;
  /** Its own seed; null for a Bot with no record here, drawn as the neutral orb. */
  avatarSeed: string | null;
  /** A Bot's chosen finish, copied from its record (`toAgentOptions`); a person has none. */
  finish?: string | null;
  /**
   * A person, in a shared conversation's one `@` list of Bots and people: drawn with their picture,
   * and chipped as `person:<id>` (`PERSON_MENTION`), so it never addresses a Bot.
   */
  person?: { email: string; image?: string | null };
};

/**
 * Narrows the agent roster to mention options, scoped to a channel's permitted agents when
 * `permittedIds` is given.
 *
 * Takes a structural shape so the composer stays independent of the queries module.
 */
export function toAgentOptions(
  profiles:
    | readonly {
        id: string;
        name: string;
        title?: string;
        avatarSeed?: string;
        finish?: string | null;
      }[]
    | undefined,
  permittedIds?: readonly string[],
): AgentOption[] {
  if (!profiles) {
    return [];
  }
  const permitted = permittedIds ? new Set(permittedIds) : null;
  return profiles
    .filter((profile) => !permitted || permitted.has(profile.id))
    .map((profile) => ({
      id: profile.id,
      name: profile.name,
      description: shownSubtitle(profile.title),
      // No seed: a Bot with no record here, the neutral orb, never a colour from its id.
      avatarSeed: profile.avatarSeed ?? null,
      finish: profile.finish,
    }));
}

/**
 * A list, or a function that reads the current one when the dropdown searches.
 *
 * The composer passes functions so its triggers can stay the same objects while the roster and the
 * skills change: see `triggers` in composer.tsx for why that matters.
 */
export type OptionSource<T> = readonly T[] | (() => readonly T[]);

function current<T>(source: OptionSource<T>): readonly T[] {
  return typeof source === "function" ? source() : source;
}

function matches(query: string, ...fields: (string | undefined)[]): boolean {
  if (!query) {
    return true;
  }
  const needle = query.toLowerCase();
  return fields.some((field) => field?.toLowerCase().includes(needle));
}

/**
 * `@` selects the agent that answers this message.
 *
 * `reopenOnChipClick` keeps an inserted mention editable without deleting and retyping.
 *
 * `heading`, read when somebody searches: the words the list is headed with, over everyone it offers
 * (the design's `.pickHead`, the @'s own words by place: shared/mention-words.ts). prompt-area draws
 * one heading over each run of suggestions in a `group`, as a group named by it; all of them are in
 * the one, so there is one heading. None (today's design): no heading.
 */
export function agentTrigger(
  agents: OptionSource<AgentOption>,
  heading: () => string | undefined = () => undefined,
  /** What an empty list says: the new design offers every usable Bot, so none matched the search. */
  emptyMessage = "No Bots in this conversation",
): TriggerConfig {
  return mentionTrigger({
    char: AGENT_TRIGGER,
    accessibilityLabel: "Bot",
    reopenOnChipClick: true,
    emptyMessage,
    onSearch: (query): TriggerSuggestion[] => {
      const group = heading();
      return current(agents)
        .filter((agent) =>
          matches(query, agent.name, agent.description, agent.person?.email),
        )
        .map((agent) =>
          agent.person
            ? {
                value: `${PERSON_MENTION}${agent.id}`,
                label: agent.name,
                ...(group ? { group } : {}),
                description: agent.description,
                icon: (
                  <span aria-hidden="true" className="contents">
                    <PersonAvatar
                      className="size-7"
                      person={{
                        name: agent.name,
                        email: agent.person.email,
                        image: agent.person.image ?? null,
                      }}
                    />
                  </span>
                ),
              }
            : {
                value: agent.id,
                label: agent.name,
                ...(group ? { group } : {}),
                description: agent.description,
                // Hidden: the option is already announced by the Bot's name.
                icon: (
                  <span aria-hidden="true" className="contents">
                    <AbstractAvatar
                      finish={agent.finish}
                      name={agent.name}
                      seed={agent.avatarSeed}
                      size={28}
                    />
                  </span>
                ),
              },
        );
    },
    onSelect: (suggestion) => suggestion.label,
  });
}

/**
 * `/` is restricted to the start of a line, so a URL or a date in the middle of a sentence never
 * opens the dropdown. Selection resolves to a chip; `applyCommandChips` then rewrites the ones that
 * are really prompts or client actions.
 *
 * Listed and chipped by name ("Standup notes"), and found by name, command or description, so
 * typing the command still works for somebody who knows it. The command itself is not shown: it is
 * the skill's key, not something a person needs to read.
 */
export function slashCommandTrigger(
  commands: OptionSource<CommandOption>,
): TriggerConfig {
  return commandTrigger({
    char: COMMAND_TRIGGER,
    position: "start",
    accessibilityLabel: "skill",
    emptyMessage: "No matching skills",
    onSearch: (query): TriggerSuggestion[] =>
      current(commands)
        .filter((command) =>
          matches(query, command.name, command.id, command.description),
        )
        .map((command) => ({
          value: command.id,
          label: command.name,
          description: command.description,
        })),
    onSelect: (suggestion) => suggestion.label,
  });
}

export function buildTriggers({
  agents,
  commands,
  mentionHeading,
  mentionEmpty,
}: {
  agents: OptionSource<AgentOption>;
  commands: OptionSource<CommandOption>;
  /** What the `@` list is headed with, read as somebody searches (`agentTrigger`). */
  mentionHeading?: () => string | undefined;
  /** What the `@` list says when nothing matches (`agentTrigger`). */
  mentionEmpty?: string;
}): TriggerConfig[] {
  return [
    agentTrigger(agents, mentionHeading, mentionEmpty),
    slashCommandTrigger(commands),
  ];
}
