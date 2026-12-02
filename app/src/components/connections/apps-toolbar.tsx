import { Link } from "@tanstack/react-router";
import type { ReactNode, Ref } from "react";
import { IconChevronDown, IconPlus, IconSearch } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { PluginsProvider } from "@/lib/plugins/provider-vocabulary";

export function AppsNavigation({
  provider,
  browsing,
}: {
  provider: PluginsProvider;
  browsing?: boolean;
}) {
  /*
   * The two pages as `Tabs`' line tabs, each a link to its route: the active one follows the address,
   * not a click, so `value` is read from the route and nothing sets it. Rendered as the `nav` that
   * `PageShell` spaces tabs by (24px under the title, 32px above what follows).
   */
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
              to={browsePath(provider)}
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

function browsePath(provider: PluginsProvider) {
  return provider === "arcade"
    ? "/connections/browse/arcade"
    : "/connections/browse/composio";
}

/**
 * The toolbar's one filled button. "Add", with what can be added in a menu: an app from the
 * directory, or a custom app by its MCP address. The button used to say "Add custom MCP", which
 * named the rarer of the two and in words most people don't use.
 */
function AddMenu({ browse }: { browse: PluginsProvider | null }) {
  // With nothing to browse (on Browse apps itself, or with no directory), there is one thing to add:
  // a plain button, one press, as before.
  if (!browse) {
    return (
      <Button size="sm" render={<Link to="/connections/new" />}>
        <IconPlus data-icon="inline-start" />
        Add custom app
      </Button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="sm" />}>
        <IconPlus data-icon="inline-start" />
        Add
        <IconChevronDown data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem render={<Link to={browsePath(browse)} />}>
          Browse apps
        </DropdownMenuItem>
        <DropdownMenuItem render={<Link to="/connections/new" />}>
          Custom app (MCP)
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AppsToolbar({
  search,
  onSearch,
  mayAdd,
  browse = null,
  placeholder = "Search apps",
  count,
  ref,
  children,
}: {
  search: string;
  onSearch: (value: string) => void;
  mayAdd: boolean;
  /** The directory "Add" offers to browse, where it isn't the page already open. */
  browse?: PluginsProvider | null;
  placeholder?: string;
  /** How many the list under the search holds ("12 apps"), on the search's own row. */
  count?: ReactNode;
  ref?: Ref<HTMLDivElement>;
  children?: ReactNode;
}) {
  return (
    // Opaque in the panel's own color, so the rows scrolling under the stuck bar don't show through.
    <div ref={ref} className="sticky top-0 z-10 border-b bg-background py-2">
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
        {count ? (
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
            {count}
          </span>
        ) : null}
        {mayAdd && <AddMenu browse={browse} />}
      </div>
      {children}
    </div>
  );
}
