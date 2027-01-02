import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import type { Attachment } from "@copilotkit/react-core/v2";
import {
  APPLE_MOBILE_FILE_PICKER_ACCEPT,
  attachmentsConfigFor,
  filePickerAccept,
  HeldFilesFailed,
  refusedHeldAttachments,
  UploadRefused,
  uploadHeldFiles,
  uploadToChannel,
} from "@/components/channels/composer/attachments";
import { authKeys } from "@/lib/auth/queries";
import {
  DEFAULT_ATTACHMENT_LIMITS,
  MAX_IMAGE_BYTES,
} from "@/lib/channels/attachments";
import { PARTS_ABOVE_BYTES } from "@/lib/channels/upload";
import { ClientError } from "@/lib/client";
import { attachmentLimitsQueryOptions } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { problemBody } from "./conversations-api";
import { SIGNED_IN } from "./signed-in";

/**
 * `uploadToChannel` is the SDK's `onUpload`, called with a raw `File`; `attachmentsConfigFor`
 * assembles the whole `AttachmentsConfig` around it. Both are exercised here against a stubbed
 * `global.fetch` rather than a real server, matching `agent-roster-error.test.tsx`'s pattern for
 * the one other file in this app that stubs `fetch` directly.
 */

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      // A refusal is a problem document; an upload taken is plain JSON.
      "content-type":
        status >= 400 ? "application/problem+json" : "application/json",
    },
  });
}

function file(name: string, mimeType: string): File {
  return new File(["stub bytes"], name, { type: mimeType });
}

