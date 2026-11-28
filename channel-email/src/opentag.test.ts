import { describe, expect, test } from "bun:test";
import {
  channelUserId,
  linkCodeIn,
  runInput,
  textFromAgUiStream,
} from "./opentag";

describe("opentag helpers", () => {
  test("channel user id is email:mailbox:from", () => {
    expect(
      channelUserId({
        mailboxId: "me",
        fromAddress: "owner@example.com",
      }),
    ).toBe("email:me:owner@example.com");
  });

  test("link code is found in subject or body", () => {
    expect(linkCodeIn("link abcdefgh-1234")).toBe("abcdefgh-1234");
    expect(linkCodeIn("Please LINK xyz98765 now")).toBe("xyz98765");
    expect(linkCodeIn("no code here")).toBeNull();
  });

  test("runInput carries openbot.sender context", () => {
    const body = runInput({
      mailboxId: "me",
      fromAddress: "owner@example.com",
      messageId: "m1",
      text: "hello",
    });
    expect(body.messages[0]?.content).toBe("hello");
    expect(body.context[0]?.description).toBe("openbot.sender");
    expect(body.context[0]?.value).toContain("email:me:owner@example.com");
  });

  test("textFromAgUiStream joins deltas", () => {
    const body = [
      'data: {"delta":"Hello "}',
      'data: {"delta":"there"}',
      "data: [DONE]",
    ].join("\n");
    expect(textFromAgUiStream(body)).toBe("Hello there");
  });
});
