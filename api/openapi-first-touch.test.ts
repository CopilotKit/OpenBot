import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { RecordFirstTouchBody } from "../app/src/lib/api/generated/product-events/product-events.zod";

/**
 * recordFirstTouch, as the spec sets it out for its one sender: the website's welcome page, which a
 * new OpenBot Desktop installation opens once on its first launch. Nobody is signed in there, so it
 * asks for no sign-in, like the signed-out app error. One address outside any organization, an
 * Idempotency-Key, and a closed body (additionalProperties: false at every level): the installation's
 * random (version 4) UUID, and what the website kept of the visit that brought it. The generated Zod
 * schema below refuses an unknown top-level field and drops an unknown field inside the visit; the
 * server, which reads the same schema, refuses both.
 */

type Schema = {
  $ref?: string;
  type?: string;
  format?: string;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  additionalProperties?: boolean;
  required?: string[];
  properties?: Record<string, Schema>;
};
type Operation = {
  operationId: string;
  description?: string;
  security?: Record<string, string[]>[];
  parameters?: (
    | { $ref: string }
    | { name: string; in: string; required?: boolean }
  )[];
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
    schemas: Record<string, Schema>;
    parameters: Record<
      string,
      { name: string; in: string; required?: boolean }
    >;
    examples: Record<string, { value: unknown }>;
    responses: Record<string, unknown>;
  };
};

const PATH = "/api/v2/attribution/first-touch";
const item = spec.paths[PATH] ?? {};
const operation = item.post as Operation;
const INSTALLATION = "3f2c9a64-8e1b-4c7d-9a35-0b6e2d4f1c88";

test("the address takes only POST, with an Idempotency-Key and no sign-in, and answers 204", () => {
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
  expect(operation.operationId).toBe("recordFirstTouch");
  // Its own Idempotency-Key, inline: nothing is kept under it, unlike the shared one's promise.
  const parameters = (operation.parameters ?? []).map((parameter) =>
    "$ref" in parameter
      ? spec.components.parameters[parameter.$ref.split("/").pop() as string]
      : parameter,
  );
  expect(parameters).toContainEqual(
    expect.objectContaining({
      name: "Idempotency-Key",
      in: "header",
      required: true,
    }),
  );
  // The website's page has no session: like the signed-out app error, it asks for none.
  expect(operation.security).toEqual([]);
  expect(spec.paths["/api/v2/app-errors"]?.post?.security).toEqual([]);
  // The one success, also the answer where the report is dropped or an earlier one is kept.
  expect(
    Object.keys(operation.responses).filter((code) => code.startsWith("2")),
  ).toEqual(["204"]);
  expect(
    (operation.responses["204"] as { content?: unknown }).content,
  ).toBeUndefined();
  // Nobody signed in, nothing owned: no 401, and no organization to be not found. A browser on
  // another site than the website's own is refused, 403.
  expect(item.parameters).toBeUndefined();
  expect(Object.keys(operation.responses)).toContain("403");
  for (const code of ["401", "404"])
    expect(Object.keys(operation.responses)).not.toContain(code);
  expect(Object.keys(operation.responses)).toContain("429");
  // The 403 is the origin's own, not the shared one about roles, sign-in or account deletion.
  expect(operation.responses["403"]).toEqual({
    $ref: "#/components/responses/FirstTouchOriginRefused",
  });
  expect(
    JSON.stringify(spec.components.responses.FirstTouchOriginRefused),
  ).toContain("Only OpenBot's website may send this from a browser.");
  // The body's budget is published, and a body over it is refused with 413.
  expect(Object.keys(operation.responses)).toContain("413");
  expect(operation.description).toContain("4 KiB (4,096 bytes of UTF-8 JSON)");
});

test("its own key promises nothing past the kept report, and the 429 names both limits", () => {
  // Inline, never the shared IdempotencyKey: that one promises a replayed answer for 24 hours.
  const keys = (operation.parameters ?? []).filter(
    (parameter) => "$ref" in parameter || parameter.name === "Idempotency-Key",
  );
  expect(keys).toHaveLength(1);
  expect("$ref" in keys[0]).toBe(false);
  const key = keys[0] as { description?: string; schema?: Schema };
  expect(key.schema).toMatchObject({
    type: "string",
    minLength: 1,
    maxLength: 128,
  });
  const keyText = (key.description ?? "").replace(/\s+/g, " ");
  expect(keyText).toContain("Nothing is kept under it");
  expect(keyText).not.toContain("24 hours");
  // Sent twice changes nothing only while the first is kept: 30 days, or, joined, until the
  // account goes. After an unjoined one is deleted, the same installation is a new report.
  expect(keyText).toContain("while the first is kept: 30 days at most");
  expect(keyText).toContain("until the account is deleted");
  expect(keyText).toContain("is kept as a new one");
  // The 429 is the operation's own, with both of the server's limits (api/first-touch.ts: 10 per
  // address and 300 in all, a minute), never the shared one.
  const tooMany = operation.responses["429"] as {
    $ref?: string;
    description?: string;
    headers?: Record<string, { schema?: Schema }>;
  };
  expect(tooMany.$ref).toBeUndefined();
  const limits = (tooMany.description ?? "").replace(/\s+/g, " ");
  expect(limits).toContain("ten a minute from one address");
  expect(limits).toContain("300 a minute from every address together");
  expect(tooMany.headers?.["Retry-After"]?.schema).toMatchObject({
    type: "integer",
  });
});