describe("uploadToChannel", () => {
  let requests: { path: string; init: RequestInit }[];

  beforeEach(() => {
    requests = [];
  });

  test("a successful upload returns a url source pointing at our endpoint, with metadata", async () => {
    global.fetch = (async (path: string, init: RequestInit) => {
      requests.push({ path, init });
      return jsonResponse(
        {
          id: "att_1",
          name: "receipt.png",
          mimeType: "image/png",
          sizeBytes: 10,
        },
        201,
      );
    }) as typeof fetch;

    const result = await uploadToChannel(
      "chan_1",
      "group_1",
    )(file("receipt.png", "image/png"));

    expect(requests).toHaveLength(1);
    const [sent] = requests;
    const body = sent?.init.body;

    expect(sent?.path).toBe(
      "/api/v2/organizations/default/conversations/chan_1/attachments",
    );
    expect(sent?.init.method).toBe("POST");
    // One key for this upload, so a retry of it is recognised as the same upload.
    expect(new Headers(sent?.init.headers).get("Idempotency-Key")).toBeTruthy();
    expect(sent?.init.credentials).toBe("include");
    expect(body).toBeInstanceOf(FormData);
    expect((body as FormData).get("file")).toBeInstanceOf(File);
    // The composer's own upload group rides with every upload, which is what makes the server's
    // per-message cap count the same rows this composer can see. It arrived here as `undefined`
    // for as long as these tests called `uploadToChannel` with the arity it had before the group
    // existed, so the field went out as the string "undefined" and nothing said so.
    expect((body as FormData).get("uploadGroup")).toBe("group_1");

    expect(result).toEqual({
      type: "url",
      value: "/api/attachments/att_1",
      mimeType: "image/png",
      metadata: { attachmentId: "att_1", filename: "receipt.png" },
    });
  });

  test("a 415 refusal throws the server's reason, not a generic string", async () => {
    global.fetch = (async () =>
      jsonResponse(
        problemBody(
          415,
          "'icon.svg' can't be attached. SVG files aren't accepted.",
        ),
        415,
      )) as unknown as typeof fetch;

    await expect(
      uploadToChannel("chan_1", "group_1")(file("icon.svg", "image/svg+xml")),
    ).rejects.toThrow(/SVG/);
  });

  // A refusal (a 4xx that isn't worth asking again): a 5xx is now sent again by itself.
  test("a non-JSON error body throws a named fallback, not a JSON parse error", async () => {
    global.fetch = (async () =>
      new Response("Bad Request", {
        status: 400,
        headers: { "content-type": "text/plain" },
      })) as unknown as typeof fetch;

    await expect(
      uploadToChannel("chan_1", "group_1")(file("receipt.png", "image/png")),
    ).rejects.toThrow(/receipt\.png/);
    await expect(
      uploadToChannel("chan_1", "group_1")(file("receipt.png", "image/png")),
    ).rejects.not.toThrow(/JSON/);
  });

  test("a JSON error body with no `detail` throws the named fallback, not an empty message", async () => {
    global.fetch = (async () =>
      jsonResponse({}, 400)) as unknown as typeof fetch;

    await expect(
      uploadToChannel("chan_1", "group_1")(file("receipt.png", "image/png")),
    ).rejects.toThrow("'receipt.png' couldn't be uploaded. Try again.");
  });

  test("a refusal whose `detail` is empty throws the named fallback, not an empty refusal", async () => {
    // `??` only steps in for `null` and `undefined`, so a sentence of `""` was preferred over the
    // fallback and reached the strip as a file refused with no reason beside it at all.
    global.fetch = (async () =>
      jsonResponse(
        { ...problemBody(415, "x"), detail: "   " },
        415,
      )) as unknown as typeof fetch;

    await expect(
      uploadToChannel("chan_1", "group_1")(file("receipt.png", "image/png")),
    ).rejects.toThrow("'receipt.png' couldn't be uploaded. Try again.");
  });

  test("a refusal whose `detail` is not a string throws the named fallback", async () => {
    global.fetch = (async () =>
      jsonResponse(
        { ...problemBody(415, "x"), detail: 415 },
        415,
      )) as unknown as typeof fetch;

    await expect(
      uploadToChannel("chan_1", "group_1")(file("receipt.png", "image/png")),
    ).rejects.toThrow("'receipt.png' couldn't be uploaded. Try again.");
  });

  /**
   * THE SUCCESS BODY WAS THE ONE ANSWER NOBODY CHECKED.
   *
   * The failure path directly above it has been careful since `2f1d68b` — parse, fall back, never
   * show a parse error as a refusal. The success path went straight to `as UploadedAttachment` and
   * trusted whatever came back, so the two halves of the same response were held to opposite
   * standards. A 200 from a proxy, or any handler that answers before the JSON is written, lands
   * here.
   */
  test("a 2xx body that is not JSON throws the named fallback, not a parse error", async () => {
    global.fetch = (async () =>
      new Response("<html>OK</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      })) as unknown as typeof fetch;

    const upload = uploadToChannel("chan_1", "group_1");
    await expect(upload(file("receipt.png", "image/png"))).rejects.toThrow(
      "'receipt.png' couldn't be uploaded. Try again.",
    );
    await expect(upload(file("receipt.png", "image/png"))).rejects.not.toThrow(
      /JSON/,
    );
  });

  test("a 2xx body with no id is refused rather than made into a chip pointing at nothing", async () => {
    // Unchecked, `attachmentUrl(uploaded.id)` produced "/api/attachments/undefined": a tile on the
    // strip, a Send button that unlocks, and a message that carries a link to no attachment.
    global.fetch = (async () =>
      jsonResponse(
        { name: "receipt.png", mimeType: "image/png" },
        201,
      )) as unknown as typeof fetch;

    await expect(
      uploadToChannel("chan_1", "group_1")(file("receipt.png", "image/png")),
    ).rejects.toThrow("'receipt.png' couldn't be uploaded. Try again.");
  });
});

/**
 * A FAILURE THAT MAY PASS IS SENT AGAIN BY ITSELF, AND ONLY ONE THAT NEVER DOES REACHES THE PERSON.
 *
 * The upload is tried again as Google's and AWS's storage clients try one (8 tries, about 1s
 * doubling to 30s apart, with jitter), so the timers are the test's to run. What it proves: a server
 * that broke once costs the person nothing, a refusal is never asked again, and a file that never
 * got through is refused in words that don't promise another try will work.
 */
describe("uploadToChannel tries again by itself", () => {
  /** Run the retries' waits as they come, until the upload settles. */
  async function settle<T>(pending: Promise<T>): Promise<T> {
    let done = false;
    const watched = pending.finally(() => {
      done = true;
    });
    watched.catch(() => undefined);
    while (!done) {
      await new Promise((resolve) => setImmediate(resolve));
      jest.advanceTimersByTime(60_000);
    }
    return watched;
  }

  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test("a server that failed once is asked again with the same key, and the file arrives", async () => {
    const keys: (string | null)[] = [];
    global.fetch = (async (_path: string, init: RequestInit) => {
      keys.push(new Headers(init.headers).get("Idempotency-Key"));
      return keys.length === 1
        ? jsonResponse(problemBody(503, "OpenBot is busy."), 503)
        : jsonResponse(
            {
              id: "att_1",
              name: "receipt.png",
              mimeType: "image/png",
              sizeBytes: 10,
            },
            201,
          );
    }) as typeof fetch;

    const result = await settle(
      uploadToChannel("chan_1", "group_1")(file("receipt.png", "image/png")),
    );

    expect(result.value).toBe("/api/attachments/att_1");
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0] as string);
  });

  test("a refusal is not asked again", async () => {
    let asked = 0;
    global.fetch = (async () => {
      asked += 1;
      return jsonResponse(
        problemBody(
          415,
          "'icon.svg' can't be attached. SVG files aren't accepted.",
        ),
        415,
      );
    }) as unknown as typeof fetch;

    await expect(
      settle(
        uploadToChannel("chan_1", "group_1")(file("icon.svg", "image/svg+xml")),
      ),
    ).rejects.toThrow(/SVG/);
    expect(asked).toBe(1);
  });

  test("a file that never got through is refused after 8 tries, without asking to try again", async () => {
    let asked = 0;
    global.fetch = (async () => {
      asked += 1;
      return new Response("<html>A timeout occurred</html>", {
        status: 524,
        headers: { "content-type": "text/html" },
      });
    }) as unknown as typeof fetch;

    await expect(
      settle(
        uploadToChannel("chan_1", "group_1")(file("receipt.png", "image/png")),
      ),
    ).rejects.toThrow(
      "'receipt.png' couldn't be uploaded. Check your connection, then attach it again.",
    );
    expect(asked).toBe(8);
  });

  /*
   * A held file that never got through stays on the draft given back (`uploadHeldFiles`), so the
   * sentence asks for another Send, not for the file to be attached again: attached again, it went
   * up twice.
   */
  test("a held file that never got through asks for another Send, not to be attached again", async () => {
    global.fetch = (async () =>
      new Response("<html>A timeout occurred</html>", {
        status: 524,
        headers: { "content-type": "text/html" },
      })) as unknown as typeof fetch;
    const notes = file("notes.txt", "text/plain");

    const failure = await settle(
      uploadHeldFiles("chan_1", [
        {
          id: "chip-notes",
          type: "document",
          source: { type: "url", value: "blob:notes" },
          filename: "notes.txt",
          status: "ready",
          metadata: { heldFile: notes, filename: "notes.txt" },
        } as unknown as Attachment,
      ]),
    ).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(HeldFilesFailed);
    expect((failure as Error).message).toBe(
      "'notes.txt' couldn't be uploaded. Check your connection, then send it again.",
    );
    expect(refusedHeldAttachments(failure).size).toBe(0);
  });
});

