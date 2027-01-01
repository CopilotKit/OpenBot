/**
 * OpenBot's API conventions, as Redocly lint rules.
 *
 * OpenBot's API reads as one API with CopilotKit Intelligence's v2 API, so it keeps Intelligence's
 * conventions: OpenAPI 3.1, every resource under the organization address, RFC 9457 problem details
 * for every error, cursor and limit paging for every list, and an Idempotency-Key on every write. Each
 * rule below fails `redocly lint` when the spec drifts from one of them, so a pull request finds out
 * before a client or the server is built on the drift.
 *
 * Registered in redocly.yaml as the `openbot` plugin.
 */
import { readFileSync } from "node:fs";
import { parse } from "yaml";

const ORGANIZATION_PREFIX = "/api/v2/organizations/{organizationId}/";
/**
 * The addresses outside an organization. The organizations the caller is a member of, and
 * creating one: a person has to be able to ask which organizations they are in before they can
 * name one. And the invitations sent to the caller: they answer one before they are a member of
 * the organization it is for, so neither can sit under an organization's address. And deleting
 * the caller's account: an account is the person's, not any organization's, and it ends every
 * membership they have.
 */
const OUTSIDE_AN_ORGANIZATION = [
  "/api/v2/people/me/organizations",
  "/api/v2/people/me/invitations",
  "/api/v2/people/me/invitations/{invitationId}",
  "/api/v2/people/me/invitations/{invitationId}/accept",
  "/api/v2/people/me/invitations/{invitationId}/decline",
  // Asking to join an organization the caller isn't in: they have no membership of it to name.
  "/api/v2/people/me/join-requests",
  "/api/v2/people/me/account-deletion",
  "/api/v2/people/me/account-deletion/cancel",
  // What deleting an account did, read after the account (and its organizations) are gone: no
  // organization to name, and nobody signed in.
  "/api/v2/account-deletion-receipts/{receiptId}",
  // An outside person opening an artifact with an invitation's code: they belong to no organization.
  "/api/v2/artifact-invites/redeem",
  // An error the app hit before anyone is signed in to an organization (signing in): there is none to name.
  "/api/v2/app-errors",
  // The OpenBot Desktop installation the caller signed in from: it is the person's, not an
  // organization's, and the page that sends it has just signed in and names none.
  "/api/v2/people/me/desktop-installations",
  // The caller opened the signed-in app: the person's, not an organization's, sent before the app
  // knows which organization it will work in.
  "/api/v2/people/me/app-opens",
  // Which visit to the website brought a new OpenBot Desktop installation, sent by the website's
  // welcome page before anyone signed in: there is no organization to name.
  "/api/v2/attribution/first-touch",
  // A choice about tracking made on the website, about a person and not an organization.
  "/api/v2/attribution/tracking-choice",
  // A connected Bot's harness moving files in and out of its run, beside POST /api/agent-tools/call:
  // it signs in with its callback token and the run's signed openbotRun, which says the organization.
  "/api/agent-tools/files",
  "/api/agent-tools/files/{attachmentId}",
];
/**
 * Writes that take no Idempotency-Key, and why. A connected Bot's upload: sent twice it is two held
 * files. The copy never sent counts toward the Bot's 32 unsent uploads for that person until the
 * install's staged-file window deletes it (a day by default): a bounded cost, which a harness avoids
 * by not resending an upload that was answered, and which no key is needed to undo.
 */
const WITHOUT_IDEMPOTENCY_KEY = ["/api/agent-tools/files"];
const WRITE_METHODS = ["post", "put", "patch", "delete"];
const METHODS = ["get", "head", "options", "trace", ...WRITE_METHODS];
const PROBLEM_JSON = "application/problem+json";
const PROBLEM_SCHEMA = "#/components/schemas/Problem";

const reserved = parse(
  readFileSync(
    new URL("../intelligence-reserved.yaml", import.meta.url),
    "utf8",
  ),
);

/** Where Intelligence already answers this path, or null when it is OpenBot's to take. */
export function intelligenceOwner(path) {
  if (reserved.exact.includes(path)) return path;
  const root = /^\/api\/v2\/([^/]+)/.exec(path)?.[1];
  if (root && reserved.roots.includes(root)) return `/api/v2/${root}`;
  if (!path.startsWith(ORGANIZATION_PREFIX)) return null;
  const noun = path.slice(ORGANIZATION_PREFIX.length).split("/")[0];
  if (reserved.organization.names.includes(noun)) return noun;
  const prefix = reserved.organization.prefixes.find((start) =>
    noun.startsWith(start),
  );
  return prefix ? `${prefix}*` : null;
}

