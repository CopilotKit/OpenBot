import {
  BOT_TEMPLATE_CATEGORIES,
  BOT_TEMPLATES,
  type BotTemplateCategory,
} from "@openbot/shared/bot-templates";
import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { BotsNavigation } from "@/components/bots/bots-navigation";
import { PageNewBotSheet } from "@/components/bots/page-new-bot-sheet";
import { TemplateLibrary } from "@/components/bots/template-library";
import { PageAddButton, PageShell } from "@/components/layout/page-shell";

/**
 * The Bots page's Templates tab. What is searched and the category chosen are the address's, so Back
 * from a template's details returns to the list as it was left; `?new` opens a blank New Bot over it,
 * as on the roster.
 */
export const Route = createFileRoute("/_authed/_app/bots/templates/")({
  validateSearch: z.object({
    q: z.string().optional(),
    category: z
      .enum(
        BOT_TEMPLATE_CATEGORIES as [
          BotTemplateCategory,
          ...BotTemplateCategory[],
        ],
      )
      .optional()
      // A category from an old link that no longer exists shows every template.
      .catch(undefined),
    new: z.boolean().optional(),
  }),
  component: TemplatesPage,
});

function TemplatesPage() {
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
