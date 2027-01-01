/**
 * The rest of the phone's Connections, as the web app's: where an app's sign-in ends (src/connect-app.ts
 * `returnToFor`), a directory app's row, and Add custom MCP's form (src/add-server.ts).
 */
import { expect, mock, test } from "bun:test";
import {
  serverBody,
  serverFormProblems,
  serverRefusal,
} from "../src/add-server";
import {
  connectAccount,
  directorySummary,
  returnToFor,
  slugOf,
} from "../src/connect-app";

const form = {
  title: "Figma",
  url: "https://mcp.figma.com/mcp",
  token: "",
  tokenHeader: "",
};

test("the sign-in ends back in the app only where OpenBot offers it, and on the web's Connections page elsewhere", () => {
  expect(returnToFor({ mobileConnections: true })).toBe("mobile");
  expect(returnToFor({})).toBe("connections");
  expect(returnToFor(undefined)).toBe("connections");
});

test("a sign-in that ends on the web's page is closed by the person, and the app is asked", async () => {
  const start = mock(async () => ({
    next: "consent" as const,
    authorizationUrl: "https://notion.example/sign-in",
  }));
  const confirm = mock(async () => ({ connected: true }));
  const outcome = await connectAccount(
    "notion",
    { returnTo: "connections" },
    {
      start,
      open: async () => ({ type: "cancel" }),
      confirm,
    },
  );
  expect(start.mock.calls[0]?.[1]).toEqual({ returnTo: "connections" });
  expect(confirm).toHaveBeenCalledWith("notion");
  expect(outcome).toEqual({ kind: "connected" });
});

test("a directory app's row: its slug, and a key app says so", () => {
  expect(slugOf("directory:github")).toBe("github");
  const entry = { title: "Stripe", summary: "Payments" };
  expect(directorySummary({ ...entry, connectsWith: "key" })).toBe(
    "Needs a key from Stripe",
  );
  expect(directorySummary({ ...entry, connectsWith: "sign-in" })).toBe(
    "Payments",
  );
});

test("Add custom MCP checks what a person can fix, in the web app's words", () => {
  expect(serverFormProblems(form)).toEqual({});
  expect(serverFormProblems({ ...form, title: " " }).title).toBe(
    "Give it a name.",
  );
  expect(serverFormProblems({ ...form, url: "" }).url).toBe(
    "Enter the server's address.",
  );
  expect(serverFormProblems({ ...form, url: "figma" }).url).toBe(
    "Enter the full address, starting with https://.",
  );
  expect(serverFormProblems({ ...form, url: "ftp://figma.com" }).url).toBe(
    "Enter a web address that starts with https://.",
  );
  // A header is read only with a key.
  expect(serverFormProblems({ ...form, tokenHeader: "x api" })).toEqual({});
  expect(
    serverFormProblems({ ...form, token: "k", tokenHeader: "x api" })
      .tokenHeader,
  ).toBe("A header name is letters, numbers and hyphens, such as x-api-key.");
});

test("Add custom MCP sends every box trimmed, the key and its header only when given, and always just for the person", () => {
  /*
   * Who it's for is always said: left out, the server reads an admin's as everyone in the
   * organization, and the phone never asks.
   */
  expect(
    serverBody({ ...form, title: " Figma ", tokenHeader: "x-api-key" }),
  ).toEqual({
    from: "address",
    title: "Figma",
    url: "https://mcp.figma.com/mcp",
    visibility: "private",
  });
  expect(
    serverBody({ ...form, token: " secret ", tokenHeader: "x-api-key" }),
  ).toEqual({
    from: "address",
    title: "Figma",
    url: "https://mcp.figma.com/mcp",
    token: "secret",
    tokenHeader: "x-api-key",
    visibility: "private",
  });
});

test("a server that needs a key tells a member to ask an admin", () => {
  expect(serverRefusal("APP_NEEDS_KEY", "Needs a key.", false)).toBe(
    "This server needs a key, and only an admin can add one. Ask an admin to add it.",
  );
  expect(serverRefusal("APP_NEEDS_KEY", "Needs a key.", true)).toBe(
    "Needs a key.",
  );
  expect(serverRefusal("APP_NOT_APPROVED", "Not on the list.", true)).toBe(
    "Not on the list.",
  );
});
