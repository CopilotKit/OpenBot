import { describe, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  historyAnchor,
  meetingNewestPage,
  readableTurns,
  readOlderThreadMessages,
  readShare,
  readThreadMessages,
  withOlderPage,
} from "../src/lib/copilot/thread-messages";
import { storedPage } from "./stored-thread";

/**
 * Reading back a conversation that used a tool.
 *
 * The shapes below are copied from a live thread rather than invented. The store writes a tool call
 * as `{id, name, args}`; AG-UI describes `{id, type: "function", function: {name, arguments}}`. A
 * reader that insists on the second and refuses the first throws away every turn in which a Bot did
 * anything, which is the half of the conversation worth keeping.
 */
const userTurn = {
  id: "6953d56c",
  role: "user",
  content: "open hackernews.com and tell me the top 3 stories",
};

/** As the history store writes it. */
const storedToolCall = {
  id: "0fe7b049",
  role: "assistant",
  toolCalls: [
    {
      id: "call_maB4q3",
      name: "computer_navigate",
      args: '{"url":"https://news.ycombinator.com"}',
    },
  ],
};

const toolResult = {
  id: "aa5e9452",
  role: "tool",
  toolCallId: "call_maB4q3",
  content: '{"ok":true,"title":"Hacker News"}',
};

const answer = { id: "5c1f", role: "assistant", content: "Top 3 stories…" };

describe("restoring a conversation that used a tool", () => {
  test("a browsing turn survives the read", () => {
    const { messages, unreadable } = readableTurns([
      userTurn,
      storedToolCall,
      toolResult,
      answer,
    ]);

    // Every one of them, and the tool call above all: without it the transcript keeps the sentence
    // the Bot wrote and loses the browsing that produced it.
    expect(messages).toHaveLength(4);
    expect(unreadable).toBe(0);
  });

  test("the tool call comes back in the shape every renderer reads", () => {
    const { messages } = readableTurns([storedToolCall]);
    expect(messages[0]).toMatchObject({
      role: "assistant",
      toolCalls: [
        {
          id: "call_maB4q3",
          type: "function",
          function: {
            name: "computer_navigate",
            arguments: '{"url":"https://news.ycombinator.com"}',
          },
        },
      ],
    });
  });

  test("a call already in AG-UI's shape is left alone", () => {
    const already = {
      id: "x",
      role: "assistant",
      toolCalls: [
        {
          id: "c1",
          type: "function",
          function: { name: "computer_click", arguments: "{}" },
        },
      ],
    };
    const { messages, unreadable } = readableTurns([already]);
    expect(unreadable).toBe(0);
    expect(messages[0]).toEqual(already as never);
  });

  test("a turn that is genuinely malformed is still refused", () => {
    /*
     * The guard is not being removed, only taught a second spelling. A tool call with neither shape
     * is something no renderer can draw, and letting it through is how one bad turn used to take a
     * whole conversation down.
     */
    const nonsense = { id: "y", role: "assistant", toolCalls: [{ id: "c2" }] };
    const { messages, unreadable } = readableTurns([nonsense]);
    expect(messages).toHaveLength(0);
    expect(unreadable).toBe(1);
  });

  test("a mixed array is refused rather than half-translated", () => {
    // Guessing at half of it would be this file inventing history rather than reading it.
    const mixed = {
      id: "z",
      role: "assistant",
      toolCalls: [
        { id: "a", name: "one", args: "{}" },
        {
          id: "b",
          type: "function",
          function: { name: "two", arguments: "{}" },
        },
      ],
    };
    expect(readableTurns([mixed]).unreadable).toBe(1);
  });

  test("everything else passes through untouched", () => {
    const { messages, unreadable } = readableTurns([userTurn, answer]);
    expect(unreadable).toBe(0);
    expect(messages[0]).toEqual(userTurn as never);
  });
});

/**
 * The cases the rewrite dropped, plus the one it never had.
 *
 * A reader that translates between two dialects is exactly where a quiet data-loss bug lives, and
 * these are the shapes a real thread contains: arguments the store kept as an object, content that
 * is a list of parts rather than a string, a turn with no content at all, and an order that has to
 * survive the trip because a conversation read out of sequence is not the conversation.
 */
