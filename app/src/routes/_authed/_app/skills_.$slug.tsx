import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { SkillPage } from "@/components/manage/skill-page";

/**
 * One skill, in both editions: read first, with Edit for the form (`?edit=true`). Skills in the
 * main menu opens every skill someone wrote here.
 */
export const Route = createFileRoute("/_authed/_app/skills_/$slug")({
  validateSearch: z.object({ edit: z.boolean().optional() }),
  component: function SkillRoute() {
    const { slug } = Route.useParams();
    const { edit } = Route.useSearch();
    return <SkillPage editing={edit === true} place="you" slug={slug} />;
  },
});
