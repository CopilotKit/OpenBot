import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  cleanup,
  fireEvent,
  type RenderResult,
  render,
  waitFor,
} from "@testing-library/react";
import { Composer } from "@/components/channels/composer/composer";
import { DEFAULT_ATTACHMENT_LIMITS } from "@/lib/channels/attachments";
import { problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/** What the server answers here: an upload to a conversation, and an attachment by its id. */
const SERVED =
  /^\/api\/v2\/organizations\/default\/(conversations\/[^/]+\/attachments|attachments\/[^/]+)$/;

/**
 * What the composer does with a file, from the outside: the button that opens the picker, the drop
 * that gets refused, and the screen that has no channel to upload to and so must go on behaving
 * exactly as it did before any of this existed.
 *
 * THE HARNESS IS THIS REPOSITORY'S. `GlobalRegistrator` in `beforeAll`/`afterAll` and `cleanup` in
 * `afterEach`, matching `agent-roster-error.test.tsx` for the reason recorded there: bun walks
 * every file into one process, and a document another file tore down mid-run fails invisibly.
 *
 * The registration carries a `url`. Without one `location` is `about:blank`, relative URLs do not
 * resolve, and an assertion about an attachment's preview would pass or fail for a reason that has
 * nothing to do with the composer.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

/** Where this composer's conversation takes an upload: the API's address for it. */
const UPLOADS =
  "/api/v2/organizations/default/conversations/channel-1/attachments";

/** Every upload this composer attempted: where it went, and what it carried. */
let uploads: { path: string; name: string }[];

beforeEach(() => {
  uploads = [];
  global.fetch = (async (path: string, init: RequestInit) => {
    // Only the API's addresses answer: an upload to a conversation, or an attachment given back.
    if (!SERVED.test(path)) return problem(404, "Not found.");
    const body = init.body as FormData;
    uploads.push({ path, name: (body.get("file") as File).name });
    return new Response(
      JSON.stringify({
        id: "attachment-id",
        name: (body.get("file") as File).name,
        mimeType: "text/plain",
        sizeBytes: (body.get("file") as File).size,
      }),
      { status: 201, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
});

/**
 * The same upload stub, with the one answer that matters here under the test's control: what the
 * SERVER says the file is, having read its bytes, as against what the browser claimed when it was
 * picked up. The API's `POST /conversations/:id/attachments` returns a sniffed `mimeType`, and
 * `uploadToChannel` puts it on the `url` source it hands back to the SDK.
 */
function serverSniffs(mimeType: string) {
  global.fetch = (async (path: string, init: RequestInit) => {
    // Only the API's addresses answer: an upload to a conversation, or an attachment given back.
    if (!SERVED.test(path)) return problem(404, "Not found.");
    const body = init.body as FormData;
    uploads.push({ path, name: (body.get("file") as File).name });
    return new Response(
      JSON.stringify({
        id: "attachment-id",
        name: (body.get("file") as File).name,
        mimeType,
        sizeBytes: (body.get("file") as File).size,
      }),
      { status: 201, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
}

/** A drop, as the browser delivers one: files hanging off `dataTransfer`. */
function drop(form: Element, files: File[]) {
  fireEvent.drop(form, {
    dataTransfer: { files, items: [], types: ["Files"] },
  });
}

/**
 * WAIT FOR A FILE TO BE ALL THE WAY UP, NOT MERELY ON ITS WAY. Written out here because the other
 * three composer test files wait on the same thing and cite this note.
 *
 * Neither of the two obvious conditions is that one. The stub above records a request BEFORE it
 * answers it, so a wait on `uploads` is over while `POST .../attachments` is still outstanding; and
 * the chip goes on the strip the moment an upload starts, so a wait on `Remove <name>` can be over
 * there too. A test that ends on either one ends with a `fetch` continuation still to come:
 * `cleanup` takes the document away, `afterAll` unregisters happy-dom, and React lands the state
 * update in a world with no `window`. That is the ` 1 error` this suite used to print next to 0
 * failures.
 *
 * Send is the part of the screen that knows the difference. `canSendDraft` holds the button shut
 * while any attachment is still `uploading`, so a Send that has come back on is an upload that has
 * been answered and a composer that has re-rendered on the answer. It is also FALSE when the wait
 * begins — the box is empty and nothing is staged — which is what makes it a wait at all, and so
 * what makes anything asserted after it a question that was actually asked.
 */
async function uploaded(
  { getByLabelText, queryByLabelText }: RenderResult,
  name: string,
) {
  await waitFor(() => {
    expect(queryByLabelText(`Remove ${name}`)).not.toBeNull();
    expect((getByLabelText("Send message") as HTMLButtonElement).disabled).toBe(
      false,
    );
  });
}

test("a composer with a channel offers a file picker behind the plus button", () => {
  const { getByLabelText } = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );

  const attach = getByLabelText("Attach a file") as HTMLButtonElement;
  expect(attach.disabled).toBe(false);

  // The button is only worth anything if it has an input to open. Clicking it must reach a real
  // `<input type="file">` — the one the hook's ref is on — rather than a placeholder.
  let opened = false;
  const input = document.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement;
  input.addEventListener("click", () => {
    opened = true;
  });
  fireEvent.click(attach);
  expect(opened).toBe(true);
});

/**
 * NOT ASSERTED ON AN EMPTY `uploads` ALONE — the same rule the disabled-composer test below states
 * and this one used to break. A synchronous `expect(uploads).toEqual([])` is true before anything
 * has had a chance to happen, so it proves nothing about the claim in this test's own name.
 *
 * The composer is given a channel and a second file is dropped; waiting for THAT upload to be
 * answered puts the question after the point by which the first — started earlier — would have had
 * to appear. Two files go down on the channel-less composer because they prove different halves:
 * the SVG is a file the screen WOULD refuse out loud if the drag handlers were installed, so a
 * silent drop is what says they are not; the text file is one that WOULD upload, so its absence
 * from `uploads` is what says nothing was sent.
 */
test("a composer with no channel has no attach control, and takes no files", async () => {
  const view = render(<Composer compact onSubmit={() => {}} />);
  const { container, getByLabelText, queryByLabelText, rerender } = view;
  const form = () => container.querySelector("form") as HTMLFormElement;

  // Nothing to attach to, and nothing else behind a plus, so there is no plus: not a live button
  // that would open a picker with nowhere to upload to, and not a disabled one that explains nothing.
  expect(queryByLabelText("More message options unavailable")).toBeNull();
  expect(queryByLabelText("Attach a file")).toBeNull();
  expect(container.querySelector('[data-slot="composer-attach"]')).toBeNull();
  expect(container.querySelector('input[type="file"]')).toBeNull();
  // The rest of the toolbar is still there.
  expect(getByLabelText("Message")).toBeDefined();

  /*
   * THE DROP IS CAUGHT AND ANSWERED, WHICH INVERTS WHAT THESE TWO LINES USED TO PIN.
   *
   * They read "a file dropped on this composer is the browser's business and not ours" and
   * asserted an empty alert. "The browser's business" turned out to mean the browser NAVIGATING
   * THE TOP-LEVEL DOCUMENT TO THE FILE — the single-page app unloads and takes the typed message
   * with it — because an element with no `dragover` handler is not a drop target at all. See
   * `refuseDragOver` in `composer.tsx`, and `composer-drop-guard.test.tsx` for the guard itself.
   *
   * What this test still owns is the half that has NOT changed, and it is the half its name is
   * about: no picker, no upload, nothing staged. Only the silence is gone.
   */
  drop(form(), [
    new File(["<svg />"], "logo.svg", { type: "image/svg+xml" }),
    new File(["hello"], "ignored.txt", { type: "text/plain" }),
  ]);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "no conversation here yet",
  );

  rerender(<Composer channelId="channel-1" compact onSubmit={() => {}} />);
  drop(form(), [new File(["hello"], "kept.txt", { type: "text/plain" })]);
  await uploaded(view, "kept.txt");

  // Only the file dropped once there was somewhere to put it.
  expect(uploads.map((upload) => upload.name)).toEqual(["kept.txt"]);
  expect(queryByLabelText("Remove ignored.txt")).toBeNull();
  expect(queryByLabelText("Remove logo.svg")).toBeNull();
  /*
   * AND THE SVG WAS NEVER SCREENED FOR BEING AN SVG, which is the claim this line still carries
   * after the assertion above it changed. `screenPickedFiles` phrases that particular refusal with
   * an upper-case "SVG" in it (see "a dropped file the screen refuses says why, in our words"
   * below); the filename is lower-case, so the ABSENCE of the upper-case token is what says the
   * file was turned down for having nowhere to go rather than for its type. The type screen sits
   * downstream of a channel that did not exist, and it must not have run.
   */
  const refusal = container.querySelector('[role="alert"]');
  expect(refusal?.textContent).toContain("logo.svg");
  expect(refusal?.textContent).not.toContain("SVG");
});

test("a dropped file the screen refuses says why, in our words", async () => {
  const { container, findByRole } = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );

  const form = container.querySelector("form") as HTMLFormElement;
  drop(form, [new File(["<svg />"], "logo.svg", { type: "image/svg+xml" })]);

  const alert = await findByRole("alert");
  expect(alert.textContent).toContain("logo.svg");
  expect(alert.textContent).toContain("SVG");
  // Screened before `processFiles`, so the SDK never sees it: no second refusal in its own
  // machine wording, and no upload of a file we had already decided against.
  expect(alert.textContent).not.toContain("Supported types:");
  expect(uploads).toEqual([]);
});

/**
 * A screenshot dragged onto a conversation: the chip with its preview, and the upload that carries
 * the image to the Bot. OpenBot Desktop dropped exactly this on the floor while Tauri's own
 * drag-and-drop handler took the file (see `dragDropEnabled` in `desktop/src-tauri/tauri.conf.json`
 * and `main_window_leaves_dropped_files_to_the_page`); this pins the page's half of that path.
 */
test("a dropped screenshot shows its preview and goes up to the conversation", async () => {
  serverSniffs("image/png");
  const screenshot = new File(
    [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    "Screenshot 2026-11-09 at 14.20.00.png",
    { type: "image/png" },
  );
  const view = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );

  drop(view.container.querySelector("form") as HTMLFormElement, [screenshot]);
  await uploaded(view, screenshot.name);

  expect(uploads).toEqual([{ path: UPLOADS, name: screenshot.name }]);
  expect(view.container.querySelector("img")).not.toBeNull();
  expect(view.container.querySelector('[role="alert"]')).toBeNull();
});

/*
 * THE CHIP IS DRAWN FROM THE FILE ON THIS DEVICE, NOT FETCHED BACK. Pictures go up to 100MB, and a
 * chip drawn from the server's address downloads the whole file again straight after uploading it,
 * to draw an 80px square.
 */
test("an uploaded picture's chip draws from the file on this device, not from the server", async () => {
  serverSniffs("image/png");
  const picture = new File(
    [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    "site-survey.png",
    { type: "image/png" },
  );
  const view = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );

  drop(view.container.querySelector("form") as HTMLFormElement, [picture]);
  await uploaded(view, picture.name);

  const src = view.container.querySelector("img")?.getAttribute("src") ?? "";
  expect(src.startsWith("blob:")).toBe(true);
});

/**
 * A drag that announced files and handed over none (the webview could not read what was dragged)
 * used to stage an empty list: no chip, no refusal, nothing. It says so now.
 */
test("a drop that carries files the page cannot read says so instead of doing nothing", async () => {
  const { container, findByRole } = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );

  drop(container.querySelector("form") as HTMLFormElement, []);

  const alert = await findByRole("alert");
  expect(alert.textContent).toContain("Dropped file");
  expect(alert.textContent).toContain("Attach it with +");
  expect(uploads).toEqual([]);
});

test("a drag carrying no file at all is not answered with a refusal", async () => {
  const { container } = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );

  fireEvent.drop(container.querySelector("form") as HTMLFormElement, {
    dataTransfer: { files: [], items: [], types: ["text/plain"] },
  });
  await settleReactWork();

  expect(container.querySelector('[role="alert"]')).toBeNull();
});

test("a text file the screen accepts is not refused a second time by the SDK", async () => {
  // The two-gate collision, pinned. `processFiles` compares `file.type` to the accept list
  // exactly, while our screen (and the server behind it) drop MIME parameters first. A `File`
  // really does arrive carrying them — this is the type a browser reports for a text file taken
  // off the clipboard, and Bun's own `File` appends it to every text type — and left unreconciled
  // the SDK refuses a file the composer had already accepted, in wording nobody wrote for a
  // person to read.
  const notes = new File(["hello"], "notes.txt", {
    type: "text/plain;charset=utf-8",
  });

  const view = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );
  const { container } = view;

  drop(container.querySelector("form") as HTMLFormElement, [notes]);

  await uploaded(view, "notes.txt");

  expect(uploads).toEqual([{ path: UPLOADS, name: "notes.txt" }]);
  // Asked once the SDK has been all the way through the file it was handed, which is the only
  // point at which the absence of a second refusal means anything: waiting on `uploads` put this
  // question before `processFiles` could have answered it either way.
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

/**
 * `disabled` IS THE CONVERSATION REFUSING ANOTHER MESSAGE AT ALL, AND IT USED TO GATE ONLY SENDING.
 *
 * A channel whose coworker was deleted still took files: the drop handlers were installed, the `+`
 * button opened the picker, and the input behind it was live. Each one uploaded into a channel that
 * can never reply — a row staged server-side, counted against that channel's cap and left for the
 * sweeper, with nothing on screen connecting it to a message that cannot be sent.
 *
 * NOT ASSERTED ON AN EMPTY `uploads` ALONE, which is true before anything has had a chance to
 * happen and so proves nothing. The composer is re-enabled and a second file dropped; waiting for
 * THAT upload to be answered puts the question after the point by which the first — started
 * earlier — would have had to appear.
 */
test("a disabled composer takes no dropped file, and offers no way to pick one", async () => {
  const view = render(
    <Composer channelId="channel-1" compact disabled onSubmit={() => {}} />,
  );
  const { container, getByLabelText, queryByLabelText, rerender } = view;
  const form = () => container.querySelector("form") as HTMLFormElement;

  drop(form(), [new File(["hello"], "refused.txt", { type: "text/plain" })]);

  // Visibly shut rather than merely ignored: a button that opens a picker whose file will be
  // dropped on the floor is worse than one that says it cannot.
  expect((getByLabelText("Attach a file") as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect(
    (container.querySelector('input[type="file"]') as HTMLInputElement)
      .disabled,
  ).toBe(true);

  rerender(<Composer channelId="channel-1" compact onSubmit={() => {}} />);
  drop(form(), [new File(["hello"], "kept.txt", { type: "text/plain" })]);
  await uploaded(view, "kept.txt");

  expect(uploads.map((upload) => upload.name)).toEqual(["kept.txt"]);
  expect(queryByLabelText("Remove refused.txt")).toBeNull();
  /*
   * REFUSED OUT LOUD RATHER THAN SWALLOWED, and this line used to pin the swallow.
   *
   * The drop is caught now — an uncaught one navigated the whole app to the file, and on a
   * `disabled` channel that unload takes the parked queue with it (see `refuseDragOver` in
   * `composer.tsx`). A caught file that says nothing is still a file that vanished from under the
   * person's cursor, so it gets the same one sentence every other refusal on this composer gets.
   *
   * The claims this test is named for are untouched by that: `uploads` above proves nothing was
   * sent, and `Remove refused.txt` proves nothing was staged.
   */
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "can no longer take messages",
  );
});

/**
 * MIME TYPES ARE CASE-INSENSITIVE AND THE SDK'S ACCEPT CHECK IS NOT.
 *
 * `matchesAcceptFilter` compares `file.type === filter` against a lower-case list, while
 * `classifyAttachment` — ours and the server's — lower-cases before it compares.
 * `withMediaTypeOnly` exists to keep those two answers the same and did only half the job: it
 * dropped the `;charset=` parameter and left the case alone, so a type that differs from the accept
 * list only in case went through our screen and was then refused by the SDK in its own machine
 * wording, which is the one outcome that function exists to make impossible.
 *
 * THE TYPE IS FORCED ON RATHER THAN CONSTRUCTED, because it cannot be constructed: `new File(...)`
 * ASCII-lower-cases `type` per the Blob spec, so the constructor would quietly repair the very
 * thing being tested — and it is also why the parameter-carrying case is not the interesting one.
 * `TEXT/PLAIN` with no parameter is: `file.type.split(";")[0].trim()` gives back the string it was
 * handed, the old function decided nothing needed doing, and the file went to the SDK untouched.
 * A `File` this app never built is exactly what a drop or a clipboard hands over.
 */
test("a text file whose type differs only in case is not refused by the SDK", async () => {
  const notes = new File(["hello"], "notes.txt", { type: "text/plain" });
  Object.defineProperty(notes, "type", { value: "TEXT/PLAIN" });

  const view = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );
  const { container } = view;

  drop(container.querySelector("form") as HTMLFormElement, [notes]);

  await uploaded(view, "notes.txt");

  expect(uploads).toEqual([{ path: UPLOADS, name: "notes.txt" }]);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

/**
 * THE STRIP DRAWS WHAT THE FILE IS, NOT WHAT THE BROWSER CALLED IT.
 *
 * `file.type` is a guess made from a filename before anything read a byte, and plenty of real
 * sources get it wrong: a screenshot dragged out of another app arrives as
 * `application/octet-stream` routinely. The server sniffs the bytes and sends back the type it
 * found, and both the send path (`toAttachmentPart` in `channel-chat.tsx`) and the parked tiles
 * (`parkedTiles` in `chat-transcript.tsx`) already read THAT through the shared
 * `attachmentModality`. The composer strip read the browser's claim instead, so one file had two
 * answers on three surfaces: a grey file card while it sat in the composer, a thumbnail the instant
 * it was parked or sent. The tile visibly changed shape at the moment of sending.
 *
 * `img[alt=...]` IS THE DISCRIMINATOR because it is the whole difference: an image tile renders an
 * `<img>` with the filename as its alt text, a file tile renders an `IconFile` and the name. Both
 * carry a `Remove <name>` button, so that label cannot tell the two apart.
 */
test("a screenshot the browser could not name is drawn as a picture once the server names it", async () => {
  serverSniffs("image/png");
  const view = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );
  const { container } = view;

  // What a drag out of another application actually hands over: real PNG bytes under a type that
  // names no format at all. `screenPickedFiles` lets this one through for exactly that reason —
  // the claim is an absence rather than a claim, and only the server can settle it.
  drop(container.querySelector("form") as HTMLFormElement, [
    new File(["\x89PNG"], "shot.bin", { type: "application/octet-stream" }),
  ]);

  await uploaded(view, "shot.bin");

  expect(container.querySelector('img[alt="shot.bin"]')).not.toBeNull();
});

/**
 * THE OTHER DIRECTION, WHICH IS THE WORSE ONE. A mislabelled image is a grey card where a preview
 * should be; a mislabelled TEXT FILE handed to an `<img>` is a broken-image icon, because there is
 * no image there and there never was. The browser's claim is wrong in both directions and the
 * server's answer settles both.
 */
test("a file the browser called an image is drawn as a file once the server reads it", async () => {
  serverSniffs("text/plain");
  const view = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );
  const { container } = view;

  drop(container.querySelector("form") as HTMLFormElement, [
    new File(["hello"], "notes.png", { type: "image/png" }),
  ]);

  await uploaded(view, "notes.png");

  // No `<img>` at all: the tile is the card that names the file, which is the only honest thing to
  // draw for bytes that cannot be rendered.
  expect(container.querySelector("img")).toBeNull();
  expect(container.textContent).toContain("notes.png");
});

/**
 * THE WARNING IS DERIVED, AND THIS IS THE CASE THE DERIVATION CAN GET WRONG.
 *
 * A tile renders the warning it is handed; whether it is handed one is decided in the composer, off
 * the same `stagedModality` the file filter uses. Those have to be the same test. The file below is
 * the one that proves it: the browser calls it a PNG, the server reads it as text, so it lands in
 * the file strip and goes down the extraction path, and at 120,001 bytes the model sees roughly a
 * tenth of it. Deciding on the browser's claim instead would drop the warning on exactly this file.
 */
test("warns on a large file the browser called an image and the server read as text", async () => {
  serverSniffs("text/plain");
  const view = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );
  const { container } = view;

  drop(container.querySelector("form") as HTMLFormElement, [
    new File(["x".repeat(120_001)], "notes.png", { type: "image/png" }),
  ]);

  await uploaded(view, "notes.png");

  expect(container.textContent).toContain("may be cut");
});

/*
 * The same derivation from the other side: a large file the browser could only call bytes, which the
 * server reads as text. Its type is unknown until the server has sniffed it, and then it is warned
 * about, off what the server said.
 */
test("warns on a large file the browser called only bytes and the server read as text", async () => {
  serverSniffs("text/plain");
  const view = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );
  const { container } = view;

  drop(container.querySelector("form") as HTMLFormElement, [
    new File(["x".repeat(120_001)], "export", {
      type: "application/octet-stream",
    }),
  ]);

  await uploaded(view, "export");

  expect(container.textContent).toContain("may be cut");
});

/** The same file under the ceiling earns no warning, so the one above is the size and not the path. */
test("does not warn on a small file the server read as text", async () => {
  serverSniffs("text/plain");
  const view = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );
  const { container } = view;

  drop(container.querySelector("form") as HTMLFormElement, [
    new File(["hello"], "notes.png", { type: "image/png" }),
  ]);

  await uploaded(view, "notes.png");

  expect(container.textContent).not.toContain("may be cut");
});

/**
 * ON A SERVER WHOSE BOTS READ THE WHOLE FILE, THE SAME LARGE FILE IS NOT WARNED ABOUT. The server
 * says so in `deployment` (`attachmentsReadWhole`): the Bot is shown the first part with the message
 * and reads the rest page by page, so nothing is cut and the tile shows the size alone.
 */
test("does not warn on a large text file when the server's Bots read the whole file", async () => {
  serverSniffs("text/plain");
  const view = render(
    <Composer
      attachmentLimits={{
        limits: DEFAULT_ATTACHMENT_LIMITS,
        readsWhole: true,
        refresh: () => {},
      }}
      channelId="channel-1"
      compact
      onSubmit={() => {}}
    />,
  );
  const { container } = view;

  drop(container.querySelector("form") as HTMLFormElement, [
    new File(["x".repeat(120_001)], "notes.txt", { type: "text/plain" }),
  ]);

  await uploaded(view, "notes.txt");

  expect(container.textContent).toContain("notes.txt");
  expect(container.textContent).not.toContain("may be cut");
});

/**
 * A FILE OPENBOT KEEPS AS A DOWNLOAD IS NEVER READ, SO IT IS NEVER "CUT". A zip over 120,000 bytes
 * was told it "may be cut" and that the Bot "reads only the first 120,000 characters" of it, when
 * the Bot is shown its name, type and size and none of its bytes.
 */
test("does not warn on a large file OpenBot keeps as a download", async () => {
  serverSniffs("application/zip");
  const view = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );
  const { container } = view;

  drop(container.querySelector("form") as HTMLFormElement, [
    new File(["x".repeat(120_001)], "results.zip", { type: "application/zip" }),
  ]);

  await uploaded(view, "results.zip");

  expect(container.textContent).toContain("results.zip");
  expect(container.textContent).not.toContain("may be cut");
});

/**
 * THE SERVER'S TYPE DECIDES IN BOTH DIRECTIONS. A file the browser called text that the server
 * sniffed as a zip is kept as a download, never read, so it is not warned about either.
 */
test("does not warn on a large file the browser called text and the server read as a zip", async () => {
  serverSniffs("application/zip");
  const view = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );
  const { container } = view;

  drop(container.querySelector("form") as HTMLFormElement, [
    new File(["x".repeat(120_001)], "results.txt", { type: "text/plain" }),
  ]);

  await uploaded(view, "results.txt");

  expect(container.textContent).toContain("results.txt");
  expect(container.textContent).not.toContain("may be cut");
});