/** Fails on any path that names a resource Intelligence's v2 API already serves. */
function NoIntelligenceCollision() {
  return {
    Paths: {
      enter(paths, ctx) {
        for (const path of Object.keys(paths)) {
          const owner = intelligenceOwner(path);
          if (!owner) continue;
          ctx.report({
            message: `${path} collides with Intelligence's ${owner}. OpenBot's paths sit beside Intelligence's under one address, so a name Intelligence serves is never OpenBot's (api/intelligence-reserved.yaml).`,
            location: ctx.location.child([path]).key(),
          });
        }
      },
    },
  };
}

/** Every path is under the organization address, in kebab-case, with camelCase parameters. */
function OrganizationScoped() {
  return {
    Paths: {
      enter(paths, ctx) {
        for (const path of Object.keys(paths)) {
          const location = ctx.location.child([path]).key();
          if (
            !path.startsWith(ORGANIZATION_PREFIX) &&
            !OUTSIDE_AN_ORGANIZATION.includes(path)
          ) {
            ctx.report({
              message: `${path} is not under ${ORGANIZATION_PREFIX}. Every OpenBot resource belongs to an organization, as every Intelligence v2 resource does.`,
              location,
            });
            continue;
          }
          for (const segment of path.slice(1).split("/")) {
            const parameter = /^\{(.+)\}$/.exec(segment)?.[1];
            const ok = parameter
              ? /^[a-z][a-zA-Z0-9]*$/.test(parameter)
              : /^[a-z0-9]+(-[a-z0-9]+)*$/.test(segment);
            if (!ok) {
              ctx.report({
                message: `${path}: "${segment}" should be ${parameter ? "a camelCase parameter, like {botId}" : "lower-case kebab-case, like api-keys"}.`,
                location,
              });
            }
          }
        }
      },
    },
  };
}

function resolved(ctx, node) {
  return node && typeof node === "object" ? ctx.resolve(node).node : node;
}

function operationsOf(pathItem) {
  return METHODS.filter((method) => pathItem[method]).map((method) => [
    method,
    pathItem[method],
  ]);
}

/**
 * The shared Problem schema, or an area's own that is the shared one and more: `allOf` whose first
 * entry is the shared Problem, so an area can name what its problems carry beside the shared members
 * without editing the shared schema.
 */
function isProblemSchema(ctx, schema) {
  if (schema?.$ref === PROBLEM_SCHEMA) return true;
  const own = resolved(ctx, schema);
  return Array.isArray(own?.allOf) && own.allOf[0]?.$ref === PROBLEM_SCHEMA;
}

/** Every error response is application/problem+json, and nothing else, with the shared Problem schema. */
function ProblemDetailsErrors() {
  return {
    PathItem: {
      enter(pathItem, ctx) {
        for (const [method, operation] of operationsOf(pathItem)) {
          for (const [status, raw] of Object.entries(
            operation.responses ?? {},
          )) {
            if (!/^[45]/.test(status) && status !== "default") continue;
            const response = resolved(ctx, raw);
            const content = response?.content ?? {};
            const types = Object.keys(content);
            const schema = content[PROBLEM_JSON]?.schema;
            if (
              types.length !== 1 ||
              types[0] !== PROBLEM_JSON ||
              !isProblemSchema(ctx, schema)
            ) {
              ctx.report({
                message: `${method.toUpperCase()} ${status} must be ${PROBLEM_JSON} only, with the schema ${PROBLEM_SCHEMA}, or one that is allOf it and more (RFC 9457, as Intelligence's v2 API).`,
                location: ctx.location.child([method, "responses", status]),
              });
            }
          }
        }
      },
    },
  };
}

/** Every write takes a required Idempotency-Key header. */
function IdempotencyKeyOnWrites() {
  return {
    Paths: {
      enter(paths, ctx) {
        for (const [path, rawItem] of Object.entries(paths)) {
          if (WITHOUT_IDEMPOTENCY_KEY.includes(path)) continue;
          checkIdempotencyKey(resolved(ctx, rawItem) ?? {}, ctx, path);
        }
      },
    },
  };
}

function checkIdempotencyKey(pathItem, ctx, path) {
  const shared = pathItem.parameters ?? [];
  for (const [method, operation] of operationsOf(pathItem)) {
    if (!WRITE_METHODS.includes(method)) continue;
    const parameters = [...shared, ...(operation.parameters ?? [])].map(
      (parameter) => resolved(ctx, parameter),
    );
    const key = parameters.find(
      (parameter) =>
        parameter?.in === "header" &&
        String(parameter.name).toLowerCase() === "idempotency-key",
    );
    if (key?.required !== true) {
      ctx.report({
        message: `${method.toUpperCase()} is a write, so it takes a required Idempotency-Key header ($ref: '#/components/parameters/IdempotencyKey').`,
        location: ctx.location.child([path, method]),
      });
    }
  }
}

