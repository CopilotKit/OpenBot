import { createFileRoute, useSearch } from "@tanstack/react-router";
import { McpAllowlistSection } from "@/components/admin/controls/mcp-allowlist-section";
import { OpenAppsSection } from "@/components/admin/controls/open-apps-section";
import { PluginsListPage } from "@/components/manage/plugins-list-page";
import { searchText, searchTextEntry } from "@/lib/search-text";

export const Route = createFileRoute("/_authed/admin/plugins/")({
  component: AdminPluginsPage,
  /*
   * `?request=` is the request a notice about it opens: the push, the email, the Slack or Teams
   * message and OpenBot's own notice all link here with it. Its row is scrolled to and marked.
   */
  validateSearch: (search: Record<string, unknown>): { request?: string } =>
    searchTextEntry("request", search.request),
});

/**
 * The apps and servers, then Giving apps (open or locked down), then Connectors: the allowlist of
 * the apps Bots may call.
 */
function AdminPluginsPage() {
  // Not strict, so the page reads it under whichever route draws it.
  const request = searchText(
    (useSearch({ strict: false }) as { request?: unknown }).request,
  );
  return (
    <PluginsListPage request={request}>
      <OpenAppsSection />
      <McpAllowlistSection />
    </PluginsListPage>
  );
}
