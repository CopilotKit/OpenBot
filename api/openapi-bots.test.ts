import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import {
  CreateBotBody,
  FinishAgentCoreSignInResponse,
  GetAgentCoreRedirectUriQueryParams,
  GetBotAgentCoreConnectionResponse,
  StartAgentCoreSignInBody,
  StartAgentCoreSignInResponse,
  UpdateBotBody,
} from "../app/src/lib/api/generated/bots/bots.zod";

/**
 * The Bots and Team Bots operations each ask for their own resource's scope: a read for a GET, a
 * write for anything else. An app given bots:read can see what a Bot is doing for its person, but
 * cannot pause it, reset it or publish it; one given team-bots:write can publish without being able to
 * change the Bot itself. These hold every operation to that, the per-person ones under people/ too.
 */

type Operation = { security?: Record<string, string[]>[] };
type Spec = {
  paths: Record<string, Record<string, Operation>>;
  components: {
    securitySchemes: {
      appOAuth: {
        flows: { authorizationCode: { scopes: Record<string, string> } };
      };
    };
  };
};

const spec = parse(
  readFileSync(join(import.meta.dir, "openapi.yaml"), "utf8"),
) as Spec;
/** The Bots area's own file: other areas keep addresses under a Bot too (its follow-ups, its shared use). */
const area = parse(
  readFileSync(join(import.meta.dir, "openapi", "bots.yaml"), "utf8"),
) as Pick<Spec, "paths">;
const ORGANIZATION = "/api/v2/organizations/{organizationId}/";
const METHODS = ["get", "post", "put", "patch", "delete"];

/** The resource whose scope an address of the Bots area asks for. */
function resourceOf(path: string): "bots" | "team-bots" {
  const rest = path.slice(ORGANIZATION.length);
  return rest.startsWith("team-bots") ||
    rest.endsWith("/clear-team-bot-consents")
    ? "team-bots"
    : "bots";
}

function operations() {
  const found: { path: string; method: string; scopes: string[] }[] = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    if (!(path in area.paths)) continue;
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) continue;
      const scopes =
        operation.security?.find((entry) => "appOAuth" in entry)?.appOAuth ??
        [];
      found.push({ path, method, scopes });
    }
  }
  return found;
}

test("every Bots and Team Bots operation asks for its resource's read or write scope", () => {
  const all = operations();
  // The five Bot operations, the rest of a Bot's, a person's attention, and every Team Bot one.
  expect(all.length).toBeGreaterThanOrEqual(30);
  for (const { path, method, scopes } of all) {
    const resource = resourceOf(path);
    expect({ path, method, scopes }).toEqual({
      path,
      method,
      // readBots is a read with its ids in a body (a hundred would overrun an address), as
      // readBotApp is: it asks for the read scope.
      scopes: [
        `${resource}:${method === "get" || path.endsWith("/bots/read") ? "read" : "write"}`,
      ],
    });
  }
});

test("every scope those operations ask for is one an app can be given", () => {
  const offered = Object.keys(
    spec.components.securitySchemes.appOAuth.flows.authorizationCode.scopes,
  );
  for (const { scopes } of operations())
    for (const scope of scopes) expect(offered).toContain(scope);
});

const runtimeArn =
  "arn:aws:bedrock-agentcore:us-east-1:123456789012:runtime/ExpenseReview-0123456789";
const invocation = `https://bedrock-agentcore.us-east-1.amazonaws.com/runtimes/${encodeURIComponent(runtimeArn)}/invocations`;
// GetAgentRuntime accepts a longer ID than it allows in the returned Runtime ARN.
const longestName = "A".repeat(48);
const configuration = {
  runtime: { arn: runtimeArn, region: "us-east-1", qualifier: "Preview" },
  issuer: "https://cognito-idp.us-east-1.amazonaws.com/us-east-1_Example",
  clientId: "exampleclient",
  scopes: ["openid", "expenses/invoke"],
};

