import {
  IconChevronLeft,
  IconChevronRight,
  IconHistory,
  IconSelector,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ArtifactVersion } from "@/lib/artifacts/queries";
import { authorName } from "@/lib/artifacts/words";
import { relativeTime } from "@/lib/relative-time";

/**
 * Which version is on screen, and the way to every other: back and forward a version at a time, or
 * straight to any of them from the list, each with who made it, when, and what changed. Under it,
 * who made the one on screen and their note, except `compact`, in a header row with no room for a
 * second line: there the list says it.
 */
export function VersionBar({
  shown,
  latest,
  versions,
  me,
  onShow,
  compact = false,
}: {
  shown: number;
  latest: number;
  /** Newest first. Undefined while the list is on its way: the stepper still steps. */
  versions: readonly ArtifactVersion[] | undefined;
  me: string | undefined;
  /** Show a version; undefined follows the newest. */
  onShow: (version: number | undefined) => void;
  /** One line, no "who made it" under the stepper. */
  compact?: boolean;
}) {
  const current = versions?.find((one) => one.number === shown);
  const go = (version: number) =>
    onShow(version >= latest ? undefined : version);
  return (
    <div
      className="flex min-w-0 flex-col gap-0.5"
      data-slot="artifact-version-bar"
    >
      <div className="flex items-center gap-1">
        <Button
          aria-label="Previous version"
          disabled={shown <= 1}
          onClick={() => go(shown - 1)}
          size="icon-sm"
          variant="ghost"
        >
          <IconChevronLeft />
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={`Version ${shown} of ${latest}. Choose a version`}
                className="tabular-nums"
                size="sm"
                variant="ghost"
              />
            }
          >
            <IconHistory data-icon="inline-start" />v{shown} of {latest}
            <IconSelector
              data-icon="inline-end"
              className="text-muted-foreground"
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-72">
            <DropdownMenuGroup>
              <DropdownMenuLabel>Versions</DropdownMenuLabel>
              <DropdownMenuRadioGroup
                onValueChange={(value) => go(Number(value))}
                value={String(shown)}
              >
                {(versions ?? []).map((one) => (
                  <DropdownMenuRadioItem
                    className="items-start"
                    key={one.number}
                    value={String(one.number)}
                  >
                    <span className="w-7 shrink-0 font-medium tabular-nums">
                      v{one.number}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">
                        {one.note ??
                          (one.restoredFrom
                            ? `Restored v${one.restoredFrom}`
                            : authorName(one.author, me))}
                      </span>
                      <span className="block truncate text-muted-foreground text-xs">
                        {authorName(one.author, me)} ·{" "}
                        {relativeTime(one.createdAt)}
                      </span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button
          aria-label="Next version"
          disabled={shown >= latest}
          onClick={() => go(shown + 1)}
          size="icon-sm"
          variant="ghost"
        >
          <IconChevronRight />
        </Button>
      </div>
      {current && !compact ? (
        <p className="truncate px-1 text-muted-foreground text-xs">
          <span className="text-foreground">
            {authorName(current.author, me)}
          </span>
          {" · "}
          <time dateTime={current.createdAt}>
            {relativeTime(current.createdAt)}
          </time>
          {/* A restore's note says what it restored ("Restored version 1"): one or the other, never both. */}
          {current.note
            ? ` · ${current.note}`
            : current.restoredFrom
              ? ` · Restored v${current.restoredFrom}`
              : null}
        </p>
      ) : null}
    </div>
  );
}
