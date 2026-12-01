import { describe, expect, test } from "bun:test";
import {
  connectCodeRequestSchema,
  exchangeRequestSchema,
  JOIN_TOKEN_PROTOCOL_PREFIX,
  joinedLearningContainer,
  joinTokenFromProtocols,
  joinTokenProtocols,
  recorderPaths,
  TRAJECTORY_GATE_REFUSALS,
} from "./recorder-api";

const INSTALL_ID = "0123456789abcdef0123456789abcdef";

describe("a join token carried in a socket's subprotocols", () => {
  // Intelligence's join tokens are UUIDs (randomUUID); the rest are what a future one, or a hostile header, could be.
  const tokens = [
    "5f0d6c0e-2f1a-4a53-9d51-6f3d6b1f6f10",
    ...Array.from({ length: 500 }, () => crypto.randomUUID()),
    // Standard base64 of these holds `+` and `/`, which a subprotocol may not.
    "~~~?>>>",
    "ünïcödé-tøken",
    "t".repeat(4096),
  ];

  test("round-trips every token, as a subprotocol a browser accepts", () => {
    // RFC 6455: each protocol is an RFC 7230 token, no separators.
    const tokenChars = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
    for (const token of tokens) {
      const protocols = joinTokenProtocols(token);
      expect(protocols[0]).toBe("phoenix");
      expect(protocols[1]?.startsWith(JOIN_TOKEN_PROTOCOL_PREFIX)).toBe(true);
      for (const protocol of protocols) expect(protocol).toMatch(tokenChars);
      expect(joinTokenFromProtocols(protocols.join(", "))).toBe(token);
      expect(joinTokenFromProtocols(protocols.join(","))).toBe(token);
    }
  });

  test("finds nothing in a header without one, or with one that is not base64url", () => {
    for (const header of [
      null,
      "",
      "phoenix",
      "phoenix, graphql-ws",
      `${JOIN_TOKEN_PROTOCOL_PREFIX}`,
      `phoenix, ${JOIN_TOKEN_PROTOCOL_PREFIX}abc+/=`,
      `phoenix, ${JOIN_TOKEN_PROTOCOL_PREFIX}${"_".repeat(7)}`,
    ])
      expect(joinTokenFromProtocols(header)).toBeNull();
  });
});

describe("recorder request schemas", () => {
  test("each schema accepts its documented example and rejects an extra field", () => {
    const cases: [
      { safeParse: (v: unknown) => { success: boolean } },
      Record<string, unknown>,
    ][] = [
      [connectCodeRequestSchema, { via: "web" }],
      [
        exchangeRequestSchema,
        { code: "obc_abc", label: "Work laptop", installId: INSTALL_ID },
      ],
    ];
    for (const [schema, example] of cases) {
      expect(schema.safeParse(example).success).toBe(true);
      expect(schema.safeParse({ ...example, extra: 1 }).success).toBe(false);
    }
  });

  test("exchangeRequestSchema refuses an installId that is not 32 lowercase hex digits", () => {
    const base = { code: "obc_abc", label: "Work laptop" };
    for (const installId of [
      "0123456789ABCDEF0123456789ABCDEF",
      "0123456789abcdef",
      `${INSTALL_ID}0`,
      "g123456789abcdef0123456789abcdef",
    ]) {
      expect(
        exchangeRequestSchema.safeParse({ ...base, installId }).success,
      ).toBe(false);
    }
  });
});

describe("recorder constants and paths", () => {
  test("trajectoryConnect encodes the space", () => {
    expect(recorderPaths.trajectoryConnect("a b")).toBe(
      "/api/copilotkit/trajectory/a%20b/connect",
    );
  });

  test("outside the API the Recorder keeps only the released Desktop shells' connect code and the capture pass", () => {
    expect({
      connectCodes: recorderPaths.connectCodes,
      trajectoryConnect: recorderPaths.trajectoryConnect("t"),
    }).toEqual({
      connectCodes: "/api/recorder/connect-codes",
      trajectoryConnect: "/api/copilotkit/trajectory/t/connect",
    });
    expect(Object.keys(recorderPaths).sort()).toEqual([
      "connectCodes",
      "trajectoryConnect",
    ]);
  });

  test("the gate refusals carry the documented statuses", () => {
    expect(
      Object.values(TRAJECTORY_GATE_REFUSALS).map((r) => r.status),
    ).toEqual([400, 403, 503]);
  });
});

describe("joinedLearningContainer", () => {
  test("a pass joins the person's container unless there is none or it does not exist and could not be made", () => {
    const cases: [
      Parameters<typeof joinedLearningContainer>[0],
      string | null,
    ][] = [
      [{ state: "assigned", containerId: "c1" }, "c1"],
      // OpenBot could not check (Learning delivery off, or Intelligence not answering): the pass still names it.
      [{ state: "learning-off", containerId: "c1" }, "c1"],
      [{ state: "unverified", containerId: "c1" }, "c1"],
      [{ state: "unverified", containerId: null }, null],
      [{ state: "unassigned", containerId: null }, null],
      [{ state: "missing", containerId: "c1" }, null],
      [{ state: "unjoined", containerId: "c1" }, null],
    ];
    for (const [learning, joined] of cases)
      expect(joinedLearningContainer(learning)).toBe(joined);
  });
});
