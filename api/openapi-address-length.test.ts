import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

/**
 * NO LIST RIDES IN AN ADDRESS LONGER THAN A PROXY CARRIES.
 *
 * 1.2.7 was a list in an address: OpenBot Desktop put every scope in a sign-in URL and passed a
 * 2,048-character cap. A request's query is bounded by what its parameters allow, so the spec can
 * say how long an address can get before anybody sends one. Common proxies refuse a request line
 * past 8 KB. Every operation that takes a query is held under that, counting each character a
 * parameter may hold as the three it takes percent-encoded (`%E4`), except where the value can only
 * be characters an address carries as they are (a uuid, an enum, a pattern of letters and digits).
 *
 * An operation over the limit carries its list in a body instead (`readBotApp`,
 * `readRecordingTitles`), and its query form is deprecated. The deprecated ones stay listed below
 * until they are removed; so does anything else over, with why it is allowed for now.
 */

type Schema = {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  format?: string;
  pattern?: string;
  maxLength?: number;
  maxItems?: number;
  items?: Schema;
  maximum?: number;
};
type Parameter = {
  $ref?: string;
  name: string;
  in: string;
  deprecated?: boolean;
  schema?: Schema;
};
type Operation = {
  operationId: string;
  deprecated?: boolean;
  parameters?: Parameter[];
};
type PathItem = { parameters?: Parameter[] } & Record<string, unknown>;

const spec = parse(
  readFileSync(join(import.meta.dir, "openapi.yaml"), "utf8"),
) as {
  paths: Record<string, PathItem>;
  components: {
    parameters: Record<string, Parameter>;
    schemas: Record<string, Schema>;
  };
};

const PROXY_LIMIT = 8192;
/** Room for the method, the path with its ids, `HTTP/1.1` and the origin a relay may add. */
const PATH_ROOM = 512;
const METHODS = ["get", "put", "post", "patch", "delete"] as const;

function resolve<T extends { $ref?: string }>(value: T): T {
  if (!value.$ref) return value;
  const [, , group, name] = value.$ref.split("/");
  const found = (spec.components as Record<string, Record<string, unknown>>)[
    group ?? ""
  ]?.[name ?? ""];
  if (!found) throw new Error(`no ${value.$ref}`);
  return resolve(found as T);
}

/** Characters that ride in a query as they are, so one counts once. */
const PLAIN = /^\^?\[?[A-Za-z0-9_\-.\]\\dw]*[+*]?\$?$/;

/** The longest a value can be once written in a query, or Infinity when nothing bounds it. */
function encodedLength(raw: Schema): number {
  const schema = resolve(raw);
  const types = [schema.type].flat();
  if (types.includes("array")) {
    if (schema.maxItems === undefined || !schema.items) return Infinity;
    // Comma-separated, each comma written `%2C`.
    return schema.maxItems * (encodedLength(schema.items) + 3);
  }
  if (schema.enum)
    return Math.max(...schema.enum.map((value) => String(value).length));
  if (types.includes("integer") || types.includes("number")) return 24;
  if (types.includes("boolean")) return 5;
  if (schema.format === "uuid") return 36;
  if (schema.format === "date-time" || schema.format === "date") return 40;
  if (schema.maxLength === undefined) return Infinity;
  const plain = schema.pattern !== undefined && PLAIN.test(schema.pattern);
  return schema.maxLength * (plain ? 1 : 3);
}

type Over = { operationId: string; deprecated: boolean; length: number };

function operationsOver(): Over[] {
  const over: Over[] = [];
  for (const item of Object.values(spec.paths))
    for (const method of METHODS) {
      const operation = item[method] as Operation | undefined;
      if (!operation) continue;
      const parameters = [
        ...(item.parameters ?? []),
        ...(operation.parameters ?? []),
      ].map(resolve);
      const query = parameters.filter((parameter) => parameter.in === "query");
      if (query.length === 0) continue;
      const length =
        PATH_ROOM +
        query.reduce(
          (sum, parameter) =>
            sum +
            parameter.name.length +
            2 +
            (parameter.schema ? encodedLength(parameter.schema) : Infinity),
          0,
        );
      if (length > PROXY_LIMIT)
        over.push({
          operationId: operation.operationId,
          deprecated:
            operation.deprecated === true ||
            query.some((parameter) => parameter.deprecated === true),
          length,
        });
    }
  return over;
}

/**
 * Over the limit, and allowed for now. Each says why; anything new over it fails.
 */
const ALLOWED: Record<string, string> = {
  getBotApp:
    "Deprecated `actions` query (50 x 300 characters). readBotApp sends them in a body.",
  // The audit trail's filters: each a comma-joined list of names chosen from the trail's own
  // vocabulary, or a rule's text, each capped at 4,096 characters. The Audit page keeps the same
  // view in its own address, so a body would not shorten what the browser carries.
  listAuditEvents:
    "Filters chosen from the trail's vocabulary; the Audit page's own address holds the same view.",
  exportAuditEvents: "The same filters as listAuditEvents, as one file.",
  listDeploymentAuditEvents: "The same filters, across the deployment.",
  listComponents:
    "`kind` is one short word an app sends (chart, card, playground); it has no maximum, and adding one would tighten a request.",
};

test("no operation's query can grow past what a proxy carries, unless it is deprecated for a body or allowed with a reason", () => {
  const over = operationsOver();
  const unexplained = over.filter((entry) => !(entry.operationId in ALLOWED));
  expect(unexplained).toEqual([]);
  // A deprecated query stays allowed only while it is still in the spec, and is the one listed.
  expect(over.find((entry) => entry.operationId === "getBotApp")).toMatchObject(
    { deprecated: true },
  );
});

test("the list operations that replaced a query take their lists in a body, at the same limits", () => {
  const bodyOf = (path: string) => {
    const operation = spec.paths[path]?.post as
      | { requestBody?: { content: Record<string, { schema: Schema }> } }
      | undefined;
    const schema = operation?.requestBody?.content["application/json"]?.schema;
    return schema ? resolve(schema) : undefined;
  };
  const read = bodyOf(
    "/api/v2/organizations/{organizationId}/bots/{botId}/apps/{appId}/read",
  ) as { properties?: Record<string, Schema> } | undefined;
  expect(read?.properties?.actions).toMatchObject({
    maxItems: 50,
    items: { maxLength: 300 },
  });
  const titles = bodyOf(
    "/api/v2/organizations/{organizationId}/people/{personId}/recording-titles/read",
  ) as { properties?: Record<string, Schema> } | undefined;
  expect(titles?.properties?.ids).toMatchObject({
    maxItems: 50,
    items: { format: "uuid" },
  });
});
