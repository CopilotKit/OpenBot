import { useFrontendTool } from "@copilotkit/react-core/v2";
import { heldToolNamed, wrongDoorAnswer } from "@openbot/shared/right-call";
import { useMutation, useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { ProposedSkillCard } from "@/components/skills/proposed-skill";
import { appsQueryOptions } from "@/lib/apps/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { type OfferRule, useOfferedTo } from "@/lib/copilot/bot-offer";
import { usePersonTool } from "@/lib/copilot/person-waits";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import type { SkillFormValues } from "@/lib/skills/form";
import { saveSkillMutationOptions } from "@/lib/skills/mutations";
import {
  describeSkill,
  describeSkills,
  describeToolRefs,
  ownershipOf,
  type ProposedSkill,
  proposedSkillSchema,
  SKILL_CREATOR_SLUG,
} from "@/lib/skills/proposal";
import { skillListQueryOptions } from "@/lib/skills/queries";
import { queryClient } from "@/query-client";

/**
 * Writing a skill from inside a conversation.
 *
 * The deployment ships a skill called `skill-creator` whose instruction is how to interview somebody
 * about the skill they want. These four tools are what let that interview end in a saved skill rather
 * than in a wall of text somebody has to retype into a form: three reads so the Bot can see what
 * already exists and which tools it may name, and one write that suspends the run on a card.
 *
 * WHY THE BROWSER AND NOT THE SERVER. A skill is written as a person, not as a Bot: the slug goes
 * under their name, and whether they may take it is a question about them. `replaceSkill`
 * already answers exactly that — their own skills, an administrator's for the deployment, a refusal
 * naming the slug otherwise — and a tool that rides the signed-in session inherits every bit of it
 * unchanged, including the audit row. A server-side tool would have to carry an actor into a run that
 * does not always have one (a routine, a Slack thread, a schedule), and the first way that goes wrong
 * is a skill written under the wrong name. Nothing is lost by it being here: authoring a skill is an
 * interview, so there is nobody to interview where there is no browser.
 *
 * WHY THEY ARE GATED ON THE GRANT. Four more tools on every run is not free — a model picks the right
 * tool reliably out of about ten, which is the whole reason per-run narrowing exists — and a Bot for
 * looking up transactions has no business drafting skills. So the gate is the ordinary one: the Bot
 * has to hold the `skill-creator` skill. Granting that skill is what turns a coworker into one you can
 * write skills with, and it is granted the same way everything else is.
 */

/**
 * Offered to the run of a Bot holding the `skill-creator` skill, never by what the screen shows; see
 * `bot-offer.ts`.
 */
const authoring: OfferRule = (bot) => bot.skills.has(SKILL_CREATOR_SLUG);
const OFFERED: Readonly<Record<string, OfferRule>> = {
  list_skills: authoring,
  read_skill: authoring,
  list_skill_tools: authoring,
  save_skill: authoring,
};

export function SkillTools() {
  useOfferedTo(OFFERED);

  /*
   * Two reads: every skill scoped to whoever is asking, which is the query the Skills page runs, and
   * every app's tools, from the apps list (`listApps`). A person who has opened those pages pays
   * nothing for them, and they are fetched only when a tool is called, so a Bot that cannot author
   * skills, which is most of them, never asks.
   *
   * FETCHED AT THE MOMENT THEY ARE CALLED, never read off a render. The SDK registers a tool once,
   * when its name or `available` changes, and keeps that handler, so one closing over this render
   * read the skills as they were when the grant arrived: before they had loaded. `list_skills` then
   * answered "No skills exist here yet" while skills existed. See `lib/agents/answers.ts`.
   */
  const skills = () => queryClient.ensureQueryData(skillListQueryOptions());

  useFrontendTool({
    name: "list_skills",
    description:
      "The skills that already exist in this deployment, one line each, with whose each one is. Read this before writing a skill: a slug is an identity, so reusing one replaces that skill, and a slug that is not the person's own cannot be replaced at all.",
    parameters: z.object({}),
    handler: async () => {
      const [all, me] = await Promise.all([
        skills(),
        queryClient.ensureQueryData(currentUserQueryOptions()),
      ]);
      return describeSkills(all, me?.id);
    },
  });

  useFrontendTool({
    name: "read_skill",
    description:
      "One existing skill in full, including its instructions. Use this when improving a skill rather than writing a new one — never rewrite an instruction you have not read.",
    parameters: z.object({
      slug: z
        .string()
        .describe(
          "The skill's `/` command, without the slash, as list_skills spells it.",
        ),
    }),
    handler: async ({ slug }) => {
      const wanted = String(slug).replace(/^\//, "");
      const skill = (await skills()).find(
        (candidate) => candidate.slug === wanted,
      );
      if (!skill) {
        /*
         * An app's tool, not a skill: the tool and the call that reaches it, as every wrong door says
         * it (`@openbot/shared/right-call`). Told only to list skills, a Bot that had the seed shop's
         * tool name in hand listed skills and asked the person again instead of searching.
         */
        const apps = await queryClient
          .ensureQueryData(appsQueryOptions())
          .catch(() => []);
        const tool = heldToolNamed(
          wanted,
          apps.flatMap((server) =>
            server.tools.map((one) => `mcp__${one.ref.replace("/", "__")}`),
          ),
        );
        if (tool)
          return wrongDoorAnswer({ asked: wanted, tool, door: "a skill" });
        return `There is no skill called ${wanted} that this person can see. Call list_skills for the ones there are.`;
      }
      return describeSkill(skill);
    },
  });

  useFrontendTool({
    name: "list_skill_tools",
    description:
      "The `serverId/toolName` refs a skill here can declare, grouped by connector. Declaring a tool grants nothing — the offer a run gets is always the intersection of what the skill names with what the Bot was granted — so a skill may name tools for a connector this Bot does not hold yet.",
    parameters: z.object({}),
    handler: async () =>
      describeToolRefs(await queryClient.ensureQueryData(appsQueryOptions())),
  });

  usePersonTool({
    name: "save_skill",
    description:
      "Put a finished skill in front of the person to save. They see the command, the title and the whole instruction, and nothing is written unless they press the button. Call this once, at the end, after they have agreed to what the skill says — not to check your draft.",
    parameters: proposedSkillSchema,
    render: ProposedSkillRender,
  });

  return null;
}

/**
 * The save, as a card rather than a handler.
 *
 * A component of its own at module scope, so its identity is stable: the render component is
 * identity-compared, and a fresh function every render remounts the card, which would reset the
 * pressed-Saving state and any refusal the server has just given it. And everything it reads, it
 * reads itself. The SDK keeps the renderer from the render the grant arrived in, before the skills
 * had loaded, so one closing over SkillTools offered "Create" for a slug that would replace a skill.
 */
function ProposedSkillRender(props: {
  args: Partial<ProposedSkill>;
  respond?: (result: unknown) => Promise<void>;
  result?: string;
}) {
  const { data: skills } = useQuery(skillListQueryOptions());
  const { data: me } = useQuery(currentUserQueryOptions());
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const saveSkill = useMutation(saveSkillMutationOptions(queryClient));
  const slug = props.args.slug;
  const existing = slug
    ? skills?.find((candidate) => candidate.slug === slug)
    : undefined;
  return (
    <ProposedSkillCard
      args={props.args}
      replaces={
        existing
          ? {
              ownership: ownershipOf(existing, me?.id),
              title: existing.title,
            }
          : undefined
      }
      personal={personal}
      respond={props.respond}
      result={props.result}
      save={async (values: SkillFormValues) => {
        await saveSkill.mutateAsync({
          instructions: values.instructions,
          slug: values.slug,
          summary: values.summary,
          title: values.title,
          /*
           * Sent on every save, including empty, because the server replaces the declared set
           * rather than merging into it. See `SkillInput`.
           */
          tools: values.tools,
        });
      }}
    />
  );
}
