import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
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
import { APPLE_MOBILE_FILE_PICKER_ACCEPT } from "@/components/channels/composer/attachments";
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
 * are stored under the type their bytes earned, a zip is kept as a file, and a Word document with
 * macros, which only the server can tell by opening it, is refused with the route's own sentence.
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
  "OpenBot reads images (PNG, JPEG, GIF, WebP), PDFs, Word documents, Excel workbooks, PowerPoint presentations, and text, Markdown, CSV, JSON, HTML, diff, TSV, YAML, TOML, XML, SQL, Python, JavaScript, TypeScript, Go, Rust, Java, Ruby, C, C++, C#, PHP, shell script or CSS files. Any other file that isn't a picture can be attached too, as a download.";

/** office-package.ts's `officeRefusalSentence` for a macro-enabled file named .docx. */
const MACROS =
  "'report.docx' is a macro-enabled file or a template. Save it as a .docx without macros and attach it again.";

beforeEach(() => {
  uploaded = [];
  global.fetch = (async (_path: string, init: RequestInit) => {
    const file = (init.body as FormData).get("file") as File;
    uploaded.push({ name: file.name, type: file.type });
    if (file.name === "report.docx")
      return new Response(JSON.stringify(problemBody(415, MACROS)), {
        status: 415,
        headers: { "content-type": "application/problem+json" },
      });
    return new Response(
      JSON.stringify({
        id: `stored-${uploaded.length}`,
        name: file.name,
        mimeType: file.name.endsWith(".png")
          ? "image/png"
          : file.name.endsWith(".zip")
            ? "application/zip"
            : "text/html",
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

/**
 * Until every named file is all the way up: its chip on the strip and Send back on, which
 * `canSendDraft` holds shut while any upload is unanswered (see `uploaded` in
 * composer-attachments-ui.test.tsx). Ended on the chip or the stub's count, a test ends with an
 * upload's answer still to land after `cleanup`.
 */
async function allUploaded(view: RenderResult, names: readonly string[]) {
  await waitFor(() => {
    for (const name of names)
      expect(view.queryByLabelText(`Remove ${name}`)).not.toBeNull();
    expect(
      (view.getByLabelText("Send message") as HTMLButtonElement).disabled,
    ).toBe(false);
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

  await allUploaded(
    view,
    files.map((file) => file.name),
  );
  expect(uploaded).toHaveLength(4);
  expect(view.queryByRole("alert")).toBeNull();
});

/*
 * A zip of results was refused as "isn't a file type OpenBot can read". Any file that isn't a picture
 * is attached now, kept as a file the Bot is told about.
 */
test("a zip is attached, as a file", async () => {
  const { view, form } = composer();

  drop(form, [
    new File(["PK\u0003\u0004"], "archive.zip", { type: "application/zip" }),
  ]);

  await allUploaded(view, ["archive.zip"]);
  expect(uploaded).toEqual([{ name: "archive.zip", type: "application/zip" }]);
  expect(view.queryByRole("alert")).toBeNull();
});

test("the file dialog offers every file, with no filter to grey a zip out", () => {
  const { view } = composer();
  const picker = view.container.querySelector('input[type="file"]');
  expect(picker).not.toBeNull();
  expect(picker?.hasAttribute("accept")).toBe(false);
});

/*
 * On an iPhone or iPad the dialog names the pictures OpenBot shows and every file, so Safari turns a
 * HEIC photo into a JPEG (`filePickerAccept`). An iPad asking for the desktop site says Macintosh,
 * and is told apart by its touch points.
 */
test("on an iPhone or an iPad, the file dialog names the pictures and every file", () => {
  const as = (userAgent: string, maxTouchPoints: number) => {
    Object.defineProperty(navigator, "userAgent", {
      value: userAgent,
      configurable: true,
    });
    Object.defineProperty(navigator, "maxTouchPoints", {
      value: maxTouchPoints,
      configurable: true,
    });
  };
  const picker = () =>
    composer().view.container.querySelector('input[type="file"]');
  try {
    as(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
      5,
    );
    expect(picker()?.getAttribute("accept")).toBe(
      APPLE_MOBILE_FILE_PICKER_ACCEPT,
    );
    cleanup();
    as(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
      5,
    );
    expect(picker()?.getAttribute("accept")).toBe(
      APPLE_MOBILE_FILE_PICKER_ACCEPT,
    );
    cleanup();
    // The same Safari on a Mac, with no touch screen: no filter.
    as(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
      0,
    );
    expect(picker()?.hasAttribute("accept")).toBe(false);
  } finally {
    // Back to the window's own, which the instance properties above only hid.
    Reflect.deleteProperty(navigator, "userAgent");
    Reflect.deleteProperty(navigator, "maxTouchPoints");
  }
});

test("a file the server refuses is named once, with the server's reason", async () => {
  // CopilotKit logs a failed upload with its stack: expected here, so held and checked, not printed.
  const logged = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const { view, form } = composer();

    // Small, and named as a Word document: nothing the composer screens for, so only the server,
    // opening the package, can refuse it.
    drop(form, [
      new File(["PK\u0003\u0004"], "report.docx", {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      }),
    ]);

    const alert = await view.findByRole("alert");
    expect(alert.textContent).toBe(
      "report.docx: is a macro-enabled file or a template. Save it as a .docx without macros and attach it again.",
    );
    expect(alert.textContent?.split("report.docx")).toHaveLength(2);
    // Present, not the whole list: another warning in the same window is not this test's subject.
    expect(logged.mock.calls.map((call) => call[0])).toContain(
      '[CopilotKit] Failed to upload "report.docx":',
    );
  } finally {
    logged.mockRestore();
  }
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
