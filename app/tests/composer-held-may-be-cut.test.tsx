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
import { forgetHeldFilesInMemory } from "@/components/channels/composer/saved-draft";
import { settleReactWork } from "./settle-react-work";

/**
 * A BOX WITH NO CONVERSATION YET HOLDS ITS FILES UNTIL SEND, SO THE "MAY BE CUT" HINT IS DECIDED
 * BEFORE THE SERVER HAS READ THEM. A browser often names a text file as something else, or as
 * nothing: a `.csv` is `application/vnd.ms-excel` on Windows with Excel, a `.ts` is `video/mp2t` in
 * Chrome, a `.md` may have no type. The server claims a person's file by its name and reads it as
 * text, so its name decides the hint when the browser's type is one OpenBot doesn't read; when the
 * name claims nothing either, the server reads the bytes, and so does the hint.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
let uploads = 0;
beforeEach(() => {
  window.localStorage.clear();
  forgetHeldFilesInMemory();
  uploads = 0;
  global.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") uploads += 1;
    return new Response(null, { status: 204 });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  global.fetch = originalFetch;
});

/** Over the size a file may be read whole at, as text. */
const TEXT = "x".repeat(120_001);
/** As large, and not text: a NUL among its first bytes, as most binary formats have. */
const BINARY = `\u0000${"x".repeat(120_000)}`;

async function held(
  name: string,
  type: string,
  content = TEXT,
): Promise<RenderResult> {
  const view = render(
    <Composer
      draftKey={`held-${name}`}
      holdsFilesUntilSent
      onSubmit={async () => {}}
    />,
  );
  fireEvent.drop(view.container.querySelector("form") as HTMLFormElement, {
    dataTransfer: {
      files: [new File([content], name, { type })],
      items: [],
      types: ["Files"],
    },
  });
  await waitFor(() => {
    expect(view.queryByLabelText(`Remove ${name}`)).not.toBeNull();
    expect(
      (view.getByLabelText("Send message") as HTMLButtonElement).disabled,
    ).toBe(false);
  });
  return view;
}

test("warns on a large text file the browser named as something else, by its name", async () => {
  const csv = await held("export.csv", "application/vnd.ms-excel");
  expect(csv.container.textContent).toContain("may be cut");
  cleanup();
  const md = await held("README.md", "");
  expect(md.container.textContent).toContain("may be cut");
  expect(uploads).toBe(0);
});

/*
 * A name that claims nothing (`.pdb`, `.ts`, no extension) leaves the server to read the bytes: text
 * is read as text, and cut. So the composer reads the file's first bytes, as the server will.
 */
test("warns on a large text file whose name claims nothing, by its first bytes", async () => {
  // Not a `.ts` typed `video/mp2t`: the SDK draws a thumbnail for anything typed as video, which a
  // test's document never finishes, and the name claims TypeScript anyway.
  for (const [name, type] of [
    ["protein.pdb", "chemical/x-pdb"],
    ["sequence.fasta", "application/octet-stream"],
    ["README", ""],
  ] as const) {
    const view = await held(name, type);
    expect(view.container.textContent).toContain("may be cut");
    cleanup();
  }
  expect(uploads).toBe(0);
});

test("does not warn on a large file whose name claims nothing and whose bytes aren't text", async () => {
  const view = await held("dump.bin", "", BINARY);
  expect(view.container.textContent).not.toContain("may be cut");
  cleanup();
  const zip = await held("results.zip", "application/zip", BINARY);
  expect(zip.container.textContent).not.toContain("may be cut");
});

/*
 * THE BYTES DECIDE OVER A TEXT CLAIM, AS THEY DO ON THE SERVER. The server keeps a name's or a
 * browser's text claim only when the bytes are text (`sniffMimeType`); otherwise the file is kept as
 * a download that is never read, and "may be cut" would be false about it.
 */
test("does not warn on a large file named or typed as text whose bytes aren't text", async () => {
  for (const [name, type] of [
    ["server.log", ""],
    ["notes.txt", "text/plain"],
    ["export.csv", "application/vnd.ms-excel"],
    ["capture", "text/plain"],
  ] as const) {
    const view = await held(name, type, BINARY);
    expect(view.container.textContent).not.toContain("may be cut");
    cleanup();
  }
  expect(uploads).toBe(0);
});

/*
 * A HELD FILE IS A PICTURE TILE ONLY WHEN IT IS A PICTURE OPENBOT SHOWS (PNG, JPEG, GIF, WebP). Any
 * other `image/*` type the browser gives (a Photoshop file, a CAD drawing) passes the screen and is
 * kept as a download, so an `<img>` of it would be a broken picture until Send.
 */
test("draws a held picture OpenBot shows as a picture, and any other image type as a file", async () => {
  const png = await held("shot.png", "image/png", "not really a png");
  expect(png.container.querySelector('img[alt="shot.png"]')).not.toBeNull();
  cleanup();
  for (const [name, type] of [
    ["layers.psd", "image/vnd.adobe.photoshop"],
    ["plan.dwg", "image/vnd.dwg"],
    ["photo.jxl", "image/jxl"],
  ] as const) {
    const view = await held(name, type, BINARY);
    expect(view.container.querySelector("img")).toBeNull();
    expect(view.container.textContent).toContain(name);
    cleanup();
  }
  expect(uploads).toBe(0);
});
