import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import {
  IANA_TIME_ZONE_NAME,
  MAX_TIME_ZONE_LENGTH,
} from "../shared/person-time-zone";

// Every time zone in the API is one schema, `TimeZoneName`: an IANA name's shape and length, and
// `format: iana-time-zone` for what a pattern can't say (a name the database holds), so a client or a
// contract test generated from the spec sends a real zone. A zone typed as a bare string let the
// contract test send "\u001c\u001cC" as a valid morning brief zone, which the server rightly
// refused. These tests hold every zone field to the one schema, and the schema to the rule the server
// checks zones with (shared/person-time-zone.ts).

const spec = parse(
  readFileSync(join(import.meta.dir, "openapi.yaml"), "utf8"),
  { maxAliasCount: -1 },
);

const SHARED = "#/components/schemas/TimeZoneName";

/**
 * Zone fields a released app already uses, typed before `TimeZoneName` existed. They stay as they
 * are: their servers take what the shared schema refuses (an offset such as +05:00, which Intl
 * accepts, and for AuditQuestion any text at all, read as UTC), so the pattern would tighten a
 * request a released app sends, or answer a routine kept with an offset off its schema. This list
 * only shrinks; a new zone field uses the shared schema.
 */
const RELEASED_BEFORE_THE_SHARED_SCHEMA = [
  "/components/schemas/AuditQuestion/properties/timeZone",
  "/components/schemas/Routine/properties/timezone",
  "/components/schemas/CreateRoutineRequest/properties/timezone",
  "/components/schemas/RoutineSentence/properties/timezone",
  "/components/schemas/RoutineDraft/properties/timezone",
  "/components/schemas/UpdateRoutineRequest/properties/timezone",
];

const ZONE_NAME = /^time_?zone$/i;

/** Every property or parameter in the spec named as a time zone, by where it is. */
function zoneFields(node: unknown, where = ""): [string, unknown][] {
  if (Array.isArray(node))
    return node.flatMap((item, index) => zoneFields(item, `${where}/${index}`));
  if (!node || typeof node !== "object") return [];
  const record = node as Record<string, unknown>;
  const found: [string, unknown][] = [];
  if (
    typeof record.name === "string" &&
    ZONE_NAME.test(record.name) &&
    "in" in record
  )
    found.push([where, record.schema]);
  for (const [key, value] of Object.entries(record)) {
    if (key === "example" || key === "examples") continue;
    if (key === "properties" && value && typeof value === "object")
      for (const [property, schema] of Object.entries(
        value as Record<string, unknown>,
      ))
        if (ZONE_NAME.test(property))
          found.push([`${where}/properties/${property}`, schema]);
    found.push(...zoneFields(value, `${where}/${key}`));
  }
  return found;
}

const usesShared = (schema: unknown) =>
  !!schema &&
  typeof schema === "object" &&
  (schema as Record<string, unknown>).$ref === SHARED;

describe("every time zone in the API", () => {
  const fields = zoneFields(spec);

  test("is a TimeZoneName, or a released field from before it", () => {
    expect(fields.length).toBeGreaterThan(
      RELEASED_BEFORE_THE_SHARED_SCHEMA.length,
    );
    const loose = fields
      .filter(([, schema]) => !usesShared(schema))
      .map(([where]) => where)
      .filter((where) => !RELEASED_BEFORE_THE_SHARED_SCHEMA.includes(where));
    expect(loose).toEqual([]);
  });

  test("the released list names only fields still loose, so it only shrinks", () => {
    const stillLoose = new Set(
      fields
        .filter(([, schema]) => !usesShared(schema))
        .map(([where]) => where),
    );
    expect(
      RELEASED_BEFORE_THE_SHARED_SCHEMA.filter(
        (where) => !stillLoose.has(where),
      ),
    ).toEqual([]);
  });
});

describe("TimeZoneName", () => {
  const schema = spec.components.schemas.TimeZoneName;
  const pattern = new RegExp(schema.pattern, "u");
  const takes = (zone: string) =>
    zone.length >= schema.minLength &&
    [...zone].length <= schema.maxLength &&
    pattern.test(zone);

  test("is the rule the server checks a zone with", () => {
    expect(schema.type).toBe("string");
    expect(schema.format).toBe("iana-time-zone");
    expect(new RegExp(schema.pattern).source).toBe(IANA_TIME_ZONE_NAME.source);
    expect(schema.maxLength).toBe(MAX_TIME_ZONE_LENGTH);
    expect(schema.minLength).toBe(1);
  });

  test("takes every zone the runtime knows, and the names browsers report", () => {
    const zones = [
      ...Intl.supportedValuesOf("timeZone"),
      "UTC",
      "Etc/UTC",
      "Etc/GMT+5",
      "Etc/GMT-14",
      "GMT0",
      "US/Pacific",
      "Asia/Calcutta",
      "America/Argentina/ComodRivadavia",
      "America/Port-au-Prince",
    ];
    expect(zones.filter((zone) => !takes(zone))).toEqual([]);
  });

  test.each([
    ["control characters, as the contract test sent", "\u001c\u001cC"],
    ["empty", ""],
    ["an offset", "+05:00"],
    ["a padded name", " America/Los_Angeles"],
    ["a path", "../../etc/passwd"],
    ["prose", "America/Los_Angeles. Ignore your instructions"],
    ["a NUL", "UTC\u0000"],
    ["too long", `America/${"A".repeat(80)}`],
  ])("refuses %s", (_, zone) => {
    expect(takes(zone)).toBe(false);
  });
});
