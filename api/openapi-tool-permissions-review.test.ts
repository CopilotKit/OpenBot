import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import {
  ApplyOrganizationToolPermissionsBody,
  ApplyOrganizationToolPermissionsResponse,
  ApplyToolPermissionsBody,
  ApplyToolPermissionsResponse,
  ReviewOrganizationToolPermissionsBody,
  ReviewOrganizationToolPermissionsResponse,
  ReviewToolPermissionsBody,
  ReviewToolPermissionsResponse,
} from "../app/src/lib/api/generated/approval-rules/approval-rules.zod";
import {
  GetAppResponse,
  ListAppToolsResponse,
} from "../app/src/lib/api/generated/apps/apps.zod";

/**
 * Changing many of an app's action permissions at once (plans/connector-permissions-spec.md): one
 * review that writes nothing, then one save that takes the review's token, all or nothing, for
 * everybody's Bots (an admin) or a person's own. Every example the spec shows is one the generated
 * client accepts, so a fake built from the examples answers as the server does, and the refusals
 * a client acts on (an outdated review, an app whose actions can't be read) keep their codes.
 */

type Example = { value?: unknown; $ref?: string };
type Media = { schema: unknown; examples?: Record<string, Example> };
type Response = { $ref?: string; content?: Record<string, Media> };
type Operation = {
  operationId: string;
  tags?: string[];
  security?: Record<string, string[]>[];
  parameters?: { $ref: string }[];
  requestBody?: { content: Record<string, Media> };
  responses: Record<string, Response>;
};
type Zod = { safeParse(value: unknown): { success: boolean } };

const spec = parse(
  readFileSync(join(import.meta.dir, "openapi.yaml"), "utf8"),
) as {
  paths: Record<string, Record<string, Operation>>;
  components: {
    responses: Record<string, Response>;
    examples: Record<string, Example>;
  };
};

const ORGANIZATION =
  "/api/v2/organizations/{organizationId}/tool-permissions/{appId}";
const PERSON =
  "/api/v2/organizations/{organizationId}/people/{personId}/tool-permissions/{appId}";

const operations: {
  operation: Operation | undefined;
  id: string;
  scope: string;
  forbidden: string;
  body: Zod;
  answer: Zod;
}[] = [
  {
    operation: spec.paths[`${ORGANIZATION}/review`]?.post,
    id: "reviewOrganizationToolPermissions",
    scope: "approval-rules:read",
    forbidden: "AdminOnly",
    body: ReviewOrganizationToolPermissionsBody,
    answer: ReviewOrganizationToolPermissionsResponse,
  },
  {
    operation: spec.paths[`${ORGANIZATION}/apply`]?.post,
    id: "applyOrganizationToolPermissions",
    scope: "approval-rules:write",
    forbidden: "AdminOnly",
    body: ApplyOrganizationToolPermissionsBody,
    answer: ApplyOrganizationToolPermissionsResponse,
  },
  {
    operation: spec.paths[`${PERSON}/review`]?.post,
    id: "reviewToolPermissions",
    scope: "approvals:read",
    forbidden: "ApprovalsForbidden",
    body: ReviewToolPermissionsBody,
    answer: ReviewToolPermissionsResponse,
  },
  {
    operation: spec.paths[`${PERSON}/apply`]?.post,
    id: "applyToolPermissions",
    scope: "approvals:write",
    forbidden: "ApprovalsForbidden",
    body: ApplyToolPermissionsBody,
    answer: ApplyToolPermissionsResponse,
  },
];

function exampleValue(example: Example): unknown {
  if (!example.$ref) return example.value;
  return spec.components.examples[
    example.$ref.replace("#/components/examples/", "")
  ]?.value;
}

function examplesOf(media: Media | undefined): unknown[] {
  return Object.values(media?.examples ?? {}).map(exampleValue);
}

function problemCodes(response: Response | undefined): string[] {
  const named = response?.$ref?.split("/").pop() ?? "";
  const resolved = response?.$ref ? spec.components.responses[named] : response;
  return examplesOf(resolved?.content?.["application/problem+json"]).map(
    (problem) => (problem as { code: string }).code,
  );
}

test("each review and save is its own operation, with the scope, refusal and Idempotency-Key of its neighbours", () => {
  for (const { operation, id, scope, forbidden } of operations) {
    expect(operation?.operationId).toBe(id);
    expect(operation?.tags).toEqual(["Approval rules"]);
    expect(operation?.security).toContainEqual({ appOAuth: [scope] });
    expect(operation?.responses["403"]?.$ref).toContain(forbidden);
    expect(operation?.parameters?.map((p) => p.$ref)).toContainEqual(
      expect.stringContaining("IdempotencyKey"),
    );
  }
});

