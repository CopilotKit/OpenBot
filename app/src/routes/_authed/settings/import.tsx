import { createFileRoute, Link } from "@tanstack/react-router";
import React from "react";
import { HarnessMark } from "@/components/agents/harness-mark";
import { IconChevronRight, IconDownload } from "@/components/icons";
import { ImportsSection } from "@/components/imports/import-list";
import { ImportReminderSection } from "@/components/imports/import-reminder";
import { IMPORT_SOURCES } from "@/components/imports/sources";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";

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
  return (
    <PageShell
      description="Bring your conversations and setup over from another assistant. Import again later to add what's new."
      title="Import"
    >
      <PageSection title="Import from">
        <PageRows>
          {IMPORT_SOURCES.map((source, index) => (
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
      <ImportsSection />
      <ImportReminderSection />
    </PageShell>
  );
}
