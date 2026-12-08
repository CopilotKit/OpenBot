import { botTemplate } from "@openbot/shared/bot-templates";
import { templateFirstMessage } from "@openbot/shared/first-task";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { z } from "zod";
import { PageNewBotSheet } from "@/components/bots/page-new-bot-sheet";
import {
  TemplateDetails,
  TemplateNotFound,
} from "@/components/bots/template-details";
import {
  completeTemplateLaunch,
  starterLaunchId,
  templateLaunchState,
} from "@/lib/onboarding/starter-launch";

/**
 * One template's details. `?new` is Use template: New Bot over this screen, filled in from the
 * template, so Cancel or Back returns here.
 */
export const Route = createFileRoute(
  "/_authed/_app/bots/templates/$templateId",
)({
  validateSearch: z.object({
    new: z.boolean().optional(),
    launch: z.string().optional(),
  }),
  beforeLoad: ({ params, search }) => {
    if (!search.new) return;
    const { chat } = templateLaunchState(
      params.templateId,
      starterLaunchId(search.launch),
    );
    if (chat)
      throw redirect({
        to: "/channel/new",
        search: chat,
        replace: true,
      });
  },
  component: TemplatePage,
});

function TemplatePage() {
  const { templateId } = Route.useParams();
  const { new: creating, launch } = Route.useSearch();
  const { createKey } = templateLaunchState(
    templateId,
    starterLaunchId(launch),
  );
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
        autoCreateKey={createKey}
        createdDestination={
          createKey
            ? (agentId) => ({
                to: "/channel/new",
                search: completeTemplateLaunch(
                  templateId,
                  createKey,
                  agentId,
                  templateFirstMessage(template),
                ),
              })
            : undefined
        }
        onClose={(replace) => void navigate({ replace, search: {} })}
        open={creating === true}
        template={template}
      />
    </>
  );
}