describe("shapes a real thread contains", () => {
  test("arguments the store kept as an object become a string", () => {
    const [turn] = readableTurns([
      {
        id: "m1",
        role: "assistant",
        toolCalls: [
          { id: "c1", name: "computer_navigate", args: { url: "https://x" } },
        ],
      },
    ]).messages as Array<Record<string, unknown>>;

    const call = (turn.toolCalls as Array<Record<string, unknown>>)[0];
    const fn = call.function as Record<string, unknown>;
    /*
     * AG-UI types this as a string. Passing the object through produced a call that looked
     * translated and still failed validation, so the turn was dropped anyway: this function's own
     * bug, one layer down.
     */
    expect(typeof fn.arguments).toBe("string");
    expect(JSON.parse(fn.arguments as string)).toEqual({ url: "https://x" });
  });

  test("a string of arguments is passed through exactly", () => {
    const [turn] = readableTurns([
      {
        id: "m1",
        role: "assistant",
        toolCalls: [{ id: "c1", name: "t", args: '{"url": "https://x"}' }],
      },
    ]).messages as Array<Record<string, unknown>>;

    const call = (turn.toolCalls as Array<Record<string, unknown>>)[0];
    // Down to the whitespace: it may be a fragment of a stream that was never valid JSON, and
    // re-encoding it would change what the model actually said.
    expect((call.function as Record<string, unknown>).arguments).toBe(
      '{"url": "https://x"}',
    );
  });

  /*
   * A call with no arguments at all. Not `args` missing entirely, which the dialect check refuses on
   * purpose so that it never rewrites something that was not a stored call in the first place.
   */
  test("a call with empty arguments becomes something a reader can parse", () => {
    const [turn] = readableTurns([
      {
        id: "m1",
        role: "assistant",
        toolCalls: [{ id: "c1", name: "t", args: null }],
      },
    ]).messages as Array<Record<string, unknown>>;

    const call = (turn.toolCalls as Array<Record<string, unknown>>)[0];
    expect((call.function as Record<string, unknown>).arguments).toBe("{}");
  });

  /*
   * A turn that called a tool and said nothing alongside it is written exactly this way, and it was
   * being dropped: the same loss the tool-call dialect caused, arriving by a different route. The
   * schema makes an assistant's content optional and does not allow null, so the two say the same
   * thing and only one parsed.
   */
  test("an assistant turn that said nothing while it worked survives", () => {
    const { messages, unreadable } = readableTurns([
      {
        id: "m1",
        role: "assistant",
        content: null,
        toolCalls: [{ id: "c1", name: "computer_navigate", args: "{}" }],
      },
    ]);

    expect(messages).toHaveLength(1);
    expect(unreadable).toBe(0);
  });

  /*
   * And a person's turn is not the same case. Content is required there, so `null` is not a message
   * somebody sent: it used to reach a projection and draw as a blank line. Refused and counted, so
   * the surface can say so, which is the decision #207 made and this does not disturb.
   */
  test("a person's turn with no content is still refused and counted", () => {
    const { messages, unreadable } = readableTurns([
      { id: "m1", role: "user", content: null },
    ]);

    expect(messages).toEqual([]);
    expect(unreadable).toBe(1);
  });

  test("content that is a list of parts survives", () => {
    const content = [{ type: "text", text: "What is in this?" }];

    const { messages, unreadable } = readableTurns([
      { id: "m1", role: "user", content },
    ]);

    expect(messages).toHaveLength(1);
    expect(unreadable).toBe(0);
  });

  test("the order of the conversation is the order it came in", () => {
    const read = readableTurns([
      { id: "m1", role: "user", content: "one" },
      {
        id: "m2",
        role: "assistant",
        toolCalls: [
          { id: "c1", name: "computer_navigate", args: { url: "u" } },
        ],
      },
      { id: "m3", role: "assistant", content: "three" },
    ]).messages as Array<Record<string, unknown>>;

    expect(read.map((m) => m.role)).toEqual(["user", "assistant", "assistant"]);
    expect(read[0]?.content).toBe("one");
    expect(read[2]?.content).toBe("three");
  });
});