/**
 * ONLY THE SERVER'S OWN REFUSAL OF THE FILE IS `UploadRefused`, AND ONLY THAT TAKES A HELD FILE OFF
 * THE DRAFT (`uploadHeldFiles`).
 *
 * The server refuses a file itself in a sentence of its own, under a code naming its size (413
 * `PAYLOAD_TOO_LARGE` sent in one request, 422 `ATTACHMENT_TOO_LARGE` sent in parts) or its kind or
 * contents (415 `UNSUPPORTED_MEDIA_TYPE`). Anything else under 500 is about the person or the
 * request, not the file: a proxy's 413 page with no sentence, a session that lapsed (401), a
 * conversation the person left (403), the per-message cap (409). Each of those was read as the
 * file's refusal, and the file was dropped from the draft given back, while the words beside it said
 * "Try again".
 */
describe("which failures are the file's own refusal", () => {
  const refusals = async (response: () => Response) => {
    global.fetch = (async () => response()) as unknown as typeof fetch;
    return uploadToChannel(
      "chan_1",
      "group_1",
    )(file("notes.txt", "text/plain")).catch((error: unknown) => error);
  };

  test("the server's 413 and 415 sentences are the file's refusal, with the answer as their cause", async () => {
    for (const status of [413, 415]) {
      const error = await refusals(() =>
        jsonResponse(
          problemBody(status, `'notes.txt' refused ${status}.`),
          status,
        ),
      );
      expect(error).toBeInstanceOf(UploadRefused);
      expect((error as Error).message).toBe(`'notes.txt' refused ${status}.`);
      expect((error as Error).cause).toBeInstanceOf(ClientError);
    }
  });

  test("a proxy's 413 page, with no sentence of the server's, is not the file's refusal", async () => {
    const error = await refusals(
      () =>
        new Response("<html>413 Request Entity Too Large</html>", {
          status: 413,
          headers: { "content-type": "text/html" },
        }),
    );
    expect(error).not.toBeInstanceOf(UploadRefused);
    expect((error as Error).message).toBe(
      "'notes.txt' couldn't be uploaded. Try again.",
    );
    expect((error as Error).cause).toBeInstanceOf(ClientError);
  });

  test("a refusal of the person or the request is said in the server's words, and is not the file's", async () => {
    for (const [status, said] of [
      [401, "Sign in again."],
      [403, "You're not in this conversation."],
      [404, "No such conversation."],
      [
        409,
        "You can attach 8 files to a message, and 8 are already waiting to send.",
      ],
      [400, "Part 2 of 'notes.txt' is 10 bytes, not 4."],
    ] as const) {
      const error = await refusals(() =>
        jsonResponse(problemBody(status, said), status),
      );
      expect(error).not.toBeInstanceOf(UploadRefused);
      expect((error as Error).message).toBe(said);
      expect((error as Error).cause).toBeInstanceOf(ClientError);
    }
  });

  test("a held file that failed any way but the server refusing it stays on the draft", async () => {
    const held = (name: string) =>
      ({
        id: `chip-${name}`,
        type: "document",
        source: { type: "url", value: `blob:${name}` },
        filename: name,
        status: "ready",
        metadata: { heldFile: file(name, "text/plain"), filename: name },
      }) as unknown as Attachment;
    global.fetch = (async (_path: string, init: RequestInit) => {
      const sent = (init.body as FormData).get("file") as File;
      if (sent.name === "big.txt")
        return jsonResponse(
          problemBody(
            413,
            "'big.txt' is larger than the 1MB limit for text files.",
          ),
          413,
        );
      return new Response("<html>Unauthorized</html>", {
        status: 401,
        headers: { "content-type": "text/html" },
      });
    }) as unknown as typeof fetch;

    const failure = await uploadHeldFiles("chan_1", [
      held("big.txt"),
      held("notes.txt"),
    ]).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(HeldFilesFailed);
    expect([...refusedHeldAttachments(failure)]).toEqual(["chip-big.txt"]);
  });

  /*
   * A file over one part goes in parts where the deployment offers them, and that route refuses a
   * file for its size with 422 `ATTACHMENT_TOO_LARGE` (when it is started, against the largest
   * limit; when it is put together, against its kind's limit or once it is unpacked), not 413. Read
   * by its status, that refusal was not the file's: the file stayed on the draft given back and every
   * Send was refused again for it.
   */
  describe("a file sent in parts", () => {
    const limitsKey = attachmentLimitsQueryOptions().queryKey;
    const originalXhr = globalThis.XMLHttpRequest;
    beforeEach(() => {
      queryClient.setQueryData(limitsKey, {
        limits: DEFAULT_ATTACHMENT_LIMITS,
        readsWhole: false,
        inParts: true,
      });
      // A part goes by XMLHttpRequest, for its progress; every one of them is taken here.
      globalThis.XMLHttpRequest = class {
        status = 200;
        statusText = "OK";
        response = new Blob([JSON.stringify({ partNumber: 1, sizeBytes: 1 })]);
        upload: { onprogress?: unknown } = {};
        onload?: () => void;
        open() {}
        setRequestHeader() {}
        getAllResponseHeaders() {
          return "content-type: application/json";
        }
        send() {
          queueMicrotask(() => this.onload?.());
        }
      } as unknown as typeof XMLHttpRequest;
    });
    afterEach(() => {
      queryClient.removeQueries({ queryKey: limitsKey });
      globalThis.XMLHttpRequest = originalXhr;
    });

    const large = (name: string) =>
      new File([new Uint8Array(PARTS_ABOVE_BYTES + 1)], name, {
        type: "application/pdf",
      });
    const heldLarge = (name: string) =>
      ({
        id: `chip-${name}`,
        type: "document",
        source: { type: "url", value: `blob:${name}` },
        filename: name,
        status: "ready",
        metadata: { heldFile: large(name), filename: name },
      }) as unknown as Attachment;
    /** The routes of an upload in parts, with `refuse` answering the step it names. */
    const partedServer = (refuse: {
      at: "start" | "complete";
      response: () => Response;
    }) =>
      (async (path: string, init: RequestInit) => {
        if (path.endsWith("/attachment-uploads"))
          return refuse.at === "start"
            ? refuse.response()
            : jsonResponse(
                {
                  id: "upl_1",
                  partBytes: PARTS_ABOVE_BYTES,
                  partCount: 2,
                  expiresAt: "2026-12-29T00:00:00.000Z",
                },
                201,
              );
        if (path.endsWith("/complete")) return refuse.response();
        if (init.method === "DELETE")
          return new Response(null, { status: 204 });
        throw new Error(`unexpected request ${init.method} ${path}`);
      }) as unknown as typeof fetch;

    for (const move of ["organization", "account"] as const)
      test(`a change of ${move} after the upload starts sends no further parts or finish in the new ${move}`, async () => {
        queryClient.setQueryData(authKeys.currentUser(), SIGNED_IN);
        const calls: string[] = [];
        const parts: string[] = [];
        const xhr = globalThis.XMLHttpRequest.prototype;
        xhr.open = (_method: string, url: string | URL) =>
          parts.push(String(url));
        global.fetch = (async (url: string, init: RequestInit) => {
          calls.push(`${init.method} ${url}`);
          if (url.endsWith("/attachment-uploads")) {
            if (move === "organization") setCurrentOrganization("west");
            else
              queryClient.setQueryData(authKeys.currentUser(), {
                ...SIGNED_IN,
                id: "person-ben",
              });
            return jsonResponse(
              {
                id: "upl_1",
                partCount: 2,
                partBytes: PARTS_ABOVE_BYTES,
                expiresAt: new Date(Date.now() + 86400000).toISOString(),
              },
              201,
            );
          }
          if (init.method === "DELETE")
            return new Response(null, { status: 204 });
          return jsonResponse(
            {
              id: "att_1",
              name: "survey.pdf",
              mimeType: "application/pdf",
              sizeBytes: PARTS_ABOVE_BYTES + 1,
            },
            201,
          );
        }) as unknown as typeof fetch;
        try {
          const outcome = await uploadHeldFiles("chan_1", [
            heldLarge("survey.pdf"),
          ]).then(
            () => "sent",
            () => "stopped",
          );
          expect(
            [...calls, ...parts].filter((url) =>
              url.includes("/organizations/west/"),
            ),
          ).toEqual([]);
          expect(parts).toEqual([]);
          expect(calls).toHaveLength(1);
          expect(calls[0]).toContain(
            "/organizations/default/conversations/chan_1/attachment-uploads",
          );
          expect(outcome).toBe("stopped");
        } finally {
          setCurrentOrganization("default");
        }
      });
    for (const at of ["start", "complete"] as const)
      test(`its refusal for size when it is ${at === "start" ? "started" : "put together"} (422 ATTACHMENT_TOO_LARGE) takes it off the draft`, async () => {
        const said =
          "'survey.pdf' is larger than the 8MB limit for PDF documents.";
        global.fetch = partedServer({
          at,
          response: () =>
            jsonResponse(problemBody(422, said, "ATTACHMENT_TOO_LARGE"), 422),
        });

        const failure = await uploadHeldFiles("chan_1", [
          heldLarge("survey.pdf"),
        ]).catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(HeldFilesFailed);
        expect((failure as Error).message).toBe(said);
        expect([...refusedHeldAttachments(failure)]).toEqual([
          "chip-survey.pdf",
        ]);
      });

    test("a 422 the server names as anything but the file's size keeps the file", async () => {
      global.fetch = partedServer({
        at: "complete",
        response: () =>
          jsonResponse(
            problemBody(422, "That isn't allowed here.", "VALIDATION_ERROR"),
            422,
          ),
      });

      const failure = await uploadHeldFiles("chan_1", [
        heldLarge("survey.pdf"),
      ]).catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(HeldFilesFailed);
      expect(refusedHeldAttachments(failure).size).toBe(0);
    });
  });
});