test("AgentCore setup accepts a Runtime or its invocation URL and preserves the selected endpoint", () => {
  const newBot = {
    name: "Expense Review",
    title: "",
    roleDescription: "Review receipts.",
    visibility: "private",
  };
  for (const runtime of [
    configuration.runtime,
    { arn: runtimeArn, region: "us-east-1" },
    {
      ...configuration.runtime,
      arn: runtimeArn.replace("ExpenseReview", longestName),
    },
    invocation,
    invocation.replace("ExpenseReview", longestName),
    `${invocation}?qualifier=Preview`,
  ]) {
    const draft = { newBot, configuration: { ...configuration, runtime } };
    expect(StartAgentCoreSignInBody.parse(draft)).toEqual(draft);
  }
  for (const runtime of [
    invocation.replace("https:", "http:"),
    invocation.replace("amazonaws.com", "amazonaws.com.example.org"),
    invocation.replace("us-east-1", "us-west-2"),
    invocation.replace("%2F", "%252F"),
    invocation.replace("ExpenseReview", `${longestName}A`),
    invocation.replace("/invocations", "/sessions"),
    `${invocation}?qualifier=Preview&qualifier=DEFAULT`,
    { ...configuration.runtime, arn: `${runtimeArn}/runtime-endpoint/Preview` },
    {
      ...configuration.runtime,
      arn: runtimeArn.replace("ExpenseReview", `${longestName}A`),
    },
  ]) {
    expect(
      StartAgentCoreSignInBody.safeParse({
        newBot,
        configuration: { ...configuration, runtime },
      }).success,
    ).toBe(false);
  }
  expect(StartAgentCoreSignInBody.safeParse({ newBot }).success).toBe(false);
  const issuer = `${configuration.issuer}/.well-known/openid-configuration`;
  expect(GetAgentCoreRedirectUriQueryParams.parse({ issuer })).toEqual({
    issuer,
  });
  expect(
    GetAgentCoreRedirectUriQueryParams.safeParse({
      issuer: "http://example.org",
    }).success,
  ).toBe(false);
  for (const binding of [
    { resource: "https://expenses.example.org" },
    { audience: "expenses" },
  ]) {
    const draft = {
      newBot,
      configuration: { ...configuration, issuer, binding },
    };
    expect(StartAgentCoreSignInBody.parse(draft)).toEqual(draft);
  }
  expect(
    CreateBotBody.parse({
      ...newBot,
      endpoint: invocation,
      auth: { header: "Authorization", value: "example" },
    }).auth?.value,
  ).toBe("example");
});

test("the AgentCore client can reconnect by Bot id and exposes only sign-in and display fields", () => {
  const botId = "agent_expenses";
  expect(StartAgentCoreSignInBody.parse({ botId })).toEqual({ botId });
  const credentials = {
    accessToken: "access",
    refreshToken: "refresh",
    idToken: "id",
    codeVerifier: "verifier",
  };
  const signIn = {
    signInId: crypto.randomUUID(),
    authorizationUrl: "https://example.org/sign-in",
    expiresAt: "2027-01-01T12:00:00Z",
  };
  expect(
    StartAgentCoreSignInResponse.parse({ ...signIn, ...credentials }),
  ).toEqual(signIn);
  for (const status of ["disconnected", "connected", "reconnect", "future"]) {
    const connection = {
      configuration,
      redirectUri: "https://example.org/callback",
      status,
    };
    expect(
      GetBotAgentCoreConnectionResponse.parse({
        ...connection,
        ...credentials,
        configuration: { ...configuration, clientSecret: "secret" },
      }),
    ).toEqual(connection);
  }
  const result = { botId, status: "connected" };
  expect(
    FinishAgentCoreSignInResponse.parse({ ...result, ...credentials }),
  ).toEqual(result);
});

/*
 * A Bot's instructions hold up to 5000 characters. They were capped at 1000, which a person writing
 * real instructions for a Bot ran into. Both places they are written: what it does, which a Bot
 * with no address runs on, and the starter Bot's own instructions.
 */
test("a Bot's instructions take up to 5000 characters, on create and on a change", () => {
  const bot = {
    name: "Expense Review",
    title: "",
    roleDescription: "Review receipts.",
    visibility: "private",
  };
  for (const body of [CreateBotBody, UpdateBotBody]) {
    for (const field of ["roleDescription", "instructions"]) {
      expect(
        body.safeParse({ ...bot, [field]: "r".repeat(4999) }).success,
      ).toBe(true);
      expect(
        body.safeParse({ ...bot, [field]: "r".repeat(5000) }).success,
      ).toBe(true);
      expect(
        body.safeParse({ ...bot, [field]: "r".repeat(5001) }).success,
      ).toBe(false);
    }
  }
});