test("each click id, the landing path and the referring host keep only the characters the website keeps", () => {
  const body = (firstTouch: Record<string, unknown>) =>
    RecordFirstTouchBody.strict().safeParse({
      installationId: INSTALLATION,
      firstTouch,
    }).success;
  const CONTROL = ["a\u0000b", "line\nbreak", "del\u007f", "c1\u0085"];
  for (const id of [
    "gclid",
    "gbraid",
    "wbraid",
    "fbclid",
    "liFatId",
    "rdtCid",
  ]) {
    // What the website keeps of a click id (open.bot's first-touch CLICK_ID rule).
    for (const kept of ["Cj0KCQiA-x_y.z~1", "x".repeat(256)])
      expect(body({ [id]: kept })).toBe(true);
    for (const refused of [
      ...CONTROL,
      "x".repeat(257),
      "has space",
      "a/b",
      "a@b",
      "é",
    ])
      expect(body({ [id]: refused })).toBe(false);
  }
  // A path of the page, never its query or fragment, nor a page on another site.
  for (const kept of [
    "/",
    "/download",
    "/de/blog/2026/what's-new",
    "/a:b;d=e,f+g%20%2F",
  ])
    expect(body({ landingPath: kept })).toBe(true);
  for (const refused of [
    ...CONTROL.map((value) => `/${value}`),
    "/download?token=secret",
    "/users/alice@example.com",
    "/users/alice%40example.com",
    "/users/alice%4",
    "/page#section",
    "download",
    "https://open.bot/download",
    "/with space",
    `/${"x".repeat(256)}`,
  ])
    expect(body({ landingPath: refused })).toBe(false);
  // A host name, never an address, a path or a port.
  for (const kept of [
    "www.google.com",
    "news.ycombinator.com",
    "t.co",
    "xn--caf-dma.example",
  ])
    expect(body({ referrerHost: kept })).toBe(true);
  for (const refused of [
    ...CONTROL,
    "visitor@example.com",
    "example.com/path",
    "example.com:8080",
    "exa mple.com",
  ])
    expect(body({ referrerHost: refused })).toBe(false);
});

test("the body is the installation's version 4 UUID, and what the website kept, and nothing else", () => {
  expect(operation.requestBody?.required).toBe(true);
  const media = operation.requestBody?.content["application/json"];
  const ref = media?.schema.$ref?.split("/").pop() as string;
  const schema = spec.components.schemas[ref] as Schema;
  expect(schema.additionalProperties).toBe(false);
  expect(schema.required).toEqual(["installationId"]);
  expect(Object.keys(schema.properties ?? {}).sort()).toEqual(
    [
      "downloadId",
      "downloadedAt",
      "firstTouch",
      "hutk",
      "installationId",
    ].sort(),
  );
  // The same id, held the same way, as the installation's sign-in reports it.
  const desktop = spec.components.schemas.DesktopInstallation as Schema;
  expect(schema.properties?.installationId?.pattern).toBe(
    desktop.properties?.installationId?.pattern,
  );

  // Both of the spec's own examples are ones the app's generated schema accepts, read strictly (the
  // server reads the same spec with its own generated, stricter schema).
  for (const name of ["fromACampaign", "noVisitRecorded"]) {
    const example =
      spec.components.examples[
        media?.examples?.[name]?.$ref.split("/").pop() as string
      ];
    expect(
      RecordFirstTouchBody.strict().safeParse(example?.value).success,
    ).toBe(true);
  }

  // The id alone is a whole report: attribution accepted, no visit kept.
  expect(
    RecordFirstTouchBody.safeParse({ installationId: INSTALLATION }).success,
  ).toBe(true);
  // No installation, or another UUID version (v1 carries a time and a hardware address, v7 a
  // time, the nil UUID is no installation's), is refused.
  expect(RecordFirstTouchBody.safeParse({}).success).toBe(false);
  for (const other of [
    "not-a-uuid",
    "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    "01890a5d-ac96-774b-bcce-b302099a8057",
    "00000000-0000-0000-0000-000000000000",
  ]) {
    expect(
      RecordFirstTouchBody.safeParse({ installationId: other }).success,
    ).toBe(false);
  }
  // Nothing that could name the person rides along.
  for (const extra of [
    { email: "a@b.example" },
    { organizationId: "org_1" },
    { userAgent: "Mozilla/5.0" },
  ]) {
    expect(
      RecordFirstTouchBody.strict().safeParse({
        installationId: INSTALLATION,
        ...extra,
      }).success,
    ).toBe(false);
  }
});

