import { QueryClient, type QueryClientConfig } from "@tanstack/react-query";

/**
 * A browser fixture's own query client, set where the page's `still` looks for one
 * (`window.__TANSTACK_QUERY_CLIENT__`, ./page-still.ts), so a screen it draws is measured only once
 * its reads have settled, as a screen drawn with the app's client is (query-client.ts sets that one).
 * A fixture that made its own `new QueryClient` hid its reads from `still`, which then called a screen
 * still while a read was on its way. ./still-sees-reads.test.ts fails on a browser fixture that makes
 * one any other way.
 */
export class WatchedQueryClient extends QueryClient {
  constructor(config?: QueryClientConfig) {
    super(config);
    if (typeof window !== "undefined")
      (
        window as { __TANSTACK_QUERY_CLIENT__?: QueryClient }
      ).__TANSTACK_QUERY_CLIENT__ = this;
  }
}
