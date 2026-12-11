import type { BotTemplate } from "@openbot/shared/bot-templates";
import type { LinkProps } from "@tanstack/react-router";
import { Link } from "@tanstack/react-router";
import { IconLayoutGrid } from "@/components/icons";
import {
  PageEmpty,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { ItemMedia } from "@/components/ui/item";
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
      introBesideMedia
      media={
        <ItemMedia variant="tile">
          <Icon aria-hidden="true" />
        </ItemMedia>
      }
      title={template.name}
      titleAside={template.category}
    >
      {/*
       * A page to read, as the design draws it: one part under another, a hairline between them and
       * 16px either side of it, in place of the 36px that parts the sections of a settings page.
       */}
      <PageSection description={template.description} title="What it does" />
      <Separator className="mt-4" />
      <PageSection
        className="mt-4"
        description={template.needs}
        title="What it needs"
      />
      <Separator className="mt-4" />
      {/*
       * What to ask it, as the design draws it: a list to read, not rows. Nothing here is pressed,
       * so a card per question only made each one look like a choice.
       */}
      <PageSection className="mt-4" title="Try asking">
        <ul className="mt-3 flex list-disc flex-col gap-1 pl-5 text-muted-foreground text-sm">
          {template.examples.map((example) => (
            <li key={example}>{example}</li>
          ))}
        </ul>
      </PageSection>
      <Separator className="mt-4" />
      <PageSection
        className="mt-4"
        count={template.skills.length}
        description="Each one is added to your skills and given to the new Bot."
        title="Skills it brings"
      >
        {/*
         * What the template brings, as the design draws it: lines to read, not cards. Nothing here
         * opens or changes anything; each skill is named and said in a line, in the size of a
         * section's own title and sentence, with its command beside it and a hairline above it.
         */}
        <ul className="flex flex-col">
          {template.skills.map((skill) => (
            <li key={skill.slug}>
              <Separator className="my-4" />
              <div className="flex items-center justify-between gap-4">
                <div className="flex min-w-0 flex-col gap-1">
                  <p className="font-semibold text-base text-foreground">
                    {skill.title}
                  </p>
                  <p className="text-pretty text-muted-foreground text-sm leading-relaxed">
                    {skill.summary}
                  </p>
                </div>
                <span className="shrink-0 text-muted-foreground text-sm">
                  /{skill.slug}
                </span>
              </div>
            </li>
          ))}
        </ul>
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
