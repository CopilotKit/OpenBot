import { QueryClient } from "@tanstack/react-query";
import { isRedirect } from "@tanstack/react-router";

/** What a redirect thrown by a route's `beforeLoad` says: where it sends the person. */
export type RedirectTarget = {
  to?: string;
  params?: unknown;
  search?: unknown;
  hash?: string;
  replace?: boolean;
};

type RouteWithBeforeLoad = { options: { beforeLoad?: unknown } };

/**
 * Runs a route's `beforeLoad` as the router runs it, and returns where it redirects, or undefined
 * where it lets the page open.
 *
 * As the router runs it: awaited, since a `beforeLoad` may ask something first (a Bot's old pages
 * ask whether the new design is offered), and with the context the app's router always gives
 * (src/router-context.ts, given in main.tsx): a query client, here a new empty one unless the test
 * gives its own context. With no organization signed in and nothing cached, `redesignOffered` and
 * the gates like it are closed, so the old address's own place is what's checked.
 *
 * Anything thrown that isn't a redirect is thrown again, so a `beforeLoad` that breaks (a context it
 * reads and wasn't given, a read that fails) fails the test with its own error, never as "didn't
 * redirect".
 */
export async function redirectOf(
  route: RouteWithBeforeLoad,
  input: Record<string, unknown> = {},
): Promise<RedirectTarget | undefined> {
  const beforeLoad = route.options.beforeLoad as
    | ((input: unknown) => unknown)
    | undefined;
  if (!beforeLoad) return undefined;
  try {
    await beforeLoad({
      context: { queryClient: new QueryClient() },
      params: {},
      search: {},
      location: { pathname: "/", search: {}, hash: "", href: "/" },
      ...input,
    });
  } catch (thrown) {
    if (isRedirect(thrown)) return thrown.options as RedirectTarget;
    throw thrown;
  }
  return undefined;
}
