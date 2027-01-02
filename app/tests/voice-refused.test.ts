import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { waitFor } from "@testing-library/react";
import { startVoiceCall } from "@/lib/api/generated/voice/voice";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { isHeld } from "@/lib/load-failure";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { connectVoice } from "@/lib/voice/connection";
import { VoiceSession } from "@/lib/voice/session";
import type {
  ConnectVoice,
  VoiceConnection,
  VoiceEvent,
} from "@/lib/voice/types";
import { problem, requestOf } from "./learning-api";

setDefaultTimeout(15_000);

/**
 * A voice call waits out a refusal that says "not now", as every read does, and says the server's
 * own sentence when it can't wait any longer.
 *
 * FOUND IN AN AUDIT OF REFUSED REQUESTS (Jan 2027): a call whose request was refused 429 ("try again
 * shortly") ended at once, where every read now waits the `Retry-After` and asks again
 * (lib/failure-wait.ts); and the voice configuration's refusal was replaced by "Voice calls are
 * unavailable", so a busy OpenBot read as voice switched off.
 *
 * Each provider session here is a stand-in, as in voice-long-call.test.ts, but the request that opens
 * it goes through the real client to a stand-in at the API's address, which answers as the server
 * does over its limit: 429, problem details, `Retry-After` in seconds.
 */

const SAID =
  "You're sending more requests than OpenBot can take at once. Try again in a second.";

const NativeResponse = globalThis.Response;

function tooMany(retryAfterSeconds: number): Response {
  const refused = problem(429, SAID, "RATE_LIMITED");
  return new NativeResponse(refused.body, {
    status: 429,
    headers: {
      "content-type": "application/problem+json",
      "retry-after": String(retryAfterSeconds),
    },
  });
}

/** What each path answers next, in order; the last one stays. */
let answers: Record<string, (() => Response)[]>;
/** How many times each path was asked. */
let asked: Record<string, number>;

function serve(path: string, ...next: (() => Response)[]) {
  answers[path] = next;
}

const originalFetch = globalThis.fetch;
const CALLS =
  "POST /api/v2/organizations/org_1/conversations/channel-1/voice-calls";
const CONFIGURATION = "GET /api/v2/organizations/org_1/voice-configuration";

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.test/" }));
beforeEach(() => {
  answers = {};
  asked = {};
  setCurrentOrganization("org_1");
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init);
      const key = `${request.method} ${request.path}`;
      asked[key] = (asked[key] ?? 0) + 1;
      const queue = answers[key];
      if (!queue || queue.length === 0)
        return problem(404, "Not found.", "NOT_FOUND");
      const answer = queue.length > 1 ? queue.shift() : queue[0];
      return (answer as () => Response)();
    },
    { preconnect: () => undefined },
  );
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  setCurrentOrganization(undefined);
});
afterAll(() => GlobalRegistrator.unregister());

type Leg = {
  sent: VoiceEvent[];
  closed: boolean;
  emit(event: VoiceEvent): void;
  drop(message: string): void;
};

/** A call whose provider sessions open with the real request the transports make (webrtc.ts, websocket.ts). */
function call() {
  const legs: Leg[] = [];
  const connect: ConnectVoice = async ({
    channelId,
    signal,
    onEvent,
    onError,
  }) => {
    await startVoiceCall(
      organizationId(),
      channelId,
      {},
      { "Idempotency-Key": idempotencyKey() },
      { fallback: "Couldn't start the voice call.", signal },
    );
    const leg: Leg = {
      sent: [],
      closed: false,
      emit: (event) => {
        if (!leg.closed) onEvent(event);
      },
      drop: (message) => {
        if (leg.closed) return;
        leg.closed = true;
        onError(new Error(message));
      },
    };
    legs.push(leg);
    const connection: VoiceConnection = {
      stream: new EventTarget() as MediaStream,
      send: (event) => {
        if (leg.closed)
          throw new Error("The voice call is no longer connected.");
        leg.sent.push(event);
      },
      mute: () => undefined,
      close: () => {
        leg.closed = true;
      },
    };
    return connection;
  };
  const session = new VoiceSession({
    channelId: "channel-1",
    connect,
    askAgent: async () => "Done",
    context: () => "",
  });
  return { session, legs };
}

const accepted = () =>
  NativeResponse.json({ transport: "webrtc", sdp: "v=0" }, { status: 201 });

test("a call refused 429 as it starts waits the Retry-After and connects", async () => {
  serve(CALLS, () => tooMany(1), accepted);
  const { session, legs } = call();
  try {
    await session.start();
    expect(session.getSnapshot().phase).toBe("connected");
    expect(session.getSnapshot().error).toBeUndefined();
    expect(asked[CALLS]).toBe(2);
    expect(legs).toHaveLength(1);
  } finally {
    session.end();
  }
});

test("a dropped session whose reconnect is refused 429 waits and carries the call on, with what was said", async () => {
  serve(CALLS, accepted);
  const { session, legs } = call();
  try {
    await session.start();
    const first = legs[0] as Leg;
    first.emit({
      type: "conversation.item.created",
      item: {
        id: "u1",
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Draft the board update" }],
      },
    });
    serve(CALLS, () => tooMany(1), accepted);
    first.drop("The voice connection was lost. Call again to reconnect.");
    await waitFor(() => expect(legs).toHaveLength(2), { timeout: 5_000 });
    expect(session.getSnapshot().phase).toBe("connected");
    expect(session.getSnapshot().error).toBeUndefined();
    expect(JSON.stringify(legs[1]?.sent)).toContain("Draft the board update");
  } finally {
    session.end();
  }
});

test("refused for longer than a call waits, it ends in the server's own sentence, calmly", async () => {
  // The real transports' first step: the voice configuration, refused 429 for longer than a call waits.
  serve(CONFIGURATION, () => tooMany(120));
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: async () => new EventTarget() },
  });
  const session = new VoiceSession({
    channelId: "channel-1",
    connect: connectVoice,
    askAgent: async () => "Done",
    context: () => "",
  });
  try {
    await session.start();
    const { phase, error } = session.getSnapshot();
    expect(phase).toBe("error");
    expect(error?.message).toBe(SAID);
    expect(isHeld(error)).toBe(true);
  } finally {
    session.end();
  }
});
