import { describe, expect, test } from "bun:test";
import {
  NOT_THERE,
  viewerFailure,
} from "@/components/artifacts/viewer/artifact-viewer";
import { ClientError } from "@/lib/client";

/**
 * What the viewer says when an artifact's link doesn't open. Somebody signed out on the artifacts
 * host whose read is refused for not being signed in (401) was told "Couldn't load this artifact.",
 * as if something had broken, when the answer is that it isn't theirs to open. Not signed in, not
 * found and forbidden are one sentence; only a failure to reach the server says otherwise.
 */
describe("the viewer's refusal", () => {
  test("not signed in, not found and forbidden all say it isn't there or isn't shared", () => {
    for (const status of [401, 403, 404])
      expect(
        viewerFailure(
          new ClientError("Couldn't load this artifact.", status, "X", {
            detail: "Authentication required.",
          }),
        ),
      ).toBe(NOT_THERE);
    expect(NOT_THERE).toBe(
      "This artifact isn't there, or it hasn't been shared with you. Ask whoever sent you the link to share it.",
    );
  });

  test("a sign-in that may not see artifacts is told so, not that the artifact is gone", () => {
    // The problem the server sends an app sign-in from before artifacts had permissions of their own.
    const refused = new ClientError(
      "Couldn't load this artifact.",
      403,
      "PERMISSION_DENIED",
      {
        type: "https://open.bot/errors/permission-denied",
        title: "Permission denied.",
        status: 403,
        detail:
          "This sign-in can't see your artifacts. Sign in again and allow it.",
        code: "PERMISSION_DENIED",
      },
    );
    expect(viewerFailure(refused)).toBe(
      "This sign-in can't see your artifacts. Sign in again.",
    );
  });

  test("a server that can't be reached is said as that", () => {
    expect(viewerFailure(new TypeError("Failed to fetch"))).not.toBe(NOT_THERE);
  });
});
