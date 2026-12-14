/**
 * No sampling setting a Claude model refuses ever leaves this engine, on the wire.
 *
 * Claude 4.7 and later refuse `temperature`, `top_p` and `top_k` with a 400 ("`temperature` is
 * deprecated for this model."), and a framework can send one on its own: Agno sent 0.7 on every
 * call (12 Dec 2026). This engine sets none, and LangChain's Anthropic client sends none it isn't
 * given. This holds it so: a whole run, through OpenBot's model gateway in miniature, to aimock in
 * strict mode, which refuses a sampling setting exactly as Anthropic does, with every request
 * judged by the shared model-call table (`samplingToDrop`).
 */
import assert from "node:assert/strict";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { LLMock } from "@copilotkit/aimock";
import { samplingToDrop } from "../../shared/model-call-policy.ts";
import { conversation, run, withEngine } from "./helpers.ts";

type Sent = { body: Record<string, unknown>; version: string; status: number };

/** `/anthropic/v1/messages` passed on to aimock as the gateway passes an API-key connection's. */
async function gateway(provider: string) {
  const sent: Sent[] = [];
  const server = createServer(
    async (request: IncomingMessage, response: ServerResponse) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = Buffer.concat(chunks);
      const version = String(
        request.headers["anthropic-version"] ?? "2023-06-01",
      );
      const upstream = await fetch(
        `${provider}${(request.url ?? "/").replace(/^\/anthropic/, "")}`,
        {
          method: request.method ?? "POST",
          headers: {
            "content-type": "application/json",
            "anthropic-version": version,
            "x-api-key": "sk-aimock",
          },
          body,
        },
      );
      const text = await upstream.text();
      sent.push({
        body: JSON.parse(body.toString("utf8")) as Record<string, unknown>,
        version,
        status: upstream.status,
      });
      response.writeHead(upstream.status, {
        "content-type":
          upstream.headers.get("content-type") ?? "application/json",
      });
      response.end(text);
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    sent,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

for (const model of ["claude-sonnet-5-5", "claude-opus-5-5", "claude-opus-6"]) {
  test(`a run on ${model} sends no sampling setting the model refuses`, async () => {
    const provider = new LLMock({ port: 0, strict: true, logLevel: "silent" });
    provider.on({ userMessage: "Say hello" }, { content: "hello" });
    await provider.start();
    const relay = await gateway(provider.url);
    try {
      await withEngine(
        { env: { OPENBOT_MODEL_GATEWAY_URL: relay.base } },
        async (base) => {
          const result = await run(
            base,
            conversation({
              messages: [{ id: "u1", role: "user", content: "Say hello" }],
              forwardedProps: {
                openbotModel: { model },
                openbotModelRoute: { via: "anthropic", token: "sk-aimock" },
              },
            }),
          );
          assert.ok(
            result.events.some((event) => event.type === "RUN_FINISHED"),
            JSON.stringify(
              result.events.filter((event) => event.type === "RUN_ERROR"),
            ),
          );
        },
      );
      assert.ok(relay.sent.length > 0, "the run called the model");
      for (const call of relay.sent) {
        assert.equal(call.status, 200);
        assert.deepEqual(
          samplingToDrop(String(call.body.model), call.body, call.version),
          [],
        );
      }
    } finally {
      await relay.close();
      await provider.stop();
    }
  });
}
