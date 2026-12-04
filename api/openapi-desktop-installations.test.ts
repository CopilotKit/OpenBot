import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { RecordDesktopInstallationBody } from "../app/src/lib/api/generated/product-events/product-events.zod";

/**
 * recordDesktopInstallation, as the spec sets it out for both ways OpenBot Desktop signs in: the
 * window's page sends it with its own session once it has traded the sign-in's code, and Desktop
 * sends it with its own sign-in when it signs in itself. One address, outside any organization,
 * an Idempotency-Key, and a body of one random (version 4) UUID and nothing else, which the server
 * reads with the same generated schema, made strict.
 */

type Schema = {
  $ref?: string;
  type?: string;
  format?: string;
  pattern?: string;
  additionalProperties?: boolean;
  required?: string[];
  properties?: Record<string, Schema>;
};
type Operation = {
  operationId: string;
  description?: string;
  security?: Record<string, string[]>[];
  parameters?: { $ref: string }[];
  requestBody?: {
    required?: boolean;
    content: Record<
      string,
      { schema: Schema; examples?: Record<string, { $ref: string }> }
    >;
  };
  responses: Record<string, unknown>;
};

const spec = parse(
  readFileSync(join(import.meta.dir, "openapi.yaml"), "utf8"),
) as {
  paths: Record<string, Record<string, Operation>>;
  components: {
    securitySchemes: Record<
      string,
      { flows?: { authorizationCode?: { scopes?: Record<string, string> } } }
    >;
    schemas: Record<string, Schema>;
    parameters: Record<
      string,
      { name: string; in: string; required?: boolean }
    >;
    examples: Record<string, { value: unknown }>;
  };
};

const PATH = "/api/v2/people/me/desktop-installations";
const item = spec.paths[PATH] ?? {};
const operation = item.post as Operation;

test("the address takes only POST, with an Idempotency-Key, and answers 204", () => {
  const methods = [
    "get",
    "put",
    "post",
    "delete",
    "patch",
    "head",
    "options",
    "trace",
  ];
  expect(Object.keys(item).filter((key) => methods.includes(key))).toEqual([
    "post",
  ]);
  expect(operation.operationId).toBe("recordDesktopInstallation");
  const parameters = (operation.parameters ?? []).map(
    (parameter) =>
      spec.components.parameters[parameter.$ref.split("/").pop() as string],
  );
  expect(parameters).toContainEqual(
    expect.objectContaining({
      name: "Idempotency-Key",
      in: "header",
      required: true,
    }),
  );
  // The one success, also the answer where product telemetry is off and the report is dropped.
  expect(
    Object.keys(operation.responses).filter((code) => code.startsWith("2")),
  ).toEqual(["204"]);
  // Nothing comes back with the 204.
  expect(
    (operation.responses["204"] as { content?: unknown }).content,
  ).toBeUndefined();
  // Outside an organization, so no organization can be not found.
  expect(item.parameters).toBeUndefined();
  expect(Object.keys(operation.responses)).not.toContain("404");
});

test("the window's page sends it with its session, and Desktop with its own sign-in; nothing else may", () => {
  // The page in Desktop's window holds a web session; Desktop's own sign-in is an appOAuth token.
  // An API key is automation, not a sign-in from an installation, so it is not offered.
  expect(operation.security).toEqual([
    { webSession: [] },
    { appOAuth: ["conversations:write"] },
  ]);
  // The scope is the one the other product events ask for.
  const nudge = spec.paths[
    "/api/v2/organizations/{organizationId}/nudge-events"
  ]?.post as Operation;
  expect(nudge.security).toContainEqual({ appOAuth: ["conversations:write"] });
});

test("Desktop's one scope, openbot, stands for the scope the operation needs", () => {
  // Desktop asks for `openbot` and offline_access alone (connected/address.rs), and `openbot` is
  // every other scope of appOAuth, so a sign-in that holds only `openbot` may send it.
  const scopes = Object.keys(
    spec.components.securitySchemes.appOAuth?.flows?.authorizationCode
      ?.scopes ?? {},
  );
  expect(scopes).toContain("openbot");
  const needed = (operation.security ?? []).flatMap(
    (entry) => entry.appOAuth ?? [],
  );
  expect(needed.length).toBeGreaterThan(0);
  for (const scope of needed) expect(scopes).toContain(scope);
  const address = readFileSync(
    join(import.meta.dir, "../desktop/src-tauri/src/connected/address.rs"),
    "utf8",
  );
  expect(address).toContain('const OPENBOT: &str = "openbot";');
});

test("the body is one random (version 4) UUID named installationId and nothing else", () => {
  expect(operation.requestBody?.required).toBe(true);
  const media = operation.requestBody?.content["application/json"];
  const ref = media?.schema.$ref?.split("/").pop() as string;
  const schema = spec.components.schemas[ref] as Schema;
  expect(schema.additionalProperties).toBe(false);
  expect(schema.required).toEqual(["installationId"]);
  expect(Object.keys(schema.properties ?? {})).toEqual(["installationId"]);
  expect(schema.properties?.installationId).toMatchObject({
    type: "string",
    format: "uuid",
    pattern:
      "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$",
  });

  // The spec's own example is one the generated schema accepts.
  const example =
    spec.components.examples[
      media?.examples?.signedIn?.$ref.split("/").pop() as string
    ];
  expect(RecordDesktopInstallationBody.safeParse(example?.value).success).toBe(
    true,
  );
  // Upper-case hex is still a version 4 UUID.
  expect(
    RecordDesktopInstallationBody.safeParse({
      installationId: "3F2C9A64-8E1B-4C7D-9A35-0B6E2D4F1C88",
    }).success,
  ).toBe(true);
  expect(
    RecordDesktopInstallationBody.safeParse({ installationId: "not-a-uuid" })
      .success,
  ).toBe(false);
  expect(RecordDesktopInstallationBody.safeParse({}).success).toBe(false);
  // A UUID of any other version is refused: v1 carries a time and a hardware address, v7 a time,
  // and the nil UUID is no installation's.
  for (const other of [
    "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    "01890a5d-ac96-774b-bcce-b302099a8057",
    "00000000-0000-0000-0000-000000000000",
  ]) {
    expect(
      RecordDesktopInstallationBody.safeParse({ installationId: other })
        .success,
    ).toBe(false);
  }
  // Read strictly, as the server reads it (the spec's additionalProperties: false, checked above),
  // anything beside the UUID is refused.
  expect(
    RecordDesktopInstallationBody.strict().safeParse(example?.value).success,
  ).toBe(true);
  for (const extra of [
    { email: "a@b.example" },
    { organizationId: "org_1" },
    { signInPath: "window" },
  ]) {
    expect(
      RecordDesktopInstallationBody.strict().safeParse({
        ...(example?.value as object),
        ...extra,
      }).success,
    ).toBe(false);
  }
});

test("the description says which servers may receive the id, every caller, and the dedupe key", () => {
  // One line of prose each, so a reader of the spec alone knows who may receive the id: OpenBot
  // Cloud only, never a self-hosted OpenBot; that Move to Cloud's sign-in is a caller beside the
  // window's page; and what makes two sends count once.
  const text = (operation.description ?? "").replace(/\s+/g, " ");
  expect(text).toContain("OpenBot Cloud only");
  expect(text).toContain(
    "A self-hosted OpenBot never receives it from Desktop.",
  );
  expect(text).toContain("Move to Cloud's sign-in");
  expect(text).toContain(
    "Its event id is made from the deployment, the caller's pseudonym and the installation id in lower case",
  );
  expect(text).toContain("accepted and dropped, whoever sends it");
});