describe("attachmentsConfigFor", () => {
  test("maxSize is the largest of the limits the screen used", () => {
    const config = attachmentsConfigFor(
      "chan_1",
      "group_1",
      () => {},
      () => {},
      DEFAULT_ATTACHMENT_LIMITS,
    );
    expect(config.maxSize).toBe(MAX_IMAGE_BYTES);

    const larger = attachmentsConfigFor(
      "chan_1",
      "group_1",
      () => {},
      () => {},
      {
        imageBytes: 100 * 1024 * 1024,
        documentBytes: 100 * 1024 * 1024,
        fileBytes: 1024 * 1024,
      },
    );
    expect(larger.maxSize).toBe(100 * 1024 * 1024);
  });

  /**
   * THE SDK'S `accept` REFUSES NOTHING, ON PURPOSE, AND THAT IS THE CONTRACT NOW.
   *
   * This used to assert the config carried the eight media types. It did, and that was the defect:
   * `processFiles` applies `accept` with an exact `file.type === filter`, so it stood behind
   * `screenPickedFiles` as a second, stricter, machine-worded gate and refused the very files that
   * screen deliberately passes — a claim naming no format, which the server is supposed to sniff.
   * See `attachmentsConfigFor` for the full argument, and `composer-unnamed-mime.test.tsx` for the
   * end-to-end proof, which is the level this could only ever have been caught at.
   */
  test("accept refuses nothing, leaving screenPickedFiles the only client gate", () => {
    const config = attachmentsConfigFor(
      "chan_1",
      "group_1",
      () => {},
      () => {},
      DEFAULT_ATTACHMENT_LIMITS,
    );

    expect(config.accept).toBe("*/*");
  });
});

/*
 * On an iPhone or iPad, Safari converts a HEIC photo to a JPEG only when the dialog's `accept` names
 * image types and not the generic `image/*` (WebKit's WKFileUploadPanel). So there it names the
 * pictures OpenBot shows, JPEG first (the type a photo is converted to), and `application/octet-stream`
 * (`public.data`, every file) so any file can still be picked. Everywhere else: no filter at all.
 */
describe("the file dialog's accept", () => {
  test("names no filter but on an iPhone or iPad", () => {
    expect(filePickerAccept(false)).toBeUndefined();
    expect(filePickerAccept(true)).toBe(APPLE_MOBILE_FILE_PICKER_ACCEPT);
  });

  test("on an iPhone or iPad, names JPEG first and every file, never a wildcard", () => {
    const types = APPLE_MOBILE_FILE_PICKER_ACCEPT.split(",");
    expect(types).toEqual([
      "image/jpeg",
      "image/png",
      "image/gif",
      "image/webp",
      "application/octet-stream",
    ]);
    expect(types).not.toContain("image/*");
    expect(types).not.toContain("*/*");
  });
});