/**
 * Every list pages with `cursor` and `limit` and answers `nextCursor`.
 *
 * A GET on a path that ends in a name rather than a parameter is a list, unless it says it is one
 * thing with `x-openbot-singleton: true`.
 */
function CursorPaging() {
  return {
    Paths: {
      enter(paths, ctx) {
        for (const [path, rawItem] of Object.entries(paths)) {
          const pathItem = resolved(ctx, rawItem);
          const operation = pathItem?.get;
          if (
            !operation ||
            /\}$/.test(path) ||
            operation["x-openbot-singleton"]
          )
            continue;
          const parameters = [
            ...(pathItem.parameters ?? []),
            ...(operation.parameters ?? []),
          ].map((parameter) => resolved(ctx, parameter));
          const query = new Set(
            parameters
              .filter((parameter) => parameter?.in === "query")
              .map((parameter) => parameter.name),
          );
          const ok = resolved(ctx, operation.responses?.["200"]);
          const schema = resolved(
            ctx,
            ok?.content?.["application/json"]?.schema,
          );
          const missing = [
            ...(query.has("cursor") ? [] : ["the cursor parameter"]),
            ...(query.has("limit") ? [] : ["the limit parameter"]),
            ...(schema?.properties?.nextCursor
              ? []
              : ["nextCursor in its 200 response"]),
          ];
          if (missing.length === 0) continue;
          ctx.report({
            message: `GET ${path} is a list, so it needs ${missing.join(", ")} (cursor paging, as Intelligence's v2 API). Mark a single resource x-openbot-singleton: true.`,
            location: ctx.location.child([path, "get"]),
          });
        }
      },
    },
  };
}

/**
 * Answers whose mock is given in app/orval.config.ts instead of from an example: orval makes no
 * mock of its own for them.
 */
const MOCKED_IN_ORVAL_CONFIG = ["exportBotRunTrace"];

/**
 * Every JSON answer a write or a read succeeds with carries an example.
 *
 * The app's mocks are generated from the spec's examples (app/orval.config.ts, `useExamples`). An
 * answer with none is mocked with faker, which the app does not depend on, so one missing example
 * broke the app's typecheck on a spec-only pull request. Caught here, at lint, with the example's
 * place named.
 */
function SuccessExamples() {
  return {
    PathItem: {
      enter(pathItem, ctx) {
        for (const [method, operation] of operationsOf(pathItem)) {
          if (MOCKED_IN_ORVAL_CONFIG.includes(operation.operationId)) continue;
          for (const [status, raw] of Object.entries(
            operation.responses ?? {},
          )) {
            if (!/^2/.test(status)) continue;
            const media = resolved(ctx, raw)?.content?.["application/json"];
            if (!media) continue;
            const schema = resolved(ctx, media.schema);
            if (
              media.examples ||
              media.example !== undefined ||
              schema?.example !== undefined ||
              schema?.examples
            )
              continue;
            ctx.report({
              message: `${method.toUpperCase()} ${status} answers JSON with no example. Give it one (content.application/json.examples): the app's mocks are made from examples, and one without is mocked with a library the app doesn't have.`,
              location: ctx.location.child([method, "responses", status]),
            });
          }
        }
      },
    },
  };
}

/** The document is OpenAPI 3.1, which every tool in the chain was checked against. */
function OpenApi31() {
  return {
    Root: {
      enter(root, ctx) {
        if (/^3\.1\.\d+$/.test(String(root.openapi))) return;
        ctx.report({
          message: `openapi is ${root.openapi}. OpenBot's API is OpenAPI 3.1, like Intelligence's.`,
          location: ctx.location.child(["openapi"]),
        });
      },
    },
  };
}

export default function openbotRules() {
  return {
    id: "openbot",
    rules: {
      oas3: {
        "no-intelligence-collision": NoIntelligenceCollision,
        "organization-scoped": OrganizationScoped,
        "problem-details-errors": ProblemDetailsErrors,
        "idempotency-key-on-writes": IdempotencyKeyOnWrites,
        "cursor-paging": CursorPaging,
        "success-examples": SuccessExamples,
        "openapi-3-1": OpenApi31,
      },
    },
  };
}