describe("thread history retrieval outcomes", () => {
  type FetchHandler = (
    ...args: Parameters<typeof globalThis.fetch>
  ) => ReturnType<typeof globalThis.fetch>;

  const withFetch = async (handler: FetchHandler, run: () => Promise<void>) => {
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(handler, {
      preconnect: original.preconnect,
    });
    try {
      await run();
    } finally {
      globalThis.fetch = original;
    }
  };

  test("HTTP failures are unavailable history, not valid empty history", async () => {
    await withFetch(
      async () => new Response("broken", { status: 500 }),
      async () => {
        const read = await readThreadMessages("thread-1", "agent-1");

        expect(read).toEqual({
          messages: [],
          unreadable: 0,
          availability: "unavailable",
        });
      },
    );
  });

  test("network failures are unavailable history, not valid empty history", async () => {
    await withFetch(
      async () => {
        throw new TypeError("network down");
      },
      async () => {
        const read = await readThreadMessages("thread-1", "agent-1");

        expect(read).toEqual({
          messages: [],
          unreadable: 0,
          availability: "unavailable",
        });
      },
    );
  });

  test.each([
    { name: "missing messages field", body: {} },
    { name: "non-array messages field", body: { messages: { id: "m1" } } },
  ])("a 200 response with $name is unavailable history", async ({ body }) => {
    await withFetch(
      async () => Response.json(body),
      async () => {
        const read = await readThreadMessages("thread-1", "agent-1");

        expect(read).toEqual({
          messages: [],
          unreadable: 0,
          availability: "unavailable",
        });
      },
    );
  });

  test.each([
    {
      name: "headers",
      handler: ({ signal }: { signal?: AbortSignal }) =>
        new Promise<Response>((resolve) => {
          signal?.addEventListener("abort", () =>
            resolve(new Response("aborted", { status: 499 })),
          );
        }),
    },
    {
      name: "body",
      handler: ({ signal }: { signal?: AbortSignal }) =>
        Promise.resolve(
          new Response(
            new ReadableStream({
              start(controller) {
                signal?.addEventListener("abort", () => controller.close());
              },
            }),
            { headers: { "content-type": "application/json" } },
          ),
        ),
    },
  ])(
    "a stalled $name read aborts and returns unavailable history",
    async ({ handler }) => {
      let capturedSignal: AbortSignal | undefined;
      await withFetch(
        (_input, init) => {
          capturedSignal = init?.signal ?? undefined;
          return handler({ signal: capturedSignal });
        },
        async () => {
          const read = await readThreadMessages("thread-1", "agent-1", {
            deadlineMs: 20,
          });

          expect(capturedSignal?.aborted).toBe(true);
          expect(read).toEqual({
            messages: [],
            unreadable: 0,
            availability: "unavailable",
          });
        },
      );
    },
  );

  /*
   * A long conversation's history takes the store seconds to build. Asked for again while it was on
   * its way, it was built again from the start, once for every ask, and each ask was cut off at its
   * deadline before it could answer.
   */
  test("a shared read is one request for everyone who asks while it is on its way, and outlasts a caller who stops waiting", async () => {
    let requests = 0;
    // The requests waiting on the store, and the test waiting for one to arrive: the store answers
    // a request once it has arrived, whenever that is, not after a guess at how long it takes.
    const answers: (() => void)[] = [];
    const waiting: ((answer: () => void) => void)[] = [];
    const arrived = () =>
      new Promise<() => void>((resolve) => {
        const answer = answers.shift();
        if (answer) resolve(answer);
        else waiting.push(resolve);
      });
    // One open conversation's reads.
    const share = readShare();
    await withFetch(
      async () => {
        requests += 1;
        await new Promise<void>((resolve) => {
          const take = waiting.shift();
          if (take) take(resolve);
          else answers.push(resolve);
        });
        return Response.json({
          messages: [{ id: `m${requests}`, role: "user", content: "hi" }],
        });
      },
      async () => {
        const first = await readThreadMessages("long-thread", "agent-1", {
          share,
          deadlineMs: 20,
        });
        expect(first.availability).toBe("unavailable");

        const second = readThreadMessages("long-thread", "agent-1", {
          share,
          deadlineMs: 5_000,
        });
        (await arrived())();
        const read = await second;
        expect(read.availability).toBe("ready");
        expect(read.messages.map((message) => message.id)).toEqual(["m1"]);
        expect(requests).toBe(1);

        // Once it has answered, the next read asks again: what it found is not kept.
        const third = readThreadMessages("long-thread", "agent-1", {
          share,
          deadlineMs: 5_000,
        });
        (await arrived())();
        expect((await third).messages.map((message) => message.id)).toEqual([
          "m2",
        ]);
        expect(requests).toBe(2);
      },
    );
  });

  test("a readable empty response remains a valid empty history", async () => {
    await withFetch(
      async () =>
        Response.json({
          messages: [],
        }),
      async () => {
        const read = await readThreadMessages("thread-1", "agent-1");

        expect(read).toEqual({
          messages: [],
          unreadable: 0,
          availability: "ready",
        });
      },
    );
  });

  test("unreadable stored turns are still a ready retrieval with holes", () => {
    expect(readableTurns([{ id: "m1", role: "user", content: null }])).toEqual({
      messages: [],
      unreadable: 1,
      availability: "ready",
    });
  });
});

