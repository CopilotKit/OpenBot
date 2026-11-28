import { expect, test } from "bun:test";
import { mintMessageId, referencesForReply, replyHeaders } from "./threading";

test("references chain the parent message id", () => {
  expect(
    referencesForReply({
      messageId: "<a@x>",
      references: "<b@x>",
    }),
  ).toBe("<b@x> <a@x>");
});

test("replyHeaders set In-Reply-To and keep threadId", () => {
  const headers = replyHeaders(
    { messageId: "<parent@x>", threadId: "t1", references: "<z@x>" },
    "<new@x>",
  );
  expect(headers.inReplyTo).toBe("<parent@x>");
  expect(headers.threadId).toBe("t1");
  expect(headers.references).toBe("<z@x> <parent@x>");
});

test("mintMessageId uses mailbox domain", () => {
  expect(mintMessageId("a@example.com")).toMatch(/@example\.com>$/);
});
