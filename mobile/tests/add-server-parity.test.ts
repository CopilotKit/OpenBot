/**
 * Adding an MCP server by its address on the phone (../src/add-server.ts) checks the form as the web app's form does
 * (app/src/lib/plugins/form.ts): the same box is held up, with the same words, on what people really type.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { addServerFormSchema } from "../../app/src/lib/plugins/form";
import { type ServerForm, serverFormProblems } from "../src/add-server";

// It loads the web app's form rules and zod: 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

/** What the web app's form says is wrong with each box: its first word for each. */
function webProblems(
  form: ServerForm,
): Partial<Record<keyof ServerForm, string>> {
  const parsed = addServerFormSchema.safeParse({
    ...form,
    hostTokenEndpoint: "",
  });
  const problems: Partial<Record<keyof ServerForm, string>> = {};
  if (parsed.success) return problems;
  for (const issue of parsed.error.issues) {
    const box = issue.path[0] as keyof ServerForm;
    problems[box] ??= issue.message;
  }
  return problems;
}

const form = (extra: Partial<ServerForm> = {}): ServerForm => ({
  title: "Linear",
  url: "https://mcp.linear.app/mcp",
  token: "",
  tokenHeader: "",
  ...extra,
});

const FORMS: ServerForm[] = [
  form(),
  form({
    title: "  Internal wiki  ",
    url: "  http://wiki.corp.example:8080/mcp  ",
  }),
  form({ title: "" }),
  form({ title: "    " }),
  form({ title: "A".repeat(60) }),
  form({ title: "A".repeat(61) }),
  form({ url: "" }),
  form({ url: "mcp.linear.app/mcp" }),
  form({ url: "linear" }),
  form({ url: "ftp://files.example.com/mcp" }),
  form({ url: "ws://localhost:3000/mcp" }),
  form({ url: "javascript:alert(1)" }),
  form({ token: "lin_api_8Qz", tokenHeader: "x-api-key" }),
  form({ token: "lin_api_8Qz", tokenHeader: "  X-Api-Key  " }),
  form({ token: "lin_api_8Qz", tokenHeader: "api key" }),
  form({ token: "lin_api_8Qz", tokenHeader: "x-api-key:" }),
  form({ token: "lin_api_8Qz", tokenHeader: "x".repeat(100) }),
  form({ token: "lin_api_8Qz", tokenHeader: "x".repeat(101) }),
  form({ token: "", tokenHeader: "api key" }),
  form({ token: "   ", tokenHeader: "api key" }),
  form({ title: "", url: "", token: "lin_api_8Qz", tokenHeader: "bad header" }),
];

test("every box is held up exactly where the web app's form holds it up, in its words", () => {
  for (const one of FORMS) {
    expect({ form: one, problems: serverFormProblems(one) }).toEqual({
      form: one,
      problems: webProblems(one),
    });
  }
});
