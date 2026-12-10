import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { HarnessMark } from "@/components/agents/harness-mark";
import { IconDownload } from "@/components/icons";
import { ExportDrop } from "@/components/imports/export-drop";
import { importSource } from "@/components/imports/sources";
import {
  PageEmpty,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_authed/settings/import_/$source")({
  component: ImportSourcePage,
});

const BACK = {
  label: "Import",
  linkProps: { to: "/settings/import" } as const,
};

/**
 * One source's import: how to get its export (the source's own steps, `sources/<id>.tsx`), then the
 * place to add the file. Back is held while a file is going up, since leaving would stop it.
 */
function ImportSourcePage() {
  const { source: id } = Route.useParams();
  const source = importSource(id);
  const [sending, setSending] = useState(false);

  if (!source)
    return (
      <PageShell backButton={BACK} title="Import">
        <PageEmpty
          action={
            <Button
              render={<Link to="/settings/import" />}
              size="sm"
              variant="outline"
            >
              See where you can import from
            </Button>
          }
          icon={IconDownload}
          title="Nothing to import from here"
        >
          OpenBot can't import from this place yet.
        </PageEmpty>
      </PageShell>
    );

  return (
    <PageShell
      backButton={{ ...BACK, disabled: sending }}
      description={source.description}
      media={
        source.mark ? (
          <HarnessMark className="size-8" id={source.mark} name={source.name} />
        ) : undefined
      }
      title={source.title ?? `Import from ${source.name}`}
    >
      {source.file ? (
        <>
          <PageSection title="Get your export">
            <div className="mt-2">
              <source.Steps />
            </div>
          </PageSection>
          <PageSection title="Add your export">
            <ExportDrop onSendingChange={setSending} source={source} />
          </PageSection>
        </>
      ) : (
        // A source with no file (pasting an answer) lays out its own sections.
        <source.Steps />
      )}
    </PageShell>
  );
}
