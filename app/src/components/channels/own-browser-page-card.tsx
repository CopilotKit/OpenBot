import { IconBrowser, IconExternalLink, IconWorld } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { type OwnBrowserPage, readableAddress } from "@/lib/own-browser/answer";

/**
 * A page a Bot opened, read, clicked or typed in, in the person's own signed-in browser, as it sits in
 * the conversation.
 *
 * WHAT IT IS FOR. The Bot worked in the person's everyday browser, where they are signed in, so the
 * card says which page, on which site, and that it was their browser, not the Bot's own: the
 * page's title, its address, and what was done there ("Read a page in your browser"). Open takes
 * them to the address. The page's text is never shown: it is theirs and already in their browser.
 *
 * Drawn from the call's stored answer alone, so a reopened conversation draws the same card. One card
 * the width of the column up to a comfortable reading width, with the border, fill and corners a sent
 * file's card has (`SentFileCard`), its parts stacked for the narrow column.
 *
 * @deprecated No Bot is offered the own-browser tools any more (lib/own-browser/answer.ts). Kept only
 * to draw a call a conversation already holds.
 */
export function OwnBrowserPageCard({
  page,
  did,
}: {
  page: OwnBrowserPage;
  /** What was done there, in the step's own words: "Read a page in your browser". */
  did: string;
}) {
  const { host, path } = readableAddress(page.url);
  const title = page.title || host;
  return (
    <Card className="my-2 w-full max-w-sm overflow-hidden">
      <figure aria-label={`${did}: ${title}`} className="flex flex-col">
        <div className="flex items-center gap-3 p-5">
          <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
            <IconWorld aria-hidden className="size-5" />
          </span>
          <span className="min-w-0 flex-1">
            {/* `title` because a long title or address is cut, not wrapped, in the narrow column. */}
            <span
              className="block truncate font-semibold text-sm"
              title={title}
            >
              {title}
            </span>
            <span
              className="block truncate text-muted-foreground text-xs"
              title={page.url}
            >
              {host}
              {path ? <span className="opacity-70">{path}</span> : null}
            </span>
          </span>
          <Button
            aria-label={`Open ${title}`}
            nativeButton={false}
            render={
              <a href={page.url} rel="noopener noreferrer" target="_blank" />
            }
            size="sm"
            variant="outline"
          >
            <IconExternalLink data-icon="inline-start" />
            <span className="max-sm:sr-only">Open</span>
          </Button>
        </div>
        <figcaption className="flex items-center gap-1.5 border-border border-t px-5 py-3 text-muted-foreground text-xs">
          <IconBrowser aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 truncate">{did}</span>
        </figcaption>
      </figure>
    </Card>
  );
}
