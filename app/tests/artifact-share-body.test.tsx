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
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { ArtifactShareBody } from "@/components/artifacts/share/artifact-share-body";
import {
  getCreateArtifactInviteMockHandler,
  getGetArtifactSharingMockHandler,
  getShareArtifactWithPersonMockHandler,
  getUnshareArtifactWithPersonMockHandler,
} from "@/lib/api/generated/artifact-sharing/artifact-sharing.msw";
import type {
  ArtifactGrantRequest,
  ArtifactSharing,
  CreateArtifactInviteRequest,
} from "@/lib/api/generated/model";
import { queryClient } from "@/query-client";
import { meResponse } from "./accounts-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/*
 * The body of an artifact's Share dialog, against the spec's own handlers keeping one artifact's
 * sharing the way the server does. The person changes a role, removes somebody, invites an outside
 * address whose email didn't go, and somebody who may only view sees the lists without controls.
 */

const ORG = "org_8sQ2";
const ARTIFACT = "6Qm2vX9kLp4Rt8Wz1Nc7Hb";

const SAM = {
  id: "me",
  email: "sam@example.test",
  name: "Sam Rivera",
  image: null,
};
const ALEX = {
  id: "alex",
  email: "alex@example.test",
  name: "Alex Chen",
  image: null,
};

let sharing: ArtifactSharing;
const writes: { line: string; body: unknown }[] = [];

function startingSharing(canShare: boolean): ArtifactSharing {
  return {
    artifactId: ARTIFACT,
    organizationId: ORG,
    url: `https://artifacts.open.bot/${ARTIFACT}`,
    visibility: "private",
    effectiveVisibility: "private",
    owner: SAM,
    access: {
      role: canShare ? "owner" : "viewer",
      source: canShare ? "owner" : "person",
      canEdit: canShare,
      canShare,
      canChangeVisibility: canShare,
      canDelete: canShare,
    },
    people: [
      {
        person: ALEX,
        role: "viewer",
        grantedBy: SAM.id,
        grantedAt: "2026-11-30T10:00:00Z",
      },
    ],
    teams: [],
    invites: [],
    accessRequests: [],
    policy: { publicLinks: "off", outsideInvites: "allowed" },
  };
}

const server = setupServer(
  getGetArtifactSharingMockHandler(() => sharing),
  getShareArtifactWithPersonMockHandler(async ({ request, params }) => {
    const body = (await request.json()) as ArtifactGrantRequest;
    writes.push({ line: `PUT people/${String(params.personId)}`, body });
    sharing = {
      ...sharing,
      people: sharing.people.map((grant) =>
        grant.person.id === params.personId
          ? { ...grant, role: body.role }
          : grant,
      ),
    };
    return sharing;
  }),
  getUnshareArtifactWithPersonMockHandler(({ params }) => {
    writes.push({
      line: `DELETE people/${String(params.personId)}`,
      body: undefined,
    });
    sharing = {
      ...sharing,
      people: sharing.people.filter(
        (grant) => grant.person.id !== params.personId,
      ),
    };
    return sharing;
  }),
  getCreateArtifactInviteMockHandler(async ({ request }) => {
    const body = (await request.json()) as CreateArtifactInviteRequest;
    writes.push({ line: "POST invites", body });
    const invite = {
      id: "inv_1",
      email: body.email,
      role: "viewer",
      status: "pending",
      invitedBy: SAM.id,
      createdAt: "2026-11-30T10:10:00Z",
      expiresAt: "2026-12-07T10:10:00Z",
      acceptedAt: null,
    };
    sharing = { ...sharing, invites: [invite] };
    return {
      invite,
      link: "https://artifacts.open.bot/api/auth/artifacts-host/invite?artifact=x#code=ABCDE",
      code: "ABCDE-FGHIJ-KLMNO-PQRST",
      emailed: false,
      sharing,
    };
  }),
  http.get("*/api/v2/organizations/:organizationId/people/me", () =>
    meResponse({ user: { id: "me", email: SAM.email, role: "member" } }),
  ),
  http.get("*/api/v2/organizations/:organizationId/teams", () =>
    HttpResponse.json({ teams: [], canCreate: false, nextCursor: null }),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(cleanup);
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);
beforeEach(() => {
  writes.length = 0;
  queryClient.clear();
});

function draw() {
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ArtifactShareBody
        artifactId={ARTIFACT}
        organizationId={ORG}
        organizationName="Acme"
      />
    </QueryClientProvider>,
  );
  return { view, person: userEvent.setup({ document }) };
}

test("the owner makes a viewer an editor, and the row shows what the server saved", async () => {
  sharing = startingSharing(true);
  const { view, person } = draw();
  const role = await view.findByRole("combobox", {
    name: "Role for Alex Chen",
  });
  expect(role.textContent).toContain("Viewer");
  await person.click(role);
  await person.click(await view.findByRole("option", { name: "Editor" }));
  await waitFor(() =>
    expect(writes).toEqual([
      { line: "PUT people/alex", body: { role: "editor" } },
    ]),
  );
  await waitFor(() =>
    expect(
      view.getByRole("combobox", { name: "Role for Alex Chen" }).textContent,
    ).toContain("Editor"),
  );

  // Removing them takes them off the list.
  await person.click(view.getByRole("button", { name: "Remove Alex Chen" }));
  await waitFor(() => expect(view.queryByText("Alex Chen")).toBeNull());
  expect(writes[1]).toEqual({ line: "DELETE people/alex", body: undefined });
});

test("public links off: anyone with the link can't be chosen, and the reason is said", async () => {
  sharing = startingSharing(true);
  const { view, person } = draw();
  expect(
    await view.findByText(/An admin turned off public links\./),
  ).toBeTruthy();
  await person.click(view.getByRole("combobox", { name: "Who can open it" }));
  const anyone = await view.findByRole("option", {
    name: "Anyone with the link",
  });
  expect(anyone.getAttribute("aria-disabled")).toBe("true");
  expect(
    view
      .getByRole("option", { name: "Everyone in Acme" })
      .getAttribute("aria-disabled"),
  ).not.toBe("true");
});

test("an invitation whose email didn't go shows its link and code, once", async () => {
  sharing = startingSharing(true);
  const { view, person } = draw();
  await person.type(
    await view.findByRole("textbox", { name: "Email address to invite" }),
    "dana@example.com",
  );
  await person.click(view.getByRole("button", { name: "Invite" }));
  await waitFor(() =>
    expect(writes).toEqual([
      { line: "POST invites", body: { email: "dana@example.com" } },
    ]),
  );
  expect(
    await view.findByText(/The email to dana@example.com wasn't sent/),
  ).toBeTruthy();
  expect(view.getByText("ABCDE-FGHIJ-KLMNO-PQRST")).toBeTruthy();
  expect(await view.findByText("dana@example.com")).toBeTruthy();
});

test("somebody who may only view sees who has access, with no controls", async () => {
  sharing = startingSharing(false);
  const { view } = draw();
  expect(await view.findByText("Alex Chen")).toBeTruthy();
  expect(
    view.queryByRole("combobox", { name: "Role for Alex Chen" }),
  ).toBeNull();
  expect(view.queryByRole("button", { name: "Remove Alex Chen" })).toBeNull();
  expect(
    view.queryByRole("textbox", { name: "Email address to invite" }),
  ).toBeNull();
  expect(view.getByText(/Only its owner can change this\./)).toBeTruthy();
  expect(writes).toEqual([]);
});
