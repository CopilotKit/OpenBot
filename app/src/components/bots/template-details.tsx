import type { BotTemplate } from "@openbot/shared/bot-templates";
import type { LinkProps } from "@tanstack/react-router";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import { IconLayoutGrid } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { templateIcon } from "@/lib/bot-templates/library";

/** Where the details' Back goes: the Templates tab. */
const BACK: { label: string; linkProps: LinkProps } = {
  label: "Templates",
  linkProps: { to: "/bots/templates", search: {} },
};

/**
 * One template's details: what a Bot made from it does, what it still needs from the person, what
 * to ask it, and the skills it brings, with Use template, which opens New Bot filled in from it.
 *
 * A SCREEN OF ITS OWN, reached from its card, with Back to the Templates tab. Copilot Studio opens
 * a template's details in a panel beside its library
 * (https://learn.microsoft.com/en-us/microsoft-copilot-studio/guidance/kit-agent-library-declarative-agent-templates);
 * OpenBot opens a detail behind a list as its own screen, as an app's tile opens the app's page
 * (the layout skill, "Screens, Not Dialogs"). A screen has an address: a template can be linked to
 * and reloaded, Back returns to the list, and New Bot slides over it as it slides over the roster.
 * What it shows is what the leaders show before a template is used: Glean's description, what it
 * does and what it needs (https://docs.glean.com/agents/templates), and the starter prompts
 * Copilot Studio and ChatGPT show for an agent or a GPT.
 */
export function TemplateDetails({
  template,
  useTemplate,
}: {
  template: BotTemplate;
  /** Where Use template goes: this screen, with New Bot open over it. */
  useTemplate: LinkProps;
}) {
  const Icon = templateIcon(template.icon);
  return (
    <PageShell
      action={
        <Button render={<Link {...useTemplate} />} size="lg">
          Use template
        </Button>
      }
      backButton={BACK}
      description={template.summary}
      media={
        <ItemMedia className="size-10" variant="icon">
          <Icon aria-hidden="true" className="size-5" />
        </ItemMedia>
      }
      title={template.name}
    >
      <PageSection
        action={<Badge variant="secondary">{template.category}</Badge>}
        description={template.description}
        title="What it does"
      />
      <PageSection description={template.needs} title="What it needs" />
      <PageSection title="Try asking">
        <PageRows>
          {template.examples.map((example, index) => (
            <Fragment key={example}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemContent>
                  <ItemTitle className="line-clamp-none font-normal">
                    {example}
                  </ItemTitle>
                </ItemContent>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      </PageSection>
      <PageSection
        count={template.skills.length}
        description="Each one is added to your skills and given to the new Bot."
        title="Skills it brings"
      >
        <PageRows>
          {template.skills.map((skill, index) => (
            <Fragment key={skill.slug}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{skill.title}</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    {skill.summary}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-xs">
                    /{skill.slug}
                  </span>
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      </PageSection>
    </PageShell>
  );
}

/** An address that names no template in the library: an old link, or a template since removed. */
export function TemplateNotFound() {
  return (
    <PageShell backButton={BACK} title="Template not found">
      <PageEmpty
        action={
          <Button
            render={<Link search={{}} to="/bots/templates" />}
            variant="outline"
          >
            Browse templates
          </Button>
        }
        icon={IconLayoutGrid}
        title="No template here"
      >
        This template isn't in the library.
      </PageEmpty>
    </PageShell>
  );
}
