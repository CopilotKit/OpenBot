import { Link, useLocation } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { IconSearch } from "@/components/icons";
import { InputGroupAddon } from "@/components/ui/input-group";
import { SearchInput } from "@/components/ui/search-input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { PluginsProvider } from "@/lib/plugins/provider-vocabulary";

declare module "@tanstack/react-router" {
  interface HistoryState {
    appsSearch?: string;
  }
}

export function useAppsSearch() {
  const fromApps = useLocation({
    select: (location) => location.state.appsSearch,
  });
  return useState(fromApps ?? "");
}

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

/** The views within the Apps tab. */
export function AppsNavigation({
  provider,
  browsing,
  count,
  search,
}: {
  provider: PluginsProvider | null;
  browsing?: boolean;
  count?: number;
  search?: string;
}) {
  return (
    <nav
      aria-label="Connector pages"
      className="flex items-center justify-between gap-2"
    >
      <Tabs value={browsing ? "browse" : "yours"}>
        <TabsList>
          <TabsTrigger
            nativeButton={false}
            render={
              <Link
                activeOptions={{ exact: true }}
                aria-current={!browsing ? "page" : undefined}
                to="/connections"
                search={{}}
                state={{ appsSearch: search }}
              />
            }
            value="yours"
          >
            Your connectors
          </TabsTrigger>
          <TabsTrigger
            data-testid="account-browse"
            nativeButton={false}
            render={
              <Link
                aria-current={browsing ? "page" : undefined}
                {...browseAppsLink(provider)}
                state={{ appsSearch: search }}
              />
            }
            value="browse"
          >
            Browse connectors
          </TabsTrigger>
        </TabsList>
      </Tabs>
      {count !== undefined && (
        <span className="text-muted-foreground text-xs tabular-nums">
          {count} {count === 1 ? "connector" : "connectors"}
        </span>
      )}
    </nav>
  );
}

/**
 * A list's search row, stuck to the top as the list scrolls under it, with a count of what it
 * shows and any filters beneath it.
 */
export function AppsToolbar({
  search,
  onSearch,
  ref,
  count,
  label = "Search connectors",
  placeholder = "Search connectors",
  children,
}: {
  search: string;
  onSearch: (value: string) => void;
  ref?: React.Ref<HTMLDivElement>;
  count?: string;
  /** What the search box is called to a screen reader. */
  label?: string;
  placeholder?: string;
  children?: ReactNode;
}) {
  return (
    <div
      className="sticky top-0 z-10 border-b bg-background py-2"
      data-sticky-head=""
      ref={ref}
    >
      <div className="flex items-center gap-2">
        <SearchInput
          aria-label={label}
          className="min-w-0 flex-1"
          placeholder={placeholder}
          value={search}
          onChange={(event) => onSearch(event.target.value)}
        >
          <InputGroupAddon>
            <IconSearch aria-hidden="true" />
          </InputGroupAddon>
        </SearchInput>
        {count && (
          <span className="text-muted-foreground text-xs tabular-nums">
            {count}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}
