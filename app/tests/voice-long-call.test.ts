import { afterEach, expect, jest, setSystemTime, test } from "bun:test";
import type { SaveVoiceSessionInput } from "@openbot/shared/voice-session";
import { VoiceSession } from "../src/lib/voice/session";
import type {
  ConnectVoice,
  VoiceConnection,
  VoiceEvent,
} from "../src/lib/voice/types";

/**
 * A voice call has no time limit of its own, and carries on past its provider session's end.
 *
 * Reported by W.build on 1.2.14: every call ended with "This call reached its 15-minute limit".
 * The fifteen minutes were the app's own; OpenAI's Realtime sessions run 60 minutes, and ChatGPT
 * voice and Gemini Live carry a conversation on past a session's end. Now the call moves to a new
 * provider session before the old one ends, at a pause, handing it what was said; a dropped session
 * reconnects the same way; and a transcript too long to save as one call is saved in parts while
 * the call goes on.
 *
 * Each provider session here is a stand-in that records what the session sends it, as the browser's
 * real transports (webrtc.ts, websocket.ts) do. Time is Bun's fake clock, pinned before the call
 * reads it and moved forward by the test, so the call and the test read one clock. (Pinning it at a
 * real reading taken before the call started left the call a millisecond short: 3,059 seconds
 * against 3,060 in the merge queue. tests/real-clock-bounds.test.ts fails that shape.)
 */

type Leg = {
  sent: VoiceEvent[];
  muted: boolean;
  closed: boolean;
  emit(event: VoiceEvent): void;
  drop(message: string): void;
};

function call(options: { refuseAfter?: number } = {}) {
  const legs: Leg[] = [];
  const saved: SaveVoiceSessionInput[] = [];
  const connect: ConnectVoice = async ({ onEvent, onError }) => {
    if (options.refuseAfter !== undefined && legs.length >= options.refuseAfter)
      throw new Error("Too many call attempts. Try again in a moment.");
    const leg: Leg = {
      sent: [],
      muted: false,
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
      mute: (muted) => {
        leg.muted = muted;
      },
      close: () => {
        leg.closed = true;
      },
    };
    return connection;
  };
  const session = new VoiceSession({
    channelId: "channel-1",
    connect,
    askAgent: async () => "Booked",
    context: () => "user: Plan the Lisbon trip",
    onEnd: (input) => saved.push(input),
  });
  return { session, legs, saved };
}

const said = (leg: Leg, id: string, role: "user" | "assistant", text: string) =>
  leg.emit({
    type: "conversation.item.created",
    item: {
      id,
      type: "message",
      role,
      content: [{ type: role === "user" ? "input_text" : "text", text }],
    },
  });

/** When the call starts, on the fake clock. */
const START = Date.UTC(2026, 11, 10, 9, 0, 0);

/** The clock pinned, on fake timers, before anything reads it. */
const pinClock = () => {
  jest.useFakeTimers();
  setSystemTime(START);
};

