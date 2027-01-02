import { createFileRoute, Link } from "@tanstack/react-router";
import React from "react";
import { HarnessMark } from "@/components/agents/harness-mark";
import {
  IconChevronRight,
  IconCode,
  IconDownload,
  IconMemory,
  IconPlug,
} from "@/components/icons";
import { ImportsSection } from "@/components/imports/import-list";
import { ImportReminderSection } from "@/components/imports/import-reminder";
import { IMPORT_SOURCES } from "@/components/imports/sources";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { SettingsLinkRow } from "@/components/settings/settings-link-row";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useRedesignDrawn } from "@/lib/redesign-drawn";

/** The source that brings memory alone, which the new design lists apart as Memory only. */
const MEMORY_ONLY = "memory-prompt";

export const Route = createFileRoute("/_authed/settings/import")({
  component: ImportPage,
});

/**
 * IMPORT: bringing a person's history over from another assistant.
 *
 * As Gemini's Import chats does it (support.google.com/gemini/answer/16868299): the person asks the
 * other assistant for its export and adds the file here. Every conversation comes in marked where it
 * came from, can be found by search and carried on with a Bot. Importing a newer export later adds
 * the new conversations and brings changed ones up to date, and never makes one twice.
 *
 * Three sections: where to import from (each source a screen of its own with its steps and the
 * place to add the file), the imports made so far, and the reminder to import again.
 */
function ImportPage() {
  const drawn = useRedesignDrawn();
  /*
   * The new design puts memory on its own ("Memory only") and adds what else comes over after a
   * move: connectors to connect again, and coding agents, which OpenBot Desktop keeps in step.
   */
  const sources = drawn
    ? IMPORT_SOURCES.filter((source) => source.id !== MEMORY_ONLY)
    : IMPORT_SOURCES;
  const memory = IMPORT_SOURCES.find((source) => source.id === MEMORY_ONLY);
  return (
    <PageShell
      description="Bring your conversations and setup over from another assistant. Import again later to add what's new."
      title="Import"
    >
      <PageSection title="Import from">
        <PageRows>
          {sources.map((source, index) => (
            <React.Fragment key={source.id}>
              {index > 0 ? <Separator /> : null}
              <Item
                render={
                  <Link
                    params={{ source: source.id }}
                    to="/settings/import/$source"
                  />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  {source.mark ? (
                    <HarnessMark id={source.mark} name={source.name} />
                  ) : (
                    <IconDownload />
                  )}
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{source.name}</ItemTitle>
                  <ItemDescription>{source.description}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 text-muted-foreground" />
                </ItemActions>
              </Item>
            </React.Fragment>
          ))}
        </PageRows>
      </PageSection>
      {drawn && memory ? (
        <PageSection title="Memory only">
          <PageRows>
            <SettingsLinkRow
              description={memory.description}
              icon={IconMemory}
              link={{
                to: "/settings/import/$source",
                params: { source: memory.id },
              }}
              title="Import facts"
            />
          </PageRows>
        </PageSection>
      ) : null}
      {drawn ? (
        <PageSection title="Connections">
          <PageRows>
            <SettingsLinkRow
              icon={IconPlug}
              link={{ to: "/reconnect" }}
              title="Reconnect after a move"
            />
            <Separator />
            <SettingsLinkRow
              icon={IconCode}
              link={{ to: "/settings/computer/coding-agents" }}
              title="Coding agents"
              value="Desktop"
            />
          </PageRows>
        </PageSection>
      ) : null}
      <ImportsSection />
      <ImportReminderSection />
    </PageShell>
  );
}
