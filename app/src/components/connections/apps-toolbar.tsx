import type { ReactNode } from "react";
import { IconSearch } from "@/components/icons";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import type { PluginsProvider } from "@/lib/plugins/provider-vocabulary";
import { cn } from "@/lib/utils";

export function browseAppsLink(provider: PluginsProvider | null) {
  if (!provider)
    return {
      to: "/connections" as const,
      search: { view: "catalogue" as const },
    };
  return {
    to:
      provider === "arcade"
        ? ("/connections/browse/arcade" as const)
        : ("/connections/browse/composio" as const),
  };
}

/**
 * A list's search row, stuck to the top as the list scrolls under it, with a count of what it
 * shows and, beneath, any filters. The Apps pages draw it, and so does the Bots page's Templates
 * tab, so a library's search reads the same wherever it is.
 */
export function AppsToolbar({
  search,
  onSearch,
  ref,
  count,
  label = "Search apps",
  placeholder = "Search apps",
  narrow = false,
  ruled = !narrow,
  children,
}: {
  search: string;
  onSearch: (value: string) => void;
  ref?: React.Ref<HTMLDivElement>;
  count?: string;
  /** What the search box is called to a screen reader. */
  label?: string;
  placeholder?: string;
  /**
   * The Apps page's: the search box 240px wide, as the design draws it, and the count at the row's
   * far end, with no line under the row. A phone's box takes the row.
   */
  narrow?: boolean;
  /**
   * A line under the row, parting it from the list as the list scrolls under it. Browse apps has
   * none, as the design draws it: its category chips lead straight into Popular apps.
   */
  ruled?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      ref={ref}
      className={cn(
        "sticky top-0 z-10 bg-background py-2",
        ruled && "border-b",
      )}
    >
      <div className="flex items-center gap-2">
        <InputGroup
          className={cn("min-w-0 flex-1", narrow && "sm:w-60 sm:flex-none")}
        >
          <InputGroupAddon>
            <IconSearch aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            type="text"
            aria-label={label}
            placeholder={placeholder}
            value={search}
            onChange={(event) => onSearch(event.target.value)}
          />
        </InputGroup>
        {count && (
          <span
            className={cn(
              "text-muted-foreground text-xs tabular-nums",
              narrow && "ml-auto shrink-0",
            )}
          >
            {count}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}
