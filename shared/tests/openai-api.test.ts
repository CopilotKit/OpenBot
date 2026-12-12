import { expect, test } from "bun:test";
import cases from "../fixtures/openai-api-cases.json";
import { openAIApiOn, openAIWireRoute, statelessFields } from "../openai-api";

/**
 * Which OpenAI-wire API a Bot calls a model on, on real connections as OpenBot saves them: a Grok
 * model on xAI's own address goes to the Responses API, stateless with its encrypted reasoning asked
 * back, because xAI's row in model-call-policy.json says so (xAI lists Chat Completions as
 * deprecated, and Chat Completions has no field for that reasoning). Everything else picks as it did.
 * The Python twin reads the same cases (agent-langgraph-agui/tests/test_openai_api.py).
 */
for (const c of cases.cases)
  test(c.why, () => {
    const route = openAIWireRoute({
      baseUrl: c.base_url ?? undefined,
      model: c.model,
    });
    expect(openAIApiOn(c.model, route)).toBe(c.api as "responses" | "chat");
    expect(statelessFields(route)).toEqual(c.stateless as object);
  });