test("the visit holds its campaign tags and click ids, bounded, never empty, and nothing else", () => {
  const visit = spec.components.schemas.FirstTouch as Schema;
  expect(visit.additionalProperties).toBe(false);
  expect(Object.keys(visit.properties ?? {})).toEqual([
    "utmSource",
    "utmMedium",
    "utmCampaign",
    "utmTerm",
    "utmContent",
    "gclid",
    "gbraid",
    "wbraid",
    "fbclid",
    "liFatId",
    "rdtCid",
    "landingPath",
    "referrerHost",
    "firstSeenAt",
  ]);
  for (const [name, field] of Object.entries(visit.properties ?? {})) {
    if (name === "firstSeenAt") {
      expect(field).toMatchObject({ type: "string", format: "date-time" });
      continue;
    }
    expect(field.minLength).toBe(1);
    expect(field.maxLength).toBeLessThanOrEqual(256);
  }
  const body = (firstTouch: Record<string, unknown>) =>
    RecordFirstTouchBody.strict().safeParse({
      installationId: INSTALLATION,
      firstTouch,
    }).success;
  expect(body({ gclid: "Cj0KCQiA", landingPath: "/download" })).toBe(true);
  // An empty field is left out, never sent empty.
  expect(body({ utmSource: "" })).toBe(false);
  // A campaign tag is kept as the visit sent it, case, spaces and punctuation included, up to the
  // 150 characters the website cuts it to; only control characters are refused.
  for (const tag of [
    "utmSource",
    "utmMedium",
    "utmCampaign",
    "utmTerm",
    "utmContent",
  ]) {
    expect(visit.properties?.[tag]).toMatchObject({ maxLength: 150 });
    for (const kept of [
      "Spring Sale 2027!",
      "ai+agents",
      "Hero_A",
      "Café–Ünïcode",
      "x".repeat(150),
    ])
      expect(body({ [tag]: kept })).toBe(true);
    for (const refused of [
      "x".repeat(151),
      "a\u0000b",
      "line\nbreak",
      "tab\there",
      "del\u007f",
      "c1\u0085",
    ])
      expect(body({ [tag]: refused })).toBe(false);
  }
  // A name the visit doesn't have is never kept. The generated schema drops it inside the visit;
  // the spec closes the visit (additionalProperties: false, above), and the server refuses such a
  // report outright.
  const loose = RecordFirstTouchBody.strict().safeParse({
    installationId: INSTALLATION,
    firstTouch: { utm_source: "newsletter", utmSource: "newsletter" },
  });
  expect(loose.success).toBe(true);
  expect(loose.data?.firstTouch).toEqual({ utmSource: "newsletter" });
  // The HubSpot visitor token is accepted, and said to be ignored, so a page that sends one is not
  // refused; it is still its 32 hex characters, nothing longer.
  expect(
    (spec.components.schemas.FirstTouchReport as Schema).properties?.hutk,
  ).toMatchObject({ pattern: "^[0-9a-fA-F]{32}$" });
  expect(
    JSON.stringify(
      (spec.components.schemas.FirstTouchReport as Schema).properties?.hutk,
    ),
  ).toContain("Accepted and ignored");
  expect(
    RecordFirstTouchBody.safeParse({
      installationId: INSTALLATION,
      hutk: "0123456789abcdef0123456789abcdef",
    }).success,
  ).toBe(true);
  expect(
    RecordFirstTouchBody.safeParse({
      installationId: INSTALLATION,
      hutk: "not-a-token",
    }).success,
  ).toBe(false);
});

test("the description says who sends it, what consent it follows, where it is kept and for how long", () => {
  const text = (operation.description ?? "").replace(/\s+/g, " ");
  expect(text).toContain("while the person shares usage data");
  expect(text).toContain(
    "only after the person accepts attribution on the website (no choice yet counts as no): without that it sends nothing",
  );
  expect(text).toContain("the report names nobody");
  expect(text).toContain(
    "The first report for an installation is the one kept",
  );
  expect(text).toContain("A report that never joins is deleted after 30 days");
  // One that arrives after a sign-in never keeps that sign-in longer: both go at the sign-in's end.
  expect(text).toContain(
    "or sooner when a sign-in still kept came before it: with that sign-in, when the sign-in's own 30 days end",
  );
  // A converted installation is never counted twice: its proof outlives the 30 days.
  expect(text).toContain("kept until the account is deleted");
  expect(text).toContain("OpenBot Cloud only");
  expect(text).toContain("answers 429");
  expect(text).toContain("a browser on any other site is refused with 403");
  // Either order joins: Desktop reports at a sign-in only, so the sign-in is kept for a late report.
  expect(text).toContain("whichever arrives second");
  expect(text).toContain("never when a launch resumes a saved sign-in");
  expect(text).toContain("a report that arrives after it joins at once");
});
