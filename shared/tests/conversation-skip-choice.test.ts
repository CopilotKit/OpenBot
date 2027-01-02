import { expect, test } from "bun:test";
import {
  botSkipsApprovals,
  conversationSkipChoice,
  SKIP_APPROVALS_NOT_HERE,
  SKIP_APPROVALS_NOT_SHARED,
  SKIP_APPROVALS_NOT_TASK,
  SKIP_APPROVALS_OFF,
} from "../approval-settings-words";

/**
 * SKIP APPROVALS IN A CONVERSATION, AS EVERY APP OFFERS IT: the web's approvals menu, the phone's
 * message box and a Bot's settings all read the server's answer through this one rule, so none offers
 * a choice the server won't keep, and all say the same reason where it can't be on. Fed the server's
 * own answers (the API's ConversationSkipApprovals and BotApprovalMode).
 */

test("where it may be on, it is a choice, on or off as the server last said, and whose it is", () => {
  expect(
    conversationSkipChoice({
      on: false,
      available: true,
      setBy: null,
      unavailableReason: null,
    }),
  ).toEqual({ kind: "choose", on: false, forBot: false });
  expect(
    conversationSkipChoice({
      on: true,
      available: true,
      setBy: "conversation",
      unavailableReason: null,
    }),
  ).toEqual({ kind: "choose", on: true, forBot: false });
  expect(
    conversationSkipChoice({
      on: true,
      available: true,
      setBy: "bot",
      unavailableReason: null,
    }),
  ).toEqual({ kind: "choose", on: true, forBot: true });
});

test("where it can't be on, it says why, a reason it doesn't know as the organization's, and a server without it as such", () => {
  const why = (unavailableReason: string | null) =>
    conversationSkipChoice({
      on: false,
      available: false,
      setBy: null,
      unavailableReason,
    });
  expect(why("organization")).toEqual({
    kind: "unavailable",
    why: SKIP_APPROVALS_OFF,
  });
  expect(why("shared")).toEqual({
    kind: "unavailable",
    why: SKIP_APPROVALS_NOT_SHARED,
  });
  expect(why("task")).toEqual({
    kind: "unavailable",
    why: SKIP_APPROVALS_NOT_TASK,
  });
  expect(why("a-reason-added-later")).toEqual({
    kind: "unavailable",
    why: SKIP_APPROVALS_OFF,
  });
  expect(conversationSkipChoice(undefined)).toEqual({
    kind: "unavailable",
    why: SKIP_APPROVALS_NOT_HERE,
  });
});

test("a Bot reads as skipping only where its person may have it so", () => {
  expect(botSkipsApprovals({ skipApprovals: true, available: true })).toBe(
    true,
  );
  // Kept while the organization has it off, when it does nothing.
  expect(botSkipsApprovals({ skipApprovals: true, available: false })).toBe(
    false,
  );
  expect(botSkipsApprovals({ skipApprovals: false, available: true })).toBe(
    false,
  );
  expect(botSkipsApprovals(undefined)).toBe(false);
});
