import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { HeldOutGate } from "@/components/auth/company-sign-in-page";
import {
  beingDeleted,
  forgetBeingDeleted,
} from "@/lib/account-deletion/being-deleted";
import { personalAiConnectionInQueryOptions } from "@/lib/ai-connection/queries";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { ListOrganizationsResponse } from "@/lib/api/generated/organizations/organizations.zod";
import { currentHold, releaseHold } from "@/lib/auth/held-out";
import { importListInQueryOptions } from "@/lib/moves/queries";
import { useMovedElsewhere } from "@/lib/moves/use-moved-elsewhere";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { nativeFetch, pageFetch } from "./page-fetch";
import { settleReactWork } from "./settle-react-work";

/**
 * Ines is in Harbor Legal and in her own organization. Harbor suspends her, or requires signing in through her company.
 * Working in her own organization, the app still asks Harbor for her moves (`useMovedElsewhere`), and Harbor's refusal
 * blocked the whole app, though her own organization answered everything. Only a refusal from the organization she works
 * in may do that.
 *
 * The app's own query client, with its own error handler, against a real HTTP server on this computer.
 */
const NativeResponse = globalThis.Response;
const HARBOR = { id: "org_harbor", slug: "harbor", name: "Harbor Legal" };
const OWN = { id: "org_ines", slug: "ines", name: "Ines's organization" };

const HOLDS = [
  { code: "MEMBERSHIP_SUSPENDED", heading: "Your access is paused" },
  { code: "SSO_REQUIRED", heading: "Sign in with your company" },
];

let openbot: ReturnType<typeof Bun.serve>;
/** The organization her session works in. */
let active: string;
/** The code Harbor refuses her every request with. */
let refusal: string;
let requests: string[];

const json = (body: unknown, status = 200) =>
  new NativeResponse(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

function answer(request: Request): Response {
  const path = new URL(request.url).pathname;
  requests.push(path);
  if (path.startsWith(`/api/v2/organizations/${HARBOR.id}/`)) {
    // The deployment's facts, so that what is refused first is the read of her moves.
    if (!path.endsWith("/deployment"))
      return json(
        { status: 403, code: refusal, detail: `Refused: ${refusal}` },
        403,
      );
  }
  if (path.endsWith("/deployment"))
    return json(
      GetDeploymentResponse.parse({
        ...getGetDeploymentResponseMock(),
        edition: "team",
        hostedSignIn: true,
      }),
    );
  if (path === "/api/v2/people/me/organizations")
    return json(
      ListOrganizationsResponse.parse({
        organizations: [
          { ...HARBOR, role: "member", personal: false },
          { ...OWN, role: "owner", personal: true },
        ].map((one) => ({ ...one, active: one.id === active })),
        canCreate: true,
        nextCursor: null,
      }),
    );
  if (path === `/api/v2/organizations/${OWN.id}/imports`)
    return json({ items: [], nextCursor: null });
  return json({ status: 404, code: "NOT_FOUND", detail: "Not found." }, 404);
}

beforeAll(() => {
  openbot = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
  GlobalRegistrator.register({ url: `http://127.0.0.1:${openbot.port}/` });
});
beforeEach(() => {
  releaseHold();
  forgetBeingDeleted();
  active = OWN.id;
  requests = [];
  setCurrentOrganization(undefined);
  queryClient.clear();
  globalThis.fetch = pageFetch();
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  queryClient.clear();
  releaseHold();
  forgetBeingDeleted();
  globalThis.fetch = nativeFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
  openbot.stop(true);
  setCurrentOrganization("default");
});

function Home() {
  const moved = useMovedElsewhere();
  return <p>{moved ? "Moved elsewhere" : "The app"}</p>;
}

function openApp() {
  return render(
    <QueryClientProvider client={queryClient}>
      <HeldOutGate>
        <Home />
      </HeldOutGate>
    </QueryClientProvider>,
  );
}

/** Harbor was asked for her moves, and its refusal has reached the query client. */
async function harborRefused() {
  await waitFor(() =>
    expect(
      queryClient.getQueryState(importListInQueryOptions(HARBOR.id).queryKey)
        ?.status,
    ).toBe("error"),
  );
  await act(settleReactWork);
  expect(requests).toContain(`/api/v2/organizations/${HARBOR.id}/imports`);
}

for (const { code, heading } of HOLDS) {
  test(`${code} from another of her organizations leaves the app open in the one she works in`, async () => {
    refusal = code;
    const view = openApp();
    await harborRefused();
    expect(currentHold()).toBeUndefined();
    expect(view.getByText("The app")).toBeTruthy();
  });

  test(`${code} from the organization she works in still blocks the app`, async () => {
    refusal = code;
    active = HARBOR.id;
    const view = openApp();
    await view.findByRole("heading", { name: heading });
    expect(currentHold()?.refusal).toBe(`Refused: ${code}`);
    expect(view.queryByText("The app")).toBeNull();
  });

  test(`${code} to the read of her AI connection in another organization blocks nothing`, async () => {
    refusal = code;
    setCurrentOrganization(OWN.id);
    await expect(
      queryClient.fetchQuery(personalAiConnectionInQueryOptions(HARBOR.id)),
    ).rejects.toMatchObject({ code });
    expect(currentHold()).toBeUndefined();
  });
}

test("her account being deleted is hers everywhere: another organization's refusal for it still shows it", async () => {
  refusal = "ACCOUNT_PENDING_DELETION";
  openApp();
  await harborRefused();
  expect(beingDeleted()).toBe(true);
});
