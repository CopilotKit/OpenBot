import { BOT_TEMPLATES } from "@openbot/shared/bot-templates";
import { createFileRoute } from "@tanstack/react-router";
import {
  botsAddress,
  OpenBotsAddress,
} from "@/components/bot-settings/bots-address";
// Its own light module: a route's validateSearch is in the app's first script.
import { templatesPageSearch } from "@/components/bot-settings/bots-address-search";
import { BotsNavigation } from "@/components/bots/bots-navigation";
import { PageNewBotSheet } from "@/components/bots/page-new-bot-sheet";
import { TemplateLibrary } from "@/components/bots/template-library";
import { PageAddButton, PageShell } from "@/components/layout/page-shell";
import { useRedesign } from "@/lib/deployment/queries";

/**
 * The Bots page's Templates tab. What is searched and the category chosen are the address's, so Back
 * from a template's details returns to the list as it was left; `?new` opens a blank New Bot over it,
 * as on the roster.
 *
 * In the new design Templates is a screen of New Bot, so this address opens New Bot there, over Home
 * (components/bot-settings/bots-address.tsx).
 */
export const Route = createFileRoute("/_authed/_app/bots/templates/")({
  validateSearch: templatesPageSearch,
  component: TemplatesPage,
});

function TemplatesPage() {
  const search = Route.useSearch();
  const redesign = useRedesign();
  if (redesign)
    return (
      <OpenBotsAddress
        address={botsAddress("/bots/templates", search) ?? { kind: "explore" }}
      />
    );
  return <TodaysTemplatesPage />;
}

function TodaysTemplatesPage() {
  const { q, category, new: creating } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <PageShell
      action={
        <PageAddButton link={{ search: { new: true }, to: "/bots/templates" }}>
          New Bot
        </PageAddButton>
      }
      description="Start a new Bot from a template, then change anything before you create it."
      title="Templates"
    >
      <BotsNavigation templates />
      <TemplateLibrary
        category={category ?? null}
        onCategory={(next) =>
          void navigate({
            replace: true,
            search: (current) => ({ ...current, category: next ?? undefined }),
          })
        }
        onSearch={(value) =>
          void navigate({
            replace: true,
            search: (current) => ({ ...current, q: value || undefined }),
          })
        }
        search={q ?? ""}
        templates={BOT_TEMPLATES}
      />
      <PageNewBotSheet
        onClose={(replace) =>
          void navigate({
            replace,
            search: (current) => ({ ...current, new: undefined }),
          })
        }
        open={creating === true}
      />
    </PageShell>
  );
}