/**
 * Reading only what is new. A conversation opened again already has its history up to some message
 * (`kept-transcripts.ts`), so the read asks for what comes after it (`after=`), from the start of the
 * newest turn, which may still have been changing. A server that found that message sends only what
 * follows; one that did not, or one that does not know `after`, sends everything, as before.
 */
describe("reading only what is new", () => {
  const known: Message[] = [
    { id: "u1", role: "user", content: "first" },
    { id: "a1", role: "assistant", content: "first answer" },
    { id: "u2", role: "user", content: "second" },
    { id: "a2", role: "assistant", content: "second answer, part" },
  ];

  const answering = async (
    body: unknown,
    run: (asked: URL[]) => Promise<void>,
  ) => {
    const asked: URL[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (input: Parameters<typeof fetch>[0]) => {
        asked.push(
          new URL(
            typeof input === "string"
              ? input
              : input instanceof URL
                ? input.href
                : input.url,
            "http://localhost",
          ),
        );
        return Response.json(body);
      },
      { preconnect: original.preconnect },
    );
    try {
      await run(asked);
    } finally {
      globalThis.fetch = original;
    }
  };

  test("the anchor is the message before the newest turn, and what comes before it is kept", () => {
    expect(historyAnchor(known)).toEqual({
      messageId: "a1",
      before: known.slice(0, 2),
    });
  });

  test("no anchor for a conversation whose newest turn is its first", () => {
    expect(historyAnchor(known.slice(0, 2))).toBeNull();
    expect(historyAnchor([])).toBeNull();
  });

  test("asks for what comes after the anchor, and puts what it kept in front of it", async () => {
    await answering(
      {
        messages: [
          { id: "u2", role: "user", content: "second" },
          { id: "a2", role: "assistant", content: "second answer, whole" },
          { id: "u3", role: "user", content: "third" },
        ],
        after: { messageId: "a1", found: true },
      },
      async (asked) => {
        const read = await readThreadMessages("thread-1", "agent-1", { known });

        expect(asked[0]?.searchParams.get("after")).toBe("a1");
        expect(read.availability).toBe("ready");
        expect(read.messages.map((message) => message.id)).toEqual([
          "u1",
          "a1",
          "u2",
          "a2",
          "u3",
        ]);
        // The newest turn is the server's, not the copy kept while it was still being written.
        expect(read.messages[3]?.content).toBe("second answer, whole");
      },
    );
  });

  test("a server that did not find the anchor sends everything, and everything is what is read", async () => {
    await answering(
      {
        messages: [{ id: "x1", role: "user", content: "all of it" }],
        after: { messageId: "a1", found: false },
      },
      async () => {
        const read = await readThreadMessages("thread-1", "agent-1", { known });

        expect(read.messages.map((message) => message.id)).toEqual(["x1"]);
      },
    );
  });

  test("a server that does not know `after` sends everything, and everything is what is read", async () => {
    await answering(
      { messages: [{ id: "x1", role: "user", content: "all of it" }] },
      async () => {
        const read = await readThreadMessages("thread-1", "agent-1", { known });

        expect(read.messages.map((message) => message.id)).toEqual(["x1"]);
      },
    );
  });

  test("a found answer about another message is not trusted", async () => {
    await answering(
      {
        messages: [{ id: "x1", role: "user", content: "all of it" }],
        after: { messageId: "something-else", found: true },
      },
      async () => {
        const read = await readThreadMessages("thread-1", "agent-1", { known });

        expect(read.messages.map((message) => message.id)).toEqual(["x1"]);
      },
    );
  });

  test("what is known with an unreadable message in it is read again whole", async () => {
    await answering({ messages: [] }, async (asked) => {
      await readThreadMessages("thread-1", "agent-1", {
        known,
        knownUnreadable: 1,
      });

      expect(asked[0]?.searchParams.has("after")).toBe(false);
    });
  });

  test("what is known with nothing unreadable in it asks after the anchor", async () => {
    await answering({ messages: [] }, async (asked) => {
      await readThreadMessages("thread-1", "agent-1", {
        known,
        knownUnreadable: 0,
      });

      expect(asked[0]?.searchParams.get("after")).toBe("a1");
    });
  });

  test("without what is known, nothing is asked after", async () => {
    await answering({ messages: [] }, async (asked) => {
      await readThreadMessages("thread-1", "agent-1");

      expect(asked[0]?.searchParams.has("after")).toBe(false);
    });
  });
});

