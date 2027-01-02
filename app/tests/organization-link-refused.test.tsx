import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { Toaster } from "@/components/ui/toast";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { openLinkedOrganization } from "@/lib/organizations/link-organization";
import {
  type OwnOrganizations,
  ownOrganizationsQueryOptions,
} from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";
import { problem, requestOf } from "./learning-api";
import { settleReactWork } from "./settle-react-work";

setDefaultTimeout(15_000);

/**
 * A link that names another of the person's organizations opens there (the signed-in gate,
 * routes/_authed.tsx, through `openLinkedOrganization`). When the switch it asks for is refused:
 *
 * - refused "not now" (429, `Retry-After`), it is asked again on the app's one rule and the link
 *   opens where it points;
 * - refused for good, the person is told why in the server's own sentence, in the toast the account
 *   menu's switch says it in, and the page opens where they already work.
 *
 * FOUND IN AN AUDIT OF REFUSED REQUESTS (Jan 2027): either refusal opened the link in the
 * organization the person was in, with nothing said, so what it pointed to read as not there.
 *
 * Through the real gate function, the real client and the real query client, to a stand-in at the
 * API's address answering as the server does (problem details; 429 with `Retry-After` in seconds).
 */

const BUSY_SAID =
  "You're sending more requests than OpenBot can take at once. Try again in a second.";
const REFUSED_SAID = "You can't work in Acme right now. Ask one of its admins.";

const NativeResponse = globalThis.Response;
const SET_ACTIVE = "POST /api/auth/organization/set-active";

/** What each path answers next, in order; the last one stays. */
let answers: Record<string, (() => Response)[]>;
let asked: Record<string, number>;
const originalFetch = globalThis.fetch;

function serve(path: string, ...next: (() => Response)[]) {
  answers[path] = next;
}

function tooMany(retryAfterSeconds: number): Response {
  const refused = problem(429, BUSY_SAID, "RATE_LIMITED");
  return new NativeResponse(refused.body, {
    status: 429,
    headers: {
      "content-type": "application/problem+json",
      "retry-after": String(retryAfterSeconds),
    },
  });
}

const theirs: OwnOrganizations = {
  canCreate: true,
  currentId: "org_own",
  organizations: [
    {
      id: "org_own",
      slug: "own",
      name: "Own",
      personal: true,
      role: "owner",
      active: true,
    },
    {
      id: "org_acme",
      slug: "acme",
      name: "Acme",
      personal: false,
      role: "member",
      active: false,
    },
  ],
};

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.test/" }));
beforeEach(() => {
  answers = {};
  asked = {};
  queryClient.clear();
  setCurrentOrganization("org_own");
  queryClient.setQueryData(ownOrganizationsQueryOptions().queryKey, theirs);
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init);
      const key = `${request.method} ${request.path}`;
      asked[key] = (asked[key] ?? 0) + 1;
      const queue = answers[key];
      if (!queue || queue.length === 0)
        return problem(404, "Not found.", "NOT_FOUND");
      const answer = queue.length > 1 ? queue.shift() : queue[0];
      return (answer as () => Response)();
    },
    { preconnect: () => undefined },
  );
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  globalThis.fetch = originalFetch;
  queryClient.clear();
  setCurrentOrganization(undefined);
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

test("a link's switch refused 429 waits the Retry-After, asks again, and opens where the link points", async () => {
  serve(
    SET_ACTIVE,
    () => tooMany(1),
    () => NativeResponse.json({}),
  );
  const followed = await openLinkedOrganization(queryClient, "acme");
  expect(followed).toBe("here");
  expect(asked[SET_ACTIVE]).toBe(2);
  expect(currentOrganizationId()).toBe("org_acme");
});

test("a link's switch refused for good says the server's own sentence, and the page opens where the person works", async () => {
  const view = render(<Toaster />);
  serve(SET_ACTIVE, () => problem(403, REFUSED_SAID, "FORBIDDEN"));
  const followed = await openLinkedOrganization(queryClient, "acme");
  expect(followed).toBe("none");
  expect(currentOrganizationId()).toBe("org_own");
  // The toast's title, and the live region that reads it out.
  expect((await view.findAllByText(REFUSED_SAID)).length).toBeGreaterThan(0);
});
