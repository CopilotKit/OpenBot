import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { SkillsSettingsPage } from "@/components/skills/skills-settings-page";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { browserStateQueryOptions } from "@/lib/browser/queries";
import { learningOfferedQueryOptions } from "@/lib/learning/queries";
import { loadFirstScreen } from "@/lib/route-data";
import { skillListQueryOptions } from "@/lib/skills/queries";

/**
 * Skills, the every-Bot page of Skills, in the main menu beside Bots, in both editions. See
 * `SkillsSettingsPage`. A skill proposed in a conversation links here, and so do the old addresses
 * (`/settings/skills`, `/capabilities/skills`).
 *
 * Writing a skill in the team edition is a search parameter, so the list stays on screen behind the
 * panel and the form is linkable, reloadable, and closed by Back. A skill someone wrote opens on
 * its own screen, `/skills/$slug`, in both editions.
 */
const skillsSearchSchema = z.object({
  new: z.boolean().optional(),
  /**
   * An older address for editing a skill in the panel. It opens the skill's own screen, on its
   * form, so links already sent keep working.
   */
  edit: z.string().optional(),
});

export const Route = createFileRoute("/_authed/_app/skills")({
  // Plugins shares its heading across Skills, Your apps and the app directories.
  // The new design draws Skills in Settings, under Every Bot.
  staticData: { arrival: "plugins", settings: "every-bot" },
  validateSearch: skillsSearchSchema,
  beforeLoad: ({ search }) => {
    if (search.edit !== undefined) {
      throw redirect({
        to: "/skills/$slug",
        params: { slug: search.edit },
        search: { edit: true },
        replace: true,
      });
    }
  },
  loader: ({ context }) =>
    loadFirstScreen(context.queryClient, [
      skillListQueryOptions(),
      currentUserQueryOptions(),
      agentListQueryOptions(),
      agentListQueryOptions(true),
      browserStateQueryOptions(),
      // Whether the organization has Learning, so its sections never come and go.
      learningOfferedQueryOptions(),
    ]),
  component: SkillsRoute,
});

function SkillsRoute() {
  const { new: creating } = Route.useSearch();
  return <SkillsSettingsPage creating={creating === true} />;
}
