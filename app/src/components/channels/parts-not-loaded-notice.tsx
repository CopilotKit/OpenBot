import { Link } from "@tanstack/react-router";
import { IconPlugConnectedX } from "@/components/icons";
import { buttonVariants } from "@/components/ui/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
} from "@/components/ui/item";
import {
  type PartsNotLoaded,
  partsNotLoadedFixes,
  partsNotLoadedLine,
} from "@/lib/copilot/parts-not-loaded";
import { cn } from "@/lib/utils";

/**
 * OpenBot's note above what the Bot says next without part of what it usually has, because that
 * part didn't load as the run started (`lib/copilot/parts-not-loaded.ts`): "The Bot went on without
 * your memory and its connectors, because they didn't load." Claude Code says the same of an MCP server
 * that failed to connect and goes on without its tools, with the way to reconnect it
 * (code.claude.com/docs/en/mcp).
 *
 * The app's notice, as `ModelFallbackNotice` draws it: one outlined row, its icon in the media tile,
 * the sentence in the foreground. Muted ink, not a warning: the Bot carries on below it, and every
 * run tries every part again. So it ends by saying nothing needs doing, as Claude Code tells
 * somebody whose server is retrying that they can wait (code.claude.com/docs/en/mcp). Under the sentence, the screen that sets each part up,
 * as small outlined buttons that wrap in the chat's narrow column.
 */
export function PartsNotLoadedNotice({ parts }: { parts: PartsNotLoaded }) {
  const fixes = partsNotLoadedFixes(parts);
  return (
    <Item
      aria-label="Note from OpenBot"
      className="w-full bg-card"
      data-row="parts-not-loaded"
      data-testid="parts-not-loaded-notice"
      role="note"
      size="sm"
      variant="outline"
    >
      <ItemMedia variant="icon">
        <IconPlugConnectedX className="text-muted-foreground" />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemDescription className="line-clamp-none text-foreground text-sm">
          {partsNotLoadedLine(parts)} The Bot will try again by itself, so you
          don't need to do anything.
        </ItemDescription>
        {fixes.length > 0 ? (
          <div className="mt-2 flex flex-wrap gap-2">
            {fixes.map((fix) => (
              <Link
                className={cn(
                  buttonVariants({ size: "sm", variant: "outline" }),
                )}
                key={fix.to}
                to={fix.to}
              >
                {fix.label}
              </Link>
            ))}
          </div>
        ) : null}
      </ItemContent>
    </Item>
  );
}