/** The session checks the clock once a second: the next check runs, and what it started settles. */
const nextCheck = async () => {
  jest.advanceTimersByTime(1_000);
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

/** The clock moved to `ms` after the call started, without running the checks in between. */
const at = (ms: number) => setSystemTime(START + ms);

const contextOf = (leg: Leg) => JSON.stringify(leg.sent);

afterEach(() => {
  jest.useRealTimers();
  setSystemTime();
});

test("a call carries on past fifteen minutes and past its provider session's end, with what was said", async () => {
  pinClock();
  const { session, legs, saved } = call();
  try {
    await session.start();
    expect(session.getSnapshot().phase).toBe("connected");
    const [first] = legs;
    if (!first) throw new Error("No session");
    said(first, "u1", "user", "Book the 9am flight to Lisbon on Friday");
    said(first, "a1", "assistant", "The 9am Friday flight is on hold for you.");

    at(16 * 60_000);
    await nextCheck();
    expect(session.getSnapshot().phase).toBe("connected");
    expect(session.getSnapshot().error).toBeUndefined();
    expect(legs).toHaveLength(1);

    // Before OpenAI's 60-minute end, at a pause, the call moves to a new session.
    at(51 * 60_000);
    await nextCheck();
    expect(legs).toHaveLength(2);
    const second = legs[1];
    if (!second) throw new Error("No second session");
    expect(first.closed).toBe(true);
    expect(second.closed).toBe(false);
    expect(second.muted).toBe(false);
    expect(contextOf(second)).toContain(
      "Book the 9am flight to Lisbon on Friday",
    );
    expect(contextOf(second)).toContain("on hold for you");
    expect(contextOf(second)).toContain("Plan the Lisbon trip");
    expect(session.getSnapshot()).toMatchObject({ phase: "connected" });
    expect(session.getSnapshot().seconds).toBe(51 * 60 + 1);

    // The old session's goodbye is not the call's.
    first.drop("The voice call ended. You can call again.");
    expect(session.getSnapshot().phase).toBe("connected");

    said(second, "u2", "user", "And a window seat");
    session.end();
    expect(saved).toHaveLength(1);
    expect(saved[0]?.transcript.map((entry) => entry.text)).toEqual([
      "Book the 9am flight to Lisbon on Friday",
      "The 9am Friday flight is on hold for you.",
      "And a window seat",
    ]);
  } finally {
    session.end();
  }
});

test("a move waits for a pause, then goes ahead before the provider would end the session", async () => {
  pinClock();
  const { session, legs } = call();
  try {
    await session.start();
    const [first] = legs;
    if (!first) throw new Error("No session");
    first.emit({ type: "input_audio_buffer.speech_started" });
    at(51 * 60_000);
    await nextCheck();
    expect(legs).toHaveLength(1);
    at(58 * 60_000);
    await nextCheck();
    expect(legs).toHaveLength(2);
    expect(session.getSnapshot().phase).toBe("connected");
  } finally {
    session.end();
  }
});

test("a dropped or expired provider session reconnects with the conversation; the call ends only if that fails", async () => {
  const { session, legs } = call({ refuseAfter: 3 });
  try {
    await session.start();
    const [first] = legs;
    if (!first) throw new Error("No session");
    said(first, "u1", "user", "Draft the board update");
    first.drop("The voice connection was lost. Call again to reconnect.");
    await Bun.sleep(0);
    expect(legs).toHaveLength(2);
    expect(session.getSnapshot().phase).toBe("connected");
    expect(contextOf(legs[1] as Leg)).toContain("Draft the board update");

    (legs[1] as Leg).emit({
      type: "error",
      error: { code: "session_expired" },
    });
    await Bun.sleep(0);
    expect(legs).toHaveLength(3);
    expect(session.getSnapshot().phase).toBe("connected");

    (legs[2] as Leg).drop(
      "The voice connection was lost. Call again to reconnect.",
    );
    await Bun.sleep(0);
    expect(session.getSnapshot().phase).toBe("error");
    expect(session.getSnapshot().error?.message).toContain(
      "voice connection was lost",
    );
  } finally {
    session.end();
  }
});

test("a transcript too long to save as one call is saved in parts while the call goes on", async () => {
  const { session, legs, saved } = call();
  try {
    await session.start();
    const [first] = legs;
    if (!first) throw new Error("No session");
    for (let i = 0; i < 320; i++)
      said(first, `u${i}`, i % 2 ? "assistant" : "user", `Line ${i}`);
    expect(session.getSnapshot().phase).toBe("connected");
    expect(saved).toHaveLength(1);
    session.end();
    expect(saved).toHaveLength(2);
    const lines = saved.flatMap((part) => part.transcript.map((e) => e.text));
    expect(lines).toHaveLength(320);
    expect(lines[0]).toBe("Line 0");
    expect(lines[319]).toBe("Line 319");
    expect(saved[0]?.id).not.toBe(saved[1]?.id);
  } finally {
    session.end();
  }
});
