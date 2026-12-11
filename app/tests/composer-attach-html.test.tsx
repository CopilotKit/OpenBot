import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { Composer } from "@/components/channels/composer/composer";
import { problemBody } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * PAGES OPENBOT MADE, DRAGGED BACK IN BESIDE THEIR PICTURES, AND WHAT A REFUSED FILE IS TOLD.
 *
 * Found on OpenBot 1.2.9: five `.png` files and five `.html` files dragged into the composer
 * together. The pictures were attached and every page was refused, each as
 * "slide_1_map.html: 'slide_1_map.html' isn't a file type you can attach.": the name twice, and
 * nothing to say which types would have worked.
 *
 * A real `Composer` with the real attachment hook, as `composer-unnamed-mime.test.tsx` drives it.
 * The server is a stand-in that answers as the real upload route does: a picture and an HTML page
 * are stored under the type their bytes earned, and a file OpenBot can't read is refused with the
 * route's own sentence.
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

/** What reached the upload route, in order. */
let uploaded: { name: string; type: string }[];

/** The line every refusal of a file's type ends with, as a person reads it. */
const ATTACHABLE =
  "You can attach images (PNG, JPEG, GIF, WebP), PDFs, Word documents, Excel workbooks, PowerPoint presentations, and text, Markdown, CSV, JSON, HTML, diff, TSV, YAML, TOML, XML, SQL, Python, JavaScript, TypeScript, Go, Rust, Java, Ruby, C, C++, C#, PHP, shell script or CSS files.";

const ZIP_REFUSAL = `'archive.zip' isn't a file type OpenBot can read. ${ATTACHABLE}`;

beforeEach(() => {
  uploaded = [];
  global.fetch = (async (_path: string, init: RequestInit) => {
    const file = (init.body as FormData).get("file") as File;
    uploaded.push({ name: file.name, type: file.type });
    if (file.name.endsWith(".zip"))
      return new Response(JSON.stringify(problemBody(415, ZIP_REFUSAL)), {
        status: 415,
        headers: { "content-type": "application/problem+json" },
      });
    return new Response(
      JSON.stringify({
        id: `stored-${uploaded.length}`,
        name: file.name,
        mimeType: file.name.endsWith(".png") ? "image/png" : "text/html",
      }),
      { status: 201, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
});

/** A drop, as the browser delivers one: files hanging off `dataTransfer`. */
function drop(form: Element, files: File[]) {
  fireEvent.drop(form, {
    dataTransfer: { files, items: [], types: ["Files"] },
  });
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function composer() {
  const view = render(
    <Composer channelId="channel-1" compact onSubmit={() => {}} />,
  );
  return {
    view,
    form: view.container.querySelector("form") as HTMLFormElement,
  };
}

test("pages and their pictures dropped together are all attached", async () => {
  const { view, form } = composer();
  const files = [1, 2].flatMap((slide) => [
    new File([PNG], `slide_${slide}_map.png`, { type: "image/png" }),
    // As a browser types a file named .html.
    new File(
      [`<!doctype html><title>Slide ${slide}</title><p>Route ${slide}</p>`],
      `slide_${slide}_map.html`,
      { type: "text/html" },
    ),
  ]);

  drop(form, files);

  await waitFor(() => expect(uploaded).toHaveLength(4));
  for (const file of files)
    await waitFor(() =>
      expect(view.queryByLabelText(`Remove ${file.name}`)).not.toBeNull(),
    );
  expect(view.queryByRole("alert")).toBeNull();
});

test("a file the server refuses is named once, with what can be attached", async () => {
  const { view, form } = composer();

  drop(form, [
    new File(["PK\u0003\u0004"], "archive.zip", { type: "application/zip" }),
  ]);

  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(
    `archive.zip: isn't a file type OpenBot can read. ${ATTACHABLE}`,
  );
  expect(alert.textContent?.split("archive.zip")).toHaveLength(2);
});

test("a file the composer refuses itself is named once, with what can be attached", async () => {
  const { view, form } = composer();

  drop(form, [new File(["<svg/>"], "logo.svg", { type: "image/svg+xml" })]);

  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(
    `logo.svg: can't be attached. SVG files aren't accepted. ${ATTACHABLE}`,
  );
  expect(uploaded).toEqual([]);
});
