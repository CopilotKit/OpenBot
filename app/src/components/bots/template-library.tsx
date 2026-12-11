import type {
  BotTemplate,
  BotTemplateCategory,
} from "@openbot/shared/bot-templates";
import { Link } from "@tanstack/react-router";
import { AppsToolbar } from "@/components/connections/apps-toolbar";
import { IconSearch } from "@/components/icons";
import { PageEmpty, PageSection } from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemHeader,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  matchingTemplates,
  offeredCategories,
  templateIcon,
} from "@/lib/bot-templates/library";

/**
 * The Templates tab: every template a new Bot can start from, as cards, with a search and a filter
 * for each category that has a template.
 *
 * Laid out as Browse apps lays out the app directory, the layout skill's accepted tiles precedent:
 * the same stuck search row with a count, the same category buttons under it, and the same grid of
 * cards 8px apart, two across where the column has room and one on a phone. Templates are picked
 * out by their mark and name, as apps are, and the grid reads the same with five of them or two
 * hundred.
 *
 * Built as the leaders build theirs: Glean's template gallery groups templates by category with a
 * search (https://docs.glean.com/agents/templates), Copilot Studio's Agent Library has a Templates
 * tab of cards to browse or search, each opening its details
 * (https://learn.microsoft.com/en-us/microsoft-copilot-studio/guidance/kit-agent-library-declarative-agent-templates),
 * and the GPT Store lists by category with a search (https://openai.com/index/introducing-the-gpt-store).
 *
 * The search and the category are the address's (`?q=`, `?category=`), so Back from a template's
 * details returns to the list as it was left.
 */
export function TemplateLibrary({
  templates,
  search,
  category,
  onSearch,
  onCategory,
}: {
  templates: readonly BotTemplate[];
  search: string;
  category: BotTemplateCategory | null;
  onSearch: (value: string) => void;
  onCategory: (category: BotTemplateCategory | null) => void;
}) {
  const shown = matchingTemplates(templates, search, category);
  const categories = offeredCategories(templates);
  const typed = search.trim();
  return (
    <>
      <AppsToolbar
        count={`${shown.length} ${shown.length === 1 ? "template" : "templates"}`}
        label="Search templates"
        mayAdd={false}
        onSearch={onSearch}
        placeholder="Search templates"
        // No line under the categories: they lead straight into the cards, as the design draws it.
        ruled={false}
        search={search}
      >
        {/*
         * The categories are the kit's chips (`Badge`'s `lg`, rendered as buttons): outlined at rest,
         * the chosen one `secondary`, pressed. Pressing it again shows every category.
         */}
        <fieldset aria-label="Categories" className="mt-2 flex flex-wrap gap-2">
          {categories.map((name) => (
            <Badge
              aria-pressed={category === name}
              key={name}
              onClick={() => onCategory(category === name ? null : name)}
              render={<button type="button" />}
              size="lg"
              variant={category === name ? "secondary" : "outline"}
            >
              {name}
            </Badge>
          ))}
        </fieldset>
      </AppsToolbar>
      <PageSection className="mt-4">
        {shown.length > 0 ? (
          <div className="@container">
            <ul
              aria-label="Templates"
              className="grid grid-cols-1 gap-2 @min-[36rem]:grid-cols-2"
            >
              {shown.map((template) => (
                <li className="flex min-w-0" key={template.id}>
                  <TemplateCard template={template} />
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <PageEmpty icon={IconSearch} title="No matches">
            {category && typed
              ? `No template in ${category} matches “${typed}”. Clear the search or the category to see more.`
              : typed
                ? `No template matches “${typed}”. Clear the search to see them all.`
                : `No templates in ${category ?? "the library"} yet.`}
          </PageEmpty>
        )}
      </PageSection>
    </>
  );
}

/**
 * One template: its mark, its name, what it does, and its category. The whole card opens the
 * template's details, as an app's tile opens its page.
 *
 * The row's card (`Item`'s `card`) stood up, as the design draws a template: the mark on the card's
 * 44px tile with the category beside it at the card's far edge, then the name 16px semibold over
 * three lines of what it does at 12px. The header takes a line of its own (`ItemHeader`), and the
 * lines sit at the card's top, so cards of a row are as tall as the tallest and read from the top.
 */
function TemplateCard({ template }: { template: BotTemplate }) {
  const Icon = templateIcon(template.icon);
  return (
    <Item
      className="min-w-0 content-start text-left"
      data-testid={`template-${template.id}`}
      render={
        <Link
          params={{ templateId: template.id }}
          to="/bots/templates/$templateId"
        />
      }
      variant="card"
    >
      <ItemHeader>
        <ItemMedia variant="icon">
          <Icon aria-hidden="true" />
        </ItemMedia>
        <Badge variant="outline">{template.category}</Badge>
      </ItemHeader>
      <ItemContent>
        <ItemTitle>{template.name}</ItemTitle>
        <ItemDescription className="line-clamp-3" title={template.summary}>
          {template.summary}
        </ItemDescription>
      </ItemContent>
    </Item>
  );
}
