import { describe, expect, test } from "bun:test";
import { CANT_SEND_HERE, sendRefused } from "@/lib/channels/send-refused";
import { ClientError } from "@/lib/client";
import { problemBody } from "./conversations-api";

/**
 * WHICH FAILED SENDS ARE REFUSED FOR GOOD, AND WHAT EACH SAYS (lib/channels/send-refused.ts).
 *
 * A step of a send the server marks `retryable: false` can only fail the same way again, so it gets
 * no Try again: it is said by its code, with its way on. Everything that may pass if sent again
 * keeps Try again. Read on the problem documents the server answers (api/openapi/common.yaml).
 */
const refusal = (
  status: number,
  code: string,
  overrides: Record<string, unknown> = {},
) => {
  const body = {
    ...problemBody(status, "The server's sentence.", code),
    ...overrides,
  };
  return new ClientError(body.detail, status, code, body);
};

describe("a send refused for good", () => {
  test("the server's refusals marked not retryable say why, and only a conversation that can't take it offers a new one", () => {
    expect(sendRefused(refusal(404, "CONVERSATION_NOT_FOUND"))).toEqual({
      message:
        "This conversation can't take your message, so it wasn't sent. Start a new conversation to send it.",
      code: "CONVERSATION_NOT_FOUND",
      way: "new-conversation",
    });
    expect(sendRefused(refusal(409, "CONVERSATION_BOT_LIMIT"))?.way).toBe(
      "new-conversation",
    );
    expect(sendRefused(refusal(403, "SHARED_CONVERSATIONS_OFF"))?.way).toBe(
      "new-conversation",
    );
    for (const [status, code] of [
      [403, "CONVERSATION_READ_ONLY"],
      [404, "BOT_NOT_FOUND"],
      [403, "PERMISSION_DENIED"],
      [403, "FORBIDDEN"],
    ] as const) {
      const said = sendRefused(refusal(status, code));
      expect(said?.code).toBe(code);
      expect(said?.way).toBeUndefined();
      expect(said?.message).toContain("wasn't sent");
    }
  });

  test("one this table doesn't know still says plainly it can't be sent here", () => {
    expect(sendRefused(refusal(422, "SOMETHING_NEW"))).toEqual({
      message: CANT_SEND_HERE,
      code: "SOMETHING_NEW",
    });
  });

  test("a plan the organization needs says the server's own next step", () => {
    const said = sendRefused(
      refusal(402, "PLAN_REQUIRED", {
        detail:
          "You've used your free trial. Ask an admin to add a card to keep your Bots running.",
      }),
    );
    expect(said?.message).toStartWith("You've used your free trial.");
    expect(said?.way).toBeUndefined();
  });

  test("what may pass if sent again keeps Try again: retryable refusals, server errors, no answer, signing in", () => {
    expect(sendRefused(refusal(503, "UNAVAILABLE"))).toBeNull();
    expect(sendRefused(refusal(429, "RATE_LIMITED"))).toBeNull();
    expect(
      sendRefused(refusal(409, "IDEMPOTENCY_IN_PROGRESS", { retryable: true })),
    ).toBeNull();
    expect(sendRefused(refusal(401, "UNAUTHENTICATED"))).toBeNull();
    expect(sendRefused(new TypeError("Failed to fetch"))).toBeNull();
    expect(sendRefused(new Error("REST run request failed"))).toBeNull();
    // A refusal that didn't say whether it may pass (an older route's `{ error }`) is not assumed final.
    expect(
      sendRefused(
        new ClientError("Not found.", 404, undefined, { error: "Not found." }),
      ),
    ).toBeNull();
  });
});