/**
 * A long conversation read a page at a time. The store pages as Intelligence does (`storedPage`):
 * the newest `limit`, those `before` a message, and what it says of the page.
 */
describe("a long conversation, a page at a time", () => {
  const stored = Array.from({ length: 350 }, (_, index) => ({
    id: `m${index}`,
    role: index % 2 === 0 ? "user" : "assistant",
    content: `Message ${index}`,
  }));

  const pagedStore = async (
    run: (asked: URLSearchParams[]) => Promise<void>,
  ) => {
    const asked: URLSearchParams[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (input: Parameters<typeof fetch>[0]) => {
        const url = new URL(String(input), "http://localhost");
        asked.push(url.searchParams);
        return Response.json(storedPage(stored, url.searchParams));
      },
      { preconnect: original.preconnect },
    );
    try {
      await run(asked);
    } finally {
      globalThis.fetch = original;
    }
  };

  test("the opening read asks for the newest page and says where the older messages begin", async () => {
    await pagedStore(async (asked) => {
      const read = await readThreadMessages("thread-1", "agent-1", {
        pageSize: 100,
      });

      expect(asked[0]?.get("limit")).toBe("100");
      expect(read.messages.map((message) => message.id)).toEqual(
        stored.slice(250).map((message) => message.id),
      );
      expect(read.olderThan).toBe("m250");
    });
  });

  test("each older page is read before the oldest held, until the first message", async () => {
    await pagedStore(async (asked) => {
      let held = (
        await readThreadMessages("thread-1", "agent-1", { pageSize: 100 })
      ).messages;
      let before: string | undefined = "m250";
      while (before !== undefined) {
        const page = await readOlderThreadMessages(
          "thread-1",
          "agent-1",
          before,
        );
        expect(page.outcome).toBe("read");
        if (page.outcome !== "read") return;
        held = withOlderPage(held, page.messages);
        before = page.olderThan;
      }

      expect(held.map((message) => message.id)).toEqual(
        stored.map((message) => message.id),
      );
      expect(asked.slice(1).map((params) => params.get("before"))).toEqual([
        "m250",
        "m150",
        "m50",
      ]);
    });
  });

  test("a message the store no longer holds is said so, not read as an older page", async () => {
    await pagedStore(async () => {
      expect(
        await readOlderThreadMessages("thread-1", "agent-1", "gone"),
      ).toEqual({ outcome: "not-found" });
    });
  });

  test("a store that doesn't page answers everything, which is the whole conversation", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async () => Response.json({ messages: stored }),
      { preconnect: original.preconnect },
    );
    try {
      const read = await readThreadMessages("thread-1", "agent-1", {
        pageSize: 100,
      });
      expect(read.messages).toHaveLength(350);
      expect(read.olderThan).toBeUndefined();
      // And an older page it can't read is not found, never its newest page again.
      expect(
        await readOlderThreadMessages("thread-1", "agent-1", "m250"),
      ).toEqual({ outcome: "not-found" });
    } finally {
      globalThis.fetch = original;
    }
  });

  test("a join that held only the start of its replay is let go where the newest page doesn't meet it", () => {
    const replay = stored.slice(0, 40) as Message[];
    const page = stored.slice(250) as Message[];
    const merged = [...replay, ...page];
    expect(meetingNewestPage(merged, replay, page).map((m) => m.id)).toEqual(
      page.map((message) => message.id),
    );
    // A replay that reaches the page is one stretch, and stays.
    const reaching = stored.slice(200) as Message[];
    expect(meetingNewestPage(reaching, reaching, page)).toBe(reaching);
  });
});