/**
 * A DOCUMENT'S WORDS ARE EXTRACTED BY THE SERVER, WHICH SAYS WHERE IT CUT THEM, so a large PDF,
 * Word or Excel file is not warned about here.
 */
for (const [name, type] of [
  ["report.pdf", "application/pdf"],
  [
    "report.docx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
  [
    "sheet.xlsx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ],
] as const) {
  test(`does not warn on a large document (${name})`, async () => {
    serverSniffs(type);
    const view = render(
      <Composer channelId="channel-1" compact onSubmit={() => {}} />,
    );
    const { container } = view;

    drop(container.querySelector("form") as HTMLFormElement, [
      new File(["x".repeat(120_001)], name, { type }),
    ]);

    await uploaded(view, name);

    expect(container.textContent).toContain(name);
    expect(container.textContent).not.toContain("may be cut");
  });
}

/**
 * A BOX WITH NO CONVERSATION YET HOLDS ITS FILES UNTIL SEND, SO THE SERVER NEVER NAMES THEM FIRST.
 * The hint is decided from the browser's type: a large file it calls text is warned about.
 */
test("warns on a large text file in a box with no conversation yet", async () => {
  const view = render(
    <Composer
      draftKey="held-notes"
      holdsFilesUntilSent
      onSubmit={async () => {}}
    />,
  );
  drop(view.container.querySelector("form") as HTMLFormElement, [
    new File(["x".repeat(120_001)], "notes.txt", { type: "text/plain" }),
  ]);
  await uploaded(view, "notes.txt");
  expect(view.container.textContent).toContain("may be cut");
  // Held until Send: the hint came from the pick, not from a server that read the file.
  expect(uploads).toEqual([]);
});

/**
 * THE SERVER JUDGES EVERY BYTE OF A TEXT FILE, NOT ITS FIRST 64 KiB: a NUL or a byte that isn't UTF-8
 * anywhere, or a character cut off at its very end, and it keeps the file as a download nobody reads
 * (server upload-stream.ts, `upload-text-kept-as-file`). The hint read only the first 64 KiB, so a
 * file that stopped being text past them was said to be one the Bot "may" read cut.
 */
for (const [what, tail] of [
  ["a byte that isn't UTF-8", [new Uint8Array([0xff]), "x".repeat(30_000)]],
  ["a NUL", [new Uint8Array([0]), "x".repeat(30_000)]],
  ["a character cut off at its end", [new Uint8Array([0xe2, 0x82])]],
] as const)
  test(`does not warn on a large text file with ${what} past its first 64 KiB, held`, async () => {
    const view = render(
      <Composer
        draftKey={`held-${what}`}
        holdsFilesUntilSent
        onSubmit={async () => {}}
      />,
    );
    drop(view.container.querySelector("form") as HTMLFormElement, [
      new File(["x".repeat(130_000), ...tail], "notes.txt", {
        type: "text/plain",
      }),
    ]);
    await uploaded(view, "notes.txt");
    expect(view.container.textContent).toContain("notes.txt");
    expect(view.container.textContent).not.toContain("may be cut");
  });

test("does not warn on a large zip in a box with no conversation yet", async () => {
  const view = render(
    <Composer
      draftKey="held-zip"
      holdsFilesUntilSent
      onSubmit={async () => {}}
    />,
  );
  drop(view.container.querySelector("form") as HTMLFormElement, [
    // A zip's bytes, which the server keeps as a file: a name that claims nothing it reads leaves
    // the hint to the bytes, as it leaves the server (`heldReadsAsText`).
    new File(
      [new Uint8Array([0x50, 0x4b, 3, 4]), new Uint8Array(120_001)],
      "results.zip",
      { type: "application/zip" },
    ),
  ]);
  await uploaded(view, "results.zip");
  expect(view.container.textContent).toContain("results.zip");
  expect(view.container.textContent).not.toContain("may be cut");
  expect(uploads).toEqual([]);
});
