import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { SkillsSettingsPage } from "@/components/skills/skills-settings-page";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { browserStateQueryOptions } from "@/lib/browser/queries";
import { loadFirstScreen } from "@/lib/route-data";
import { skillListQueryOptions } from "@/lib/skills/queries";

/**
 * Skills, the every-Bot page of Skills, in the main menu beside Bots, in both editions. See
 * `SkillsSettingsPage`. A skill proposed in a conversation links here, and so do the old addresses
 * (`/settings/skills`, `/capabilities/skills`).
 *
 * Reading and writing a skill are search parameters rather than routes, so the list stays on screen
 * behind the panel and the form is linkable, reloadable, and closed by Back. `/skills/new` and `/skills/$slug`
 * are the personal edition's pages for a skill written for every Bot.
 */
const skillsSearchSchema = z.object({
  new: z.boolean().optional(),
  /** The slug being edited. Absent means nothing is. */
  edit: z.string().optional(),
  /** The slug being read, in the panel, before anyone edits it. */
  skill: z.string().optional(),
});

export const Route = createFileRoute("/_authed/_app/skills")({
  validateSearch: skillsSearchSchema,
  loader: ({ context }) =>
    loadFirstScreen(context.queryClient, [
      skillListQueryOptions(),
      currentUserQueryOptions(),
      agentListQueryOptions(),
      agentListQueryOptions(true),
      browserStateQueryOptions(),
    ]),
  component: SkillsRoute,
});

function SkillsRoute() {
  const { new: creating, edit, skill } = Route.useSearch();
  return (
    <SkillsSettingsPage
      creating={creating === true}
      editing={edit}
      viewing={skill}
    />
  );
}
