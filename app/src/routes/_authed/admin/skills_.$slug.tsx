import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { SkillPage } from "@/components/manage/skill-page";

export const Route = createFileRoute("/_authed/admin/skills_/$slug")({
  validateSearch: z.object({ edit: z.boolean().optional() }),
  component: function SkillRoute() {
    const { slug } = Route.useParams();
    const { edit } = Route.useSearch();
    return <SkillPage editing={edit === true} place="admin" slug={slug} />;
  },
});
