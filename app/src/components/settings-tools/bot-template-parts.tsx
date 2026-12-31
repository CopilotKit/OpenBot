import { Link } from "@tanstack/react-router";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import {
  IconChevronRight,
  IconCpu,
  IconLock,
  IconSparkles,
} from "@/components/icons";
import { Badge } from "@/components/ui/badge";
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
import { CardLabel, CardRows } from "./admin-card-parts";
import type { BotRef, PlacedSkill, TemplateView } from "./bot-tool-results";

/**
 * How `manage_bot` draws the Bots page's Templates tab in a conversation: a template as the tab draws
 * its card (its mark in the icon tile, its name, one line on what it does, its category), and the Bot
 * a template makes as New Bot shows it once filled in from one (the template note, the name, the
 * skills it brings). Rows stacked for the narrow chat column, never side by side.
 */

/** One template, as the Templates tab's card draws it. Opens its details where `linked`. */
export function TemplateRow({
  template,
  linked = false,
}: {
  template: TemplateView;
  linked?: boolean;
}) {
  const Icon = templateIcon(template.icon);
  return (
    <Item
      data-testid={`template-row-${template.id}`}
      size="sm"
      {...(linked
        ? {
            render: (
              <Link
                params={{ templateId: template.id }}
                to="/bots/templates/$templateId"
              />
            ),
          }
        : {})}
    >
      <ItemMedia variant="icon">
        <Icon aria-hidden="true" />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle>{template.name}</ItemTitle>
        <ItemDescription>{template.summary}</ItemDescription>
        {/*
         * Under the summary, as the Templates tab's card puts it under a rule: beside it, the badge
         * squeezed the summary to a few words a line in the chat column at a phone's width. Outlined,
         * since the tab's filled badge sits on the card and these rows are already filled.
         */}
        {template.category ? (
          <Badge className="mt-1" variant="outline">
            {template.category}
          </Badge>
        ) : null}
      </ItemContent>
      {linked ? (
        <ItemActions>
          <IconChevronRight
            aria-hidden="true"
            className="size-4 text-muted-foreground"
          />
        </ItemActions>
      ) : null}
    </Item>
  );
}

/** Every template, as the Templates tab lists them, each opening its details. */
export function TemplateList({
  templates,
}: {
  templates: readonly TemplateView[];
}) {
  return (
    <CardRows>
      <ul aria-label="Templates">
        {templates.map((template, index) => (
          <li key={template.id}>
            {index > 0 ? <Separator /> : null}
            <TemplateRow linked template={template} />
          </li>
        ))}
      </ul>
    </CardRows>
  );
}

/** A skill's place on the new Bot, in words: already theirs, or moved off a name somebody else has. */
function placeWords(skill: PlacedSkill): string {
  if (skill.reused) return "Already one of your skills. The new Bot shares it.";
  if (skill.slug !== skill.wanted)
    return `/${skill.wanted} is somebody else's skill, so this one is /${skill.slug}.`;
  return "Saved as your own skill.";
}

/**
 * The Bot a template makes: the template it comes from (and what it still needs), the Bot, and the
 * skills it brings. `made` once it exists, with its avatar; before, as the approval card shows it.
 */
export function FromTemplateBody({
  template,
  name,
  bot,
  skills,
  personal = false,
}: {
  template: TemplateView;
  name: string;
  /** The new Bot, once made. */
  bot?: BotRef;
  skills: readonly PlacedSkill[];
  /** The personal edition, where there is nobody to share a Bot with. */
  personal?: boolean;
}) {
  const left = template.skills.filter(
    (wanted) => !skills.some((skill) => skill.wanted === wanted.slug),
  );
  return (
    <div className="flex flex-col gap-3">
      <div>
        <CardLabel>From the template</CardLabel>
        <CardRows>
          <TemplateRow template={template} />
        </CardRows>
      </div>
      <div>
        <CardLabel>{bot ? "The new Bot" : "It makes"}</CardLabel>
        <CardRows>
          <Item size="sm">
            <ItemMedia {...(bot ? {} : { variant: "icon" as const })}>
              {bot ? (
                <AbstractAvatar
                  finish={bot.finish}
                  name={bot.name}
                  seed={bot.avatarSeed}
                  size={28}
                />
              ) : (
                <IconSparkles aria-hidden="true" />
              )}
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle>{name}</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {`With the ${template.name} template's instructions. You can change them on its Setup page.`}
              </ItemDescription>
            </ItemContent>
          </Item>
          {personal ? null : (
            <>
              <Separator />
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconLock aria-hidden="true" />
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle>Private</ItemTitle>
                  <ItemDescription>
                    Only you can use it until you share it.
                  </ItemDescription>
                </ItemContent>
              </Item>
            </>
          )}
          <Separator />
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconCpu aria-hidden="true" />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle>Runs on OpenBot</ItemTitle>
            </ItemContent>
          </Item>
        </CardRows>
      </div>
      {skills.length > 0 ? (
        <div>
          <CardLabel>{bot ? "Skills it has" : "Skills it brings"}</CardLabel>
          <CardRows>
            <ul aria-label="Skills">
              {skills.map((skill, index) => (
                <li key={skill.slug}>
                  {index > 0 ? <Separator /> : null}
                  <Item size="sm">
                    <ItemContent className="min-w-0">
                      <ItemTitle className="break-all">/{skill.slug}</ItemTitle>
                      <ItemDescription className="line-clamp-none">
                        {placeWords(skill)}
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                </li>
              ))}
            </ul>
          </CardRows>
        </div>
      ) : null}
      {left.length > 0 ? (
        <p className="text-muted-foreground text-xs">
          {left.length === 1
            ? `/${left[0]?.slug} couldn't be added. Add a skill on the Bot's Skills page.`
            : `${left.length} skills couldn't be added. Add skills on the Bot's Skills page.`}
        </p>
      ) : null}
      {template.needs ? (
        <p className="text-muted-foreground text-xs">{template.needs}</p>
      ) : null}
    </div>
  );
}
