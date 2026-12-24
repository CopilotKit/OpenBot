import { createFileRoute } from "@tanstack/react-router";
import { DesktopReturn } from "@/components/desktop/desktop-return";
import { searchTextEntry } from "@/lib/search-text";

/**
 * Where an app's sign-in started in OpenBot Desktop comes back to, in the person's own browser. Not
 * behind sign-in: that browser is not the window, and the personal edition only admits requests
 * carrying its install's token, which only the window has. See `DesktopReturn`.
 */
export const Route = createFileRoute("/desktop-return")({
  /*
   * `status` is the broker's own report, added to the address on the way back (`success` or
   * `failed`), or the server's callback saying it failed. It decides only what the page says; the
   * window confirms the account itself. `reason`, `code` and `ref` say which step failed, as codes
   * (lib/connections/connect-failure.ts).
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    app?: string;
    status?: string;
    reason?: string;
    code?: string;
    ref?: string;
  } => ({
    ...searchTextEntry("app", search.app),
    ...searchTextEntry("status", search.status),
    ...searchTextEntry("reason", search.reason),
    ...searchTextEntry("code", search.code),
    ...searchTextEntry("ref", search.ref),
  }),
  component: function DesktopReturnRoute() {
    const { app, status, reason, code, ref } = Route.useSearch();
    return (
      <DesktopReturn
        app={app}
        status={status}
        failure={reason ? { reason, code, ref } : undefined}
      />
    );
  },
});
