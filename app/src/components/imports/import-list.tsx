import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import React from "react";
import { HarnessMark } from "@/components/agents/harness-mark";
import { IconChevronRight, IconDownload } from "@/components/icons";
import { importSource } from "@/components/imports/sources";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import type { AssistantImport } from "@/lib/api/generated/model";
import { importListQueryOptions } from "@/lib/imports/queries";
import { importDate, importTitle, statusSaid } from "@/lib/imports/words";
import { loadFailure } from "@/lib/load-failure";
import { NotReadYet, valueUnknown } from "@/lib/value-unknown";

/** An import's source on its row's tile: the assistant's mark, or a plain import glyph. */
export function ImportMark({
  one,
}: {
  one: Pick<AssistantImport, "source" | "sourceName">;
}) {
  const source = one.source ? importSource(one.source) : undefined;
  return (
    <ItemMedia variant="icon">
      {source?.mark ? (
        <HarnessMark id={source.mark} name={source.name} />
      ) : (
        <IconDownload />
      )}
    </ItemMedia>
  );
}

/** One import in the list: where from, how it went, and when. Opens what it brought. */
function ImportRow({ one }: { one: AssistantImport }) {
  return (
    <Item
      data-import-status={one.status}
      render={
        <Link params={{ importId: one.id }} to="/settings/imports/$importId" />
      }
      size="sm"
    >
      <ImportMark one={one} />
      <ItemContent>
        <ItemTitle>{importTitle(one)}</ItemTitle>
        <ItemDescription>{statusSaid(one)}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <span className="text-muted-foreground text-sm tabular-nums">
          {importDate(one.createdAt)}
        </span>
        <IconChevronRight className="size-4 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/**
 * The person's imports, newest first, each opening what it brought. Nothing before the first: the
 * sources above are how one starts, so an empty list would only say so again.
 */
export function ImportsSection() {
  const imports = useQuery(importListQueryOptions());
  // Not drawn with no imports, so nothing while on its way; unreadable says so instead.
  if (imports.isPending)
    return valueUnknown(imports) ? (
      <PageSection title="Your imports">
        <NotReadYet
          className="mt-2"
          loading="Loading your imports"
          read={imports}
          said="Couldn't load your imports. Try again in a moment."
        />
      </PageSection>
    ) : null;
  if (imports.error)
    return (
      <PageSection title="Your imports">
        <p className="mt-2 text-destructive text-sm" role="alert">
          {loadFailure(
            imports.error,
            "Couldn't load your imports. Try again in a moment.",
          )}
        </p>
      </PageSection>
    );
  if (imports.data.length === 0) return null;
  return (
    <PageSection title="Your imports">
      <PageRows>
        {imports.data.map((one, index) => (
          <React.Fragment key={one.id}>
            {index > 0 ? <Separator /> : null}
            <ImportRow one={one} />
          </React.Fragment>
        ))}
      </PageRows>
    </PageSection>
  );
}
