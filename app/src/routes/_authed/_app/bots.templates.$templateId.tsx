import { botTemplate } from "@openbot/shared/bot-templates";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { PageNewBotSheet } from "@/components/bots/page-new-bot-sheet";
import {
  TemplateDetails,
  TemplateNotFound,
} from "@/components/bots/template-details";

/**
 * One template's details. `?new` is Use template: New Bot over this screen, filled in from the
 * template, so Cancel or Back returns here.
 */
export const Route = createFileRoute(
  "/_authed/_app/bots/templates/$templateId",
)({
  validateSearch: z.object({ new: z.boolean().optional() }),
  component: TemplatePage,
});

function TemplatePage() {
  const { templateId } = Route.useParams();
  const { new: creating } = Route.useSearch();
  const navigate = Route.useNavigate();
  const template = botTemplate(templateId);
  if (!template) return <TemplateNotFound />;
  return (
    <>
      <TemplateDetails
        template={template}
        useTemplate={{
          params: { templateId },
          search: { new: true },
          to: "/bots/templates/$templateId",
        }}
      />
      <PageNewBotSheet
        onClose={(replace) => void navigate({ replace, search: {} })}
        open={creating === true}
        template={template}
      />
    </>
  );
}
