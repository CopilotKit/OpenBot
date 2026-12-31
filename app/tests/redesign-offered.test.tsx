/**
 * Whether the app draws the new design: only where the server says `redesign: true` on getDeployment
 * for the organization in use. An older server says nothing, and a server that hasn't offered it here
 * says false: both keep today's design, with no `data-redesign` on the page for the new design's
 * tokens to apply under. The answer is the organization's, so switching organizations asks again
 * rather than carrying the last one's answer over, and the mark comes off when it turns false.
 *
 * The read leaves through the app's real transport and reaches a real HTTP server on this computer,
 * which answers each organization as a server would.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import { redesignQueryOptions } from "@/lib/deployment/queries";
import { RedesignRoot } from "@/lib/deployment/redesign-root";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { nativeFetch, pageFetch } from "./page-fetch";
import { settleReactWork } from "./settle-react-work";

let openbot: ReturnType<typeof Bun.serve>;
const NativeResponse = globalThis.Response;

/** What each organization's getDeployment says about the new design; absent is an older server. */
const OFFERED: Record<string, boolean | undefined> = {
  "in-test-group": true,
  "not-in-test-group": false,
  "older-server": undefined,
};

beforeAll(() => {
  openbot = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const match = new URL(request.url).pathname.match(
        /^\/api\/v2\/organizations\/([^/]+)\/deployment$/,
      );
      if (!match) return new NativeResponse(null, { status: 404 });
      const redesign = OFFERED[match[1] ?? ""];
      return NativeResponse.json({
        edition: "team",
        api: ["v2"],
        ...(redesign === undefined ? {} : { redesign }),
      });
    },
  });
  GlobalRegistrator.register({ url: `http://127.0.0.1:${openbot.port}/` });
  globalThis.fetch = pageFetch();
});
afterEach(cleanup);
afterAll(async () => {
  setCurrentOrganization(undefined);
  globalThis.fetch = nativeFetch;
  await settleReactWork();
  await GlobalRegistrator.unregister();
  openbot.stop(true);
});

test("the new design is offered only where the server offers it to the organization in use", async () => {
  const queries = new QueryClient();
  const offered = async (organization: string) => {
    setCurrentOrganization(organization);
    const options = redesignQueryOptions();
    expect(options.queryKey).toContain(organization);
    return queries.fetchQuery(options);
  };

  expect(await offered("in-test-group")).toBe(true);
  expect(await offered("not-in-test-group")).toBe(false);
  expect(await offered("older-server")).toBe(false);
  // Back to the first organization: its own answer, not the last one read.
  expect(await offered("in-test-group")).toBe(true);
});

test("the page carries data-redesign only while the server offers it, and loses it when it stops", async () => {
  const root = document.documentElement;
  const draw = (organization: string) => {
    setCurrentOrganization(organization);
    const queries = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <QueryClientProvider client={queries}>
        <RedesignRoot />
      </QueryClientProvider>,
    );
  };

  // Not offered, and an older server that says nothing: today's design, never marked.
  for (const organization of ["not-in-test-group", "older-server"]) {
    const drawn = draw(organization);
    await settleReactWork();
    expect(root.hasAttribute("data-redesign")).toBe(false);
    drawn.unmount();
  }

  const drawn = draw("in-test-group");
  await waitFor(() => expect(root.hasAttribute("data-redesign")).toBe(true));
  // Leaving the signed-in app takes the mark with it.
  drawn.unmount();
  expect(root.hasAttribute("data-redesign")).toBe(false);
});
