import { botTemplate } from "@openbot/shared/bot-templates";
import { createFileRoute } from "@tanstack/react-router";
import {
  botsAddress,
  OpenBotsAddress,
} from "@/components/bot-settings/bots-address";
// Its own light module: a route's validateSearch is in the app's first script.
import { templatePageSearch } from "@/components/bot-settings/bots-address-search";
import { PageNewBotSheet } from "@/components/bots/page-new-bot-sheet";
import {
  TemplateDetails,
  TemplateNotFound,
} from "@/components/bots/template-details";
import { useRedesign } from "@/lib/deployment/queries";

/**
 * One template's details. `?new` is Use template: New Bot over this screen, filled in from the
 * template, so Cancel or Back returns here.
 *
 * In the new design a template's details are a screen of New Bot (Browse templates), so this address
 * opens New Bot there, over Home, and `?new` opens it filled in from the template
 * (components/bot-settings/bots-address.tsx).
 */
export const Route = createFileRoute(
  "/_authed/_app/bots/templates/$templateId",
)({
  validateSearch: templatePageSearch,
  component: TemplatePage,
});

function TemplatePage() {
  const { templateId } = Route.useParams();
  const search = Route.useSearch();
  const redesign = useRedesign();
  if (redesign)
    return (
      <OpenBotsAddress
        address={
          botsAddress(
            `/bots/templates/${encodeURIComponent(templateId)}`,
            search,
          ) ?? { kind: "explore" }
        }
      />
    );
  return <TodaysTemplatePage templateId={templateId} />;
}

function TodaysTemplatePage({ templateId }: { templateId: string }) {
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
