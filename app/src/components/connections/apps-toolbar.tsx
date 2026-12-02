import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { IconPlus, IconSearch } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { PluginsProvider } from "@/lib/plugins/provider-vocabulary";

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

export function AppsNavigation({
  provider,
  browsing,
}: {
  provider: PluginsProvider | null;
  browsing?: boolean;
}) {
  return (
    <Tabs
      render={<nav aria-label="App pages" />}
      value={browsing ? "browse" : "yours"}
    >
      <TabsList variant="line">
        <TabsTrigger
          nativeButton={false}
          render={
            <Link
              activeOptions={{ exact: true }}
              aria-current={!browsing ? "page" : undefined}
              to="/connections"
              search={{}}
            />
          }
          value="yours"
        >
          Your apps
        </TabsTrigger>
        <TabsTrigger
          data-testid="account-browse"
          nativeButton={false}
          render={
            <Link
              aria-current={browsing ? "page" : undefined}
              {...browseAppsLink(provider)}
            />
          }
          value="browse"
        >
          Browse apps
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}

export function AppsToolbar({
  search,
  onSearch,
  mayAdd,
  ref,
  count,
  placeholder = "Search apps",
  children,
}: {
  search: string;
  onSearch: (value: string) => void;
  mayAdd: boolean;
  ref?: React.Ref<HTMLDivElement>;
  count?: string;
  placeholder?: string;
  children?: ReactNode;
}) {
  return (
    <div
      ref={ref}
      className="sticky top-0 z-10 border-b bg-background py-2 [nav+&]:mt-0!"
    >
      <div className="flex items-center gap-2">
        <InputGroup className="min-w-0 flex-1">
          <InputGroupAddon>
            <IconSearch aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            type="text"
            aria-label="Search apps"
            placeholder={placeholder}
            value={search}
            onChange={(event) => onSearch(event.target.value)}
          />
        </InputGroup>
        {count && (
          <span className="text-muted-foreground text-xs tabular-nums">
            {count}
          </span>
        )}
        {mayAdd && (
          <Button render={<Link to="/connections/new" />}>
            <IconPlus />
            Add custom MCP
          </Button>
        )}
      </div>
      {children}
    </div>
  );
}
