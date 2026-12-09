import type { UseQueryResult } from "@tanstack/react-query";
import { useQueries, useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import type { CommandOption } from "@/components/channels/composer";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { agentSkillsQueryOptions, type BotSkill } from "@/lib/plugins/queries";
import { skillListQueryOptions } from "@/lib/skills/queries";

/** One skill as a `/` menu command. */
function toCommand(
  skill: Pick<BotSkill, "slug" | "title" | "summary">,
): CommandOption {
  return {
    id: skill.slug,
    // Its name, not its command: the menu and the chip read as what the skill is called.
    name: skill.title || skill.slug,
    ...(skill.summary ? { description: skill.summary } : {}),
    /*
     * A CHIP, NOT AN EXPANSION. `prompt` used to paste the skill's whole instruction into the
     * box, which meant a person watched a paragraph they did not write appear over the message
     * they were typing, and had to scroll past it to reach their own words.
     *
     * The chip stays, one token wide, and is sent as `/<command>` at the start of the message. The
     * server finds it there and gives the Bot the skill's stored instructions, only for a skill
     * that Bot holds or the person owns (server/src/plugins/picked-skill.ts). Nothing is hidden by this that was not
     * already: the instruction is the skill's own text, visible on the skills page, and a skill is
     * an instruction rather than a capability — it can only ask for tools the Bot already holds.
     */
    kind: "chip",
  };
}

/**
 * The person's own skills (written, uploaded or imported) as `/` commands. Every Bot they talk to
 * draws on them, as the Skills page says, whether or not the Bot was given them; the server gives a
 * run the same ones (server/src/plugins/tools.ts `skillsForRun`).
 */
function useOwnSkillCommands(): CommandOption[] {
  const me = useQuery(currentUserQueryOptions());
  const meId = me.data?.id;
  const { data } = useQuery({
    ...skillListQueryOptions(),
    enabled: meId !== undefined,
  });
  return useMemo(
    () =>
      (data ?? [])
        .filter((skill) => meId !== undefined && skill.ownerUserId === meId)
        .map(toCommand),
    [data, meId],
  );
}

/** `first`, then each of `then` it doesn't already have, by command. */
function joined(
  first: readonly CommandOption[],
  then: readonly CommandOption[],
): CommandOption[] {
  const ids = new Set(first.map((command) => command.id));
  return [...first, ...then.filter((command) => !ids.has(command.id))];
}

/**
 * A Bot's `/` menu: the skills it was given, then the person's own. Each one inserts a chip, not
 * composer text.
 *
 * The Bot's are read from its skills alone (`agentSkillsQueryOptions`), not every grant it holds.
 */
export function useSkillCommands(agentId: string): CommandOption[] {
  const { data } = useQuery(agentSkillsQueryOptions(agentId));
  const own = useOwnSkillCommands();

  return useMemo(() => joined((data ?? []).map(toCommand), own), [data, own]);
}

/**
 * Every skill any of these Bots offers, and the person's own, for a composer that has not picked its
 * Bot yet: the home page, where the Bot is chosen with `@` or routed to after sending.
 *
 * `botsFor` says which of them offer a skill, so a message that runs one goes to a Bot that has it.
 * Every one of them offers the person's own.
 *
 * One read of each Bot's skills, and only its skills: not polled, and asked again only when
 * something changes a Bot's grants or the person comes back to the window
 * (`agentSkillsQueryOptions`).
 */
export function useAnyBotSkillCommands(agentIds: readonly string[]): {
  commands: CommandOption[];
  botsFor: (slug: string) => string[];
} {
  /*
   * Combined inside `useQueries`, which reruns this only when a Bot's skills or this function
   * change, so the composer's triggers are not rebuilt on every render. Keyed on the ids' text, since
   * the roster array itself is new on each render.
   */
  const key = agentIds.join(",");
  const combine = useCallback(
    (results: UseQueryResult<BotSkill[]>[]) => {
      const ids = key.split(",");
      const commands = new Map<string, CommandOption>();
      const bots = new Map<string, string[]>();
      results.forEach((result, index) => {
        const agentId = ids[index];
        if (!agentId) return;
        for (const skill of result.data ?? []) {
          if (!commands.has(skill.slug))
            commands.set(skill.slug, toCommand(skill));
          bots.set(skill.slug, [...(bots.get(skill.slug) ?? []), agentId]);
        }
      });
      return {
        commands: [...commands.values()],
        botsFor: (slug: string) => bots.get(slug) ?? [],
      };
    },
    [key],
  );
  const fromBots = useQueries({
    queries: agentIds.map((id) => agentSkillsQueryOptions(id)),
    combine,
  });
  const own = useOwnSkillCommands();
  return useMemo(() => {
    if (own.length === 0) return fromBots;
    const ids = key.split(",").filter(Boolean);
    const mine = new Set(own.map((command) => command.id));
    return {
      commands: joined(fromBots.commands, own),
      botsFor: (slug: string) =>
        mine.has(slug) ? ids : fromBots.botsFor(slug),
    };
  }, [fromBots, own, key]);
}