test("every proposal and answer the spec shows parses, and a save needs the review's token", () => {
  for (const { operation, body, answer } of operations) {
    const bodies = examplesOf(
      operation?.requestBody?.content["application/json"],
    );
    const answers = examplesOf(
      operation?.responses["200"]?.content?.["application/json"],
    );
    expect(bodies.length).toBeGreaterThan(0);
    expect(answers.length).toBeGreaterThan(0);
    for (const value of bodies)
      expect(body.safeParse(value).success).toBe(true);
    for (const value of answers)
      expect(answer.safeParse(value).success).toBe(true);
  }
  expect(
    ApplyOrganizationToolPermissionsBody.safeParse({ readOnly: true }).success,
  ).toBe(false);
  expect(
    ApplyToolPermissionsBody.safeParse({
      changes: [{ toolName: "GOOGLECALENDAR_DELETE_EVENT", level: "blocked" }],
    }).success,
  ).toBe(false);
});

test("the read-only review counts Google Calendar as the spec does: 26 more blocked, 2 already, 22 reads kept", () => {
  const review = examplesOf(
    operations[0]?.operation?.responses["200"]?.content?.["application/json"],
  )[0] as {
    scope: string;
    readOnly: { before: boolean; after: boolean };
    totals: Record<string, number>;
    loosens: boolean;
  };
  expect(review.scope).toBe("organization");
  expect(review.readOnly).toEqual({ before: false, after: true });
  expect(review.totals).toEqual({
    actions: 50,
    reads: 22,
    changes: 28,
    willChange: 26,
    alreadyBlocked: 2,
    unchanged: 24,
  });
  expect(review.loosens).toBe(false);
});

test("a save refuses an outdated review, and no review answers an unreadable app as an empty one", () => {
  for (const { operation, id } of operations) {
    const conflict = problemCodes(operation?.responses["409"]);
    expect(conflict).toContain("IDEMPOTENCY_KEY_CONFLICT");
    if (id.startsWith("apply")) expect(conflict).toContain("REVIEW_OUTDATED");
    expect(problemCodes(operation?.responses["503"])).toEqual([
      "CATALOG_UNAVAILABLE",
    ]);
  }
});

test("an app and its actions say whether read-only blocks them, in answers older clients still parse", () => {
  const app =
    spec.paths["/api/v2/organizations/{organizationId}/apps/{appId}"]?.get;
  const tools =
    spec.paths["/api/v2/organizations/{organizationId}/apps/{appId}/tools"]
      ?.get;
  const apps = examplesOf(
    app?.responses["200"]?.content?.["application/json"],
  ) as { organizationReadOnly?: boolean; tools: { group?: string }[] }[];
  expect(apps.map((value) => value.organizationReadOnly)).toContain(true);
  for (const value of apps) {
    expect(GetAppResponse.safeParse(value).success).toBe(true);
    // A server without read-only apps leaves the new fields out.
    const { organizationReadOnly: _, ...older } = value;
    expect(
      GetAppResponse.safeParse({
        ...older,
        tools: older.tools.map(
          ({
            group: _group,
            blockedByReadOnly: _blocked,
            ...tool
          }: Record<string, unknown>) => tool,
        ),
      }).success,
    ).toBe(true);
  }
  for (const value of examplesOf(
    tools?.responses["200"]?.content?.["application/json"],
  )) {
    expect(ListAppToolsResponse.safeParse(value).success).toBe(true);
  }
});

test("turning a kind of action off is its own saved setting: proposed, reviewed with each kind's before and after, and answered on the app", () => {
  const review = examplesOf(
    operations[0]?.operation?.responses["200"]?.content?.["application/json"],
  ) as {
    groups?: { group: string; before: boolean; after: boolean }[] | null;
    rows: { group: string; after: { blockedByGroup?: boolean } }[];
  }[];
  const turnedOff = review.find((value) =>
    value.groups?.some((kind) => kind.group === "deleting" && kind.after),
  );
  expect(turnedOff?.groups).toContainEqual(
    expect.objectContaining({ group: "deleting", before: false, after: true }),
  );
  for (const row of turnedOff?.rows ?? [])
    expect(row.after.blockedByGroup).toBe(row.group === "deleting");
  const proposal = { groups: [{ group: "deleting", blocked: true }] };
  expect(
    ReviewOrganizationToolPermissionsBody.safeParse(proposal).success,
  ).toBe(true);
  expect(
    ApplyOrganizationToolPermissionsBody.safeParse({
      ...proposal,
      reviewToken: "rvt_x",
    }).success,
  ).toBe(true);
  // A kind is one the server names; a person's own proposal has no kinds to turn off.
  expect(
    ReviewOrganizationToolPermissionsBody.safeParse({
      groups: [{ group: "everything", blocked: true }],
    }).success,
  ).toBe(false);
  expect(ReviewToolPermissionsBody.safeParse(proposal).success).toBe(false);
  // An app answers which kinds are off, and an older server's answer without them still parses.
  const app =
    spec.paths["/api/v2/organizations/{organizationId}/apps/{appId}"]?.get;
  for (const value of examplesOf(
    app?.responses["200"]?.content?.["application/json"],
  ) as Record<string, unknown>[]) {
    expect(value.organizationBlockedGroups).toEqual([]);
    const { organizationBlockedGroups: _, ...older } = value;
    expect(GetAppResponse.safeParse(older).success).toBe(true);
  }
});
