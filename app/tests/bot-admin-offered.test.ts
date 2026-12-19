/**
 * Whether the app draws anything of Bot Admin: only where the server says `botAdmin: true` on
 * getDeployment for the organization in use. An older server says nothing, and a server that hasn't
 * offered it here says false: both get today's app. The answer is the organization's, so switching
 * organizations asks again rather than carrying the last one's answer over.
 *
 * The read leaves through the app's real transport and reaches a real HTTP server on this computer,
 * which answers each organization as a server would.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient } from "@tanstack/react-query";
import { botAdminQueryOptions } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { nativeFetch, pageFetch } from "./page-fetch";
import { settleReactWork } from "./settle-react-work";

let openbot: ReturnType<typeof Bun.serve>;
const NativeResponse = globalThis.Response;

/** What each organization's getDeployment says about Bot Admin; absent is an older server. */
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
      const botAdmin = OFFERED[match[1] ?? ""];
      return NativeResponse.json({
        edition: "team",
        api: ["v2"],
        ...(botAdmin === undefined ? {} : { botAdmin }),
      });
    },
  });
  GlobalRegistrator.register({ url: `http://127.0.0.1:${openbot.port}/` });
  globalThis.fetch = pageFetch();
});
afterAll(async () => {
  setCurrentOrganization(undefined);
  globalThis.fetch = nativeFetch;
  await settleReactWork();
  await GlobalRegistrator.unregister();
  openbot.stop(true);
});

test("Bot Admin is drawn only where the server offers it to the organization in use", async () => {
  const queries = new QueryClient();
  const offered = async (organization: string) => {
    setCurrentOrganization(organization);
    const options = botAdminQueryOptions();
    expect(options.queryKey).toContain(organization);
    return queries.fetchQuery(options);
  };

  expect(await offered("in-test-group")).toBe(true);
  expect(await offered("not-in-test-group")).toBe(false);
  expect(await offered("older-server")).toBe(false);
  // Back to the first organization: its own answer, not the last one read.
  expect(await offered("in-test-group")).toBe(true);
});
