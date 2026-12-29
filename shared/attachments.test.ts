import { describe, expect, test } from "bun:test";
import {
  acceptedImagesInWords,
  ACCEPTED_DOCUMENT_MIME,
  ACCEPTED_FILE_TYPES,
  ACCEPTED_IMAGE_MIME,
  ACCEPTED_TEXT_MIME,
  acceptedFilesInWords,
  attachableFilesSentence,
  claimedTypeOfName,
  classifyAttachment,
  documentKindInWords,
  eitherOf,
  emptyFileRefusal,
  formatAttachmentLimit,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_EXTRACTED_CHARACTERS,
  MAX_FILE_BYTES,
  mayBeTruncatedForModel,
  mediaTypeOf,
  namesNoFormat,
  officeFileTypeOf,
  officeFileTypeOfMainPart,
  refusalAfterName,
  shouldClaimPaste,
  UNSHOWABLE_PICTURE_EXTENSIONS,
  UNSHOWABLE_PICTURE_NAMES,
  unshowablePictureRefusal,
  unshowablePictureTypeOfName,
} from "./attachments";
import {
  officeExtensionsInWords,
  SEND_FILE_CONTENTS_TOOL_DESCRIPTION,
  SEND_FILE_TOOL_DESCRIPTION,
  sendFileContentsToolDescription,
  sendFileUnsupported,
  unshowablePicturesInWords,
} from "./send-file";

/**
 * TODAY'S SET OF FILES, PINNED. A person attaches and a Bot sends from this one list, so a change to
 * it changes both. A kind added or removed fails here first, where the change is a decision somebody
 * makes on purpose, not a side effect of another edit.
 */
const XLSX =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const DOCX =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const PPTX =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

describe("the one list of files OpenBot reads", () => {
  test("is images, PDF, Word, Excel and PowerPoint, and text: prose, data, diffs and source code, and nothing else", () => {
    expect(
      ACCEPTED_FILE_TYPES.map(({ mimeType, kind, extensions }) => [
        mimeType,
        kind,
        [...extensions],
      ]),
    ).toEqual([
      ["image/png", "image", ["png"]],
      ["image/jpeg", "image", ["jpg", "jpeg"]],
      ["image/gif", "image", ["gif"]],
      ["image/webp", "image", ["webp"]],
      ["application/pdf", "document", ["pdf"]],
      [DOCX, "document", ["docx"]],
      [XLSX, "document", ["xlsx"]],
      [PPTX, "document", ["pptx"]],
      ["text/plain", "text", ["txt", "text", "log", "ini", "cfg", "conf"]],
      ["text/markdown", "text", ["md", "markdown"]],
      ["text/csv", "text", ["csv"]],
      ["application/json", "text", ["json"]],
      ["text/html", "text", ["html", "htm"]],
      ["text/x-diff", "text", ["diff", "patch"]],
      ["text/tab-separated-values", "text", ["tsv"]],
      ["text/yaml", "text", ["yaml", "yml"]],
      ["application/toml", "text", ["toml"]],
      ["text/plain", "text", ["xml"]],
      ["application/x-sql", "text", ["sql"]],
      ["text/x-python", "text", ["py", "pyi"]],
      ["text/plain", "text", ["js", "jsx", "mjs", "cjs"]],
      ["application/typescript", "text", ["ts", "tsx", "mts", "cts"]],
      ["text/x-golang", "text", ["go"]],
      ["text/x-rust", "text", ["rs"]],
      ["text/x-java-source", "text", ["java"]],
      ["text/x-ruby", "text", ["rb"]],
      ["text/x-c", "text", ["c", "h"]],
      ["text/x-c++", "text", ["cpp", "cc", "cxx", "hpp", "hh"]],
      ["text/x-csharp", "text", ["cs"]],
      ["text/x-php", "text", ["php"]],
      ["application/x-sh", "text", ["sh", "bash", "zsh"]],
      ["text/plain", "text", ["css"]],
    ]);
  });

  /*
   * A run on 2026-12-09: a Bot showing a person its change to a pull request read that a .diff was
   * not a file it could send, renamed it .diff.txt and sent a download. A diff and a patch are text a
   * person attaches and a Bot sends, claimed by their name, and named in what both are told.
   */
  test("a diff and a patch are accepted: by their type, by their name, and in the words", () => {
    for (const name of ["pr22-codex-website.diff", "fix.PATCH"]) {
      expect(claimedTypeOfName(name)).toBe("text/x-diff");
      expect(classifyAttachment(claimedTypeOfName(name))).toBe("text");
    }
    expect(classifyAttachment("text/x-diff")).toBe("text");
    expect(classifyAttachment("text/x-diff; charset=utf-8")).toBe("text");
    // What Linux browsers report for a .patch (shared-mime-info): the same diff, read as text.
    expect(mediaTypeOf("text/x-patch")).toBe("text/x-diff");
    expect(classifyAttachment("text/x-patch")).toBe("text");
    expect(classifyAttachment("Text/X-Patch; charset=utf-8")).toBe("text");
    expect(acceptedFilesInWords()).toContain("diff");
    expect(SEND_FILE_TOOL_DESCRIPTION).toContain("HTML, diff,");
  });

  test("source code, data and config files are text, claimed by their name", () => {
    for (const [name, type] of [
      ["app.py", "text/x-python"],
      ["main.go", "text/x-golang"],
      ["lib.rs", "text/x-rust"],
      ["Page.tsx", "application/typescript"],
      ["App.java", "text/x-java-source"],
      ["deploy.sh", "application/x-sh"],
      ["config.yml", "text/yaml"],
      ["Cargo.toml", "application/toml"],
      ["query.sql", "application/x-sql"],
      ["rows.tsv", "text/tab-separated-values"],
      ["setup.ini", "text/plain"],
    ] as const) {
      expect(claimedTypeOfName(name)).toBe(type);
      expect(classifyAttachment(type)).toBe("text");
    }
  });

  /*
   * A row's type is what the server serves the file as, and a download disposition does not stop a
   * page loading it as a script or a stylesheet. With nosniff a browser runs only a JavaScript type as
   * script and applies only text/css as a stylesheet, so neither is ever a type on this list, and XML,
   * which a browser renders as a page, is served as plain text too. SVG stays refused.
   */
  test("nothing a browser would run or render is served as its own type", () => {
    const served = new Set<string>(
      ACCEPTED_FILE_TYPES.map((type) => type.mimeType),
    );
    for (const runnable of [
      "text/javascript",
      "application/javascript",
      "application/ecmascript",
      "application/x-javascript",
      "text/ecmascript",
      "text/x-javascript",
      "text/css",
      "application/xml",
      "text/xml",
      "application/xhtml+xml",
      "image/svg+xml",
    ])
      expect(served.has(runnable)).toBe(false);
    for (const name of [
      "app.js",
      "view.jsx",
      "mod.mjs",
      "site.css",
      "feed.xml",
    ])
      expect(claimedTypeOfName(name)).toBe("text/plain");
    expect(claimedTypeOfName("logo.svg")).toBe("");
    expect(classifyAttachment("image/svg+xml")).toBe("unsupported-image");
  });

  test("Office files are the OOXML formats, each known by the main part its package names", () => {
    for (const [name, mimeType, mainPart] of [
      [
        "budget.xlsx",
        XLSX,
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
      ],
      [
        "memo.DOCX",
        DOCX,
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
      ],
      [
        "deck.pptx",
        PPTX,
        "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
      ],
    ] as const) {
      expect(classifyAttachment(mimeType)).toBe("document");
      expect(claimedTypeOfName(name)).toBe(mimeType);
      expect(officeFileTypeOf(mimeType)?.mainPartType).toBe(mainPart);
      expect(officeFileTypeOfMainPart(mainPart)?.mimeType).toBe(mimeType);
    }
  });

  test("legacy and macro-enabled Office files are not on it, by their type or their name", () => {
    for (const [name, mimeType] of [
      ["old.doc", "application/msword"],
      ["old.xls", "application/vnd.ms-excel"],
      ["old.ppt", "application/vnd.ms-powerpoint"],
      ["macros.xlsm", "application/vnd.ms-excel.sheet.macroenabled.12"],
      ["macros.docm", "application/vnd.ms-word.document.macroenabled.12"],
      [
        "macros.pptm",
        "application/vnd.ms-powerpoint.presentation.macroenabled.12",
      ],
    ] as const) {
      // Not read, so not on the list: each is kept as a file, a download nobody's model reads.
      expect(classifyAttachment(mimeType)).toBe("file");
      expect(claimedTypeOfName(name)).toBe("");
    }
    for (const mainPart of [
      "application/vnd.ms-excel.sheet.macroEnabled.main+xml",
      "application/vnd.ms-word.document.macroEnabled.main+xml",
      "application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml",
      "application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml",
      "application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml",
    ])
      expect(officeFileTypeOfMainPart(mainPart)).toBeUndefined();
  });

  test("only Office files name a main part", () => {
    for (const type of ACCEPTED_FILE_TYPES)
      expect("mainPartType" in type).toBe(
        [XLSX, DOCX, PPTX].includes(type.mimeType),
      );
  });

  test("each kind's types come from the list, so uploads and Bot files cannot drift", () => {
    expect([...ACCEPTED_IMAGE_MIME]).toEqual([
      "image/png",
      "image/jpeg",
      "image/gif",
      "image/webp",
    ]);
    expect([...ACCEPTED_DOCUMENT_MIME]).toEqual([
      "application/pdf",
      DOCX,
      XLSX,
      PPTX,
    ]);
    expect([...ACCEPTED_TEXT_MIME]).toEqual([
      "text/plain",
      "text/markdown",
      "text/csv",
      "application/json",
      "text/html",
      "text/x-diff",
      "text/tab-separated-values",
      "text/yaml",
      "application/toml",
      "application/x-sql",
      "text/x-python",
      "application/typescript",
      "text/x-golang",
      "text/x-rust",
      "text/x-java-source",
      "text/x-ruby",
      "text/x-c",
      "text/x-c++",
      "text/x-csharp",
      "text/x-php",
      "application/x-sh",
    ]);
    for (const { mimeType, kind } of ACCEPTED_FILE_TYPES)
      expect(classifyAttachment(mimeType)).toBe(kind);
  });

  test("a Bot's file name claims its type by extension, in any case", () => {
    expect(claimedTypeOfName("reports/q3.CSV")).toBe("text/csv");
    expect(claimedTypeOfName("chart.jpeg")).toBe("image/jpeg");
    expect(claimedTypeOfName("notes.md")).toBe("text/markdown");
    expect(claimedTypeOfName("run.log")).toBe("text/plain");
    expect(claimedTypeOfName("README")).toBe("");
    expect(claimedTypeOfName(".env")).toBe("");
    expect(claimedTypeOfName(".md")).toBe("text/markdown");
    expect(claimedTypeOfName("tool.bin")).toBe("");
    expect(claimedTypeOfName("Q3 budget.XLSX")).toBe(XLSX);
    expect(claimedTypeOfName("slide_1_map.html")).toBe("text/html");
    expect(claimedTypeOfName("INDEX.HTM")).toBe("text/html");
  });

  test("a document's kind is named the same way by the composer and the server", () => {
    expect(documentKindInWords("application/pdf", "one")).toBe("a PDF");
    expect(documentKindInWords("application/pdf", "many")).toBe("PDFs");
    expect(documentKindInWords(XLSX, "one")).toBe("an Excel workbook");
    expect(documentKindInWords(XLSX, "many")).toBe("Excel workbooks");
    expect(documentKindInWords(DOCX, "one")).toBe("a Word document");
    expect(documentKindInWords(PPTX, "many")).toBe("PowerPoint presentations");
    expect(documentKindInWords("application/zip", "one")).toBe("a document");
  });

  test("is said the same way to the Bot and to the person", () => {
    const words =
      "images (PNG, JPEG, GIF, WebP), PDFs, Word documents, Excel workbooks, PowerPoint presentations, and text, Markdown, CSV, JSON, HTML, diff, TSV, YAML, TOML, XML, SQL, Python, JavaScript, TypeScript, Go, Rust, Java, Ruby, C, C++, C#, PHP, shell script or CSS files";
    expect(acceptedFilesInWords()).toBe(words);
    expect(attachableFilesSentence()).toBe(
      `OpenBot reads ${words}. Any other file that isn't a picture can be attached too, as a download.`,
    );
    const sendable = `You can send any file but these: an empty file; one over the size limit for its kind; a picture OpenBot can't show (AVIF, BMP, HEIC, HEIF, ICO, JPEG 2000, SVG or TIFF); a file named as a picture OpenBot shows (PNG, JPEG, GIF or WebP) or as a PDF that isn't one; and a file named .docx, .xlsx or .pptx that isn't really that Office file (an older .doc, .xls or .ppt renamed, which you send under its own extension instead) or that OpenBot can't open (one saved with a password or with macros, a template or a slide show, or one too large once unpacked). Any other image format, such as a Photoshop file or a JPEG XL picture, is sent as any other file is. OpenBot reads ${words}, and any other file whose contents are text; any other file is delivered as a download for the person, and isn't read.`;
    expect(SEND_FILE_TOOL_DESCRIPTION).toContain(sendable);
    for (const uploads of [true, false])
      expect(sendFileContentsToolDescription({ uploads })).toContain(sendable);
    expect(SEND_FILE_TOOL_DESCRIPTION).not.toContain(
      "anything else is refused",
    );
  });

  /*
   * THE REFUSAL SENTENCES ARE BUILT FROM THE LISTS THE SERVER REFUSES BY, never written by hand: the
   * pictures OpenBot can't show (`UNSHOWABLE_PICTURE_EXTENSIONS`) and the Office files it opens
   * (`ACCEPTED_FILE_TYPES`' `mainPartType` rows). A type added to or taken off either list without the
   * description following fails here: a picture type with no name, a name for a type no longer
   * refused, or a list that doesn't say every one.
   */
  test("names every picture OpenBot refuses and every Office file it opens, from the shared lists", () => {
    const refusedTypes = new Set(Object.values(UNSHOWABLE_PICTURE_EXTENSIONS));
    expect([...refusedTypes].sort()).toEqual(
      Object.keys(UNSHOWABLE_PICTURE_NAMES).sort(),
    );
    const pictures = unshowablePicturesInWords();
    for (const name of new Set(Object.values(UNSHOWABLE_PICTURE_NAMES)))
      expect(pictures).toContain(name);
    expect(pictures).toBe("AVIF, BMP, HEIC, HEIF, ICO, JPEG 2000, SVG or TIFF");

    const office = ACCEPTED_FILE_TYPES.filter((type) => "mainPartType" in type);
    for (const type of office)
      expect(officeExtensionsInWords()).toContain(`.${type.extensions[0]}`);
    expect(officeExtensionsInWords()).toBe(".docx, .xlsx or .pptx");

    for (const description of [
      SEND_FILE_TOOL_DESCRIPTION,
      SEND_FILE_CONTENTS_TOOL_DESCRIPTION,
    ]) {
      expect(description).toContain(
        `a picture OpenBot can't show (${pictures});`,
      );
      expect(description).toContain(
        `a file named as a picture OpenBot shows (${acceptedImagesInWords()}) or as a PDF`,
      );
      expect(description).toContain(
        `a file named ${officeExtensionsInWords()} that isn't really that Office file`,
      );
      // Not "a picture that isn't a PNG ...": a Photoshop file or a JPEG XL is sent, as a download.
      expect(description).not.toContain("a picture that isn't");
    }
    /*
     * NO ARTICLE HANGS ON A LIST'S FIRST NAME. "an AVIF, BMP ..." is right only while the list
     * starts with a vowel sound; a picture added in front ("a SVG", "an PNG") would leave the
     * sentence wrong with no test failing. So no built list follows "a" or "an", in either
     * description or in the refusal that names the pictures OpenBot shows.
     */
    const lists = [
      pictures,
      acceptedImagesInWords(),
      officeExtensionsInWords(),
    ];
    for (const text of [
      SEND_FILE_TOOL_DESCRIPTION,
      SEND_FILE_CONTENTS_TOOL_DESCRIPTION,
      sendFileUnsupported("chart.svg"),
    ])
      for (const list of lists) {
        expect(text).not.toContain(`a ${list}`);
        expect(text).not.toContain(`an ${list}`);
      }
    /*
     * The one refusal only send_file makes, of contents written as text that aren't
     * (`SEND_FILE_CONTENTS_WORDS.notText`, server/src/files/send-file-tool.ts), is said in its
     * description, and only there: computer_send_file sends bytes, never text.
     */
    const notText =
      'Contents written as text (encoding "text", the default) are refused';
    expect(SEND_FILE_CONTENTS_TOOL_DESCRIPTION).toContain(notText);
    expect(SEND_FILE_TOOL_DESCRIPTION).not.toContain(notText);
    /*
     * IT NAMES ONLY THE NAMES THE SERVER REFUSES TEXT UNDER: a picture OpenBot shows, a PDF, an
     * Office file it opens (the accepted types that aren't text), and a sound, a video or an archive
     * (`namesBinaryFormat`). Not "a picture": a Photoshop file or a JPEG XL written as text is sent,
     * as text, and a model told otherwise would trust a check that isn't made.
     */
    expect(SEND_FILE_CONTENTS_TOOL_DESCRIPTION).toContain(
      `${notText} under the name of a file that is never text, such as a picture OpenBot shows (${acceptedImagesInWords()}), a PDF, an Office file (${officeExtensionsInWords()}), a sound or video file, or a zip,`,
    );
    expect(SEND_FILE_CONTENTS_TOOL_DESCRIPTION).not.toContain(
      "such as a picture, ",
    );
    // The formats the description names as sent are no picture the server refuses.
    for (const extension of ["psd", "jxl"])
      expect(Object.hasOwn(UNSHOWABLE_PICTURE_EXTENSIONS, extension)).toBe(
        false,
      );
  });

  /*
   * The refusal of a picture OpenBot can't show says what a picture has to be, whatever it is named:
   * a HEIC photo renamed .docx told to send it under its own extension would be refused again. A
   * misnamed Office file is said by the caller first (office-package.ts), never here.
   */
  test("tells a picture OpenBot can't show what a picture has to be, whatever its name", () => {
    expect(sendFileUnsupported("chart.svg")).toBe(
      "'chart.svg' can't be sent. A picture has to be PNG, JPEG, GIF or WebP. Nothing was sent.",
    );
    expect(sendFileUnsupported("IMG_0042.docx")).toBe(
      "'IMG_0042.docx' can't be sent. A picture has to be PNG, JPEG, GIF or WebP. Nothing was sent.",
    );
    // Read by the person as well as the Bot: no step only the Bot can take, and it says nothing
    // went, as every other refusal of a Bot's file does.
    expect(sendFileUnsupported("chart.svg")).not.toContain("send it again");
    // Quoted as every other refusal of one file is, so a list names it once.
    expect(
      refusalAfterName("my chart.svg", sendFileUnsupported("my chart.svg")),
    ).toStartWith("can't be sent.");
  });
});

describe("eitherOf", () => {
  // The one way a list is said, by every list built in shared/: "a, b or c".
  test("says a list as one reads it", () => {
    expect(eitherOf([])).toBe("");
    expect(eitherOf(["PNG"])).toBe("PNG");
    expect(eitherOf(["PNG", "JPEG"])).toBe("PNG or JPEG");
    expect(eitherOf(["PNG", "JPEG", "GIF"])).toBe("PNG, JPEG or GIF");
  });
});

/*
 * THE FILEID IS NAMED ONLY TO A BOT WHOSE HARNESS CAN UPLOAD. `POST /api/agent-tools/files` takes a
 * callback token and the run's signed statement, which only a connected Bot's harness holds, never
 * its model; a built-in Bot told of a fileId would invent one, and a model told to upload with "your
 * callback token" would try a request it can't make. So the model is told only that a file its
 * harness uploaded goes by its fileId, and never to make the upload itself.
 */
describe("send_file's description", () => {
  test("tells a Bot whose harness can upload to send the fileId it was given", () => {
    const description = sendFileContentsToolDescription({ uploads: true });
    expect(description).toContain(
      "A file on your own machine that your harness uploaded to OpenBot goes by the fileId it was given",
    );
    expect(description).toContain("never make the upload yourself");
  });

  // The server sends an upload under the name it was uploaded under (send-file-tool.ts `nameKept`).
  test("tells a Bot offered the upload that a name given with a fileId isn't used, and no other Bot", () => {
    const words = "a name given with it isn't used";
    expect(sendFileContentsToolDescription({ uploads: true })).toContain(words);
    expect(sendFileContentsToolDescription({ uploads: false })).not.toContain(
      "fileId",
    );
  });

  /*
   * The server holds a file uploaded as text to the rule for contents written as text
   * (send-file-tool.ts `uploadRefusedAsText`), so a Bot offered the upload is told so up front.
   */
  test("tells a Bot whose harness can upload that a file uploaded as text is held to the text rule", () => {
    const description = sendFileContentsToolDescription({ uploads: true });
    expect(description).toContain(
      "A file uploaded as text is held to the same rule",
    );
    expect(description).toContain("have the file itself uploaded");
  });

  test("asks the model for no credential or header it doesn't hold", () => {
    const description = sendFileContentsToolDescription({ uploads: true });
    for (const held of [
      "callback token",
      "x-openbot-agent-token",
      "x-openbot-run",
      "x-openbot-file-name",
      "POST /api/agent-tools/files",
    ])
      expect(description).not.toContain(held);
  });

  test("never names the upload to a Bot that can't reach it", () => {
    const description = sendFileContentsToolDescription({ uploads: false });
    expect(description).not.toContain("/api/agent-tools/files");
    expect(description).not.toContain("fileId");
    expect(description).not.toContain("upload");
    expect(description).toContain("its whole contents");
  });
});

describe("unshowablePictureTypeOfName", () => {
  test("names a picture OpenBot can't show by its name, and nothing else", () => {
    expect(unshowablePictureTypeOfName("logo.svg")).toBe("image/svg+xml");
    expect(unshowablePictureTypeOfName("logo.SVGZ")).toBe("image/svg+xml");
    expect(unshowablePictureTypeOfName("IMG_0042.HEIC")).toBe("image/heic");
    expect(unshowablePictureTypeOfName("IMG_0042.heif")).toBe("image/heif");
    for (const name of ["photo.png", "results.zip", "svg", "notes"])
      expect(unshowablePictureTypeOfName(name)).toBe("");
    // Every picture format the server refuses by name, not only SVG and HEIC: the server claims an
    // untyped upload by its extension, so the composer refuses it at pick time as the server would.
    for (const name of [
      "a.svg",
      "a.heic",
      "a.heif",
      "photo.avif",
      "scan.bmp",
      "scan.tif",
      "scan.TIFF",
      "favicon.ico",
      "photo.jp2",
    ])
      expect(classifyAttachment(unshowablePictureTypeOfName(name))).toBe(
        "unsupported-image",
      );
  });

  /*
   * Bun's table (the server's) calls a CAD drawing, a Photoshop file, a 3D model and an astronomer's
   * data `image/*`, and each was refused as a picture OpenBot can't show. Only a picture a person
   * expects drawn is refused now: these are files, kept as downloads, by name and by type.
   */
  test("a format called an image that nobody expects drawn is no picture OpenBot refuses", () => {
    for (const name of [
      "drawing.dwg",
      "plan.dxf",
      "layers.psd",
      "model.3ds",
      "sky.fits",
      "art.jxl",
    ])
      expect({ name, type: unshowablePictureTypeOfName(name) }).toEqual({
        name,
        type: "",
      });
    for (const mimeType of [
      "image/vnd.dwg",
      "image/vnd.dxf",
      "image/vnd.adobe.photoshop",
      "image/x-3ds",
      "image/fits",
      "image/x-portable-pixmap",
    ])
      expect({ mimeType, kind: classifyAttachment(mimeType) }).toEqual({
        mimeType,
        kind: "file",
      });
    // The names browsers give the refused formats are refused as the server's are.
    for (const mimeType of [
      "image/bmp",
      "image/vnd.microsoft.icon",
      "IMAGE/TIFF",
    ])
      expect({ mimeType, kind: classifyAttachment(mimeType) }).toEqual({
        mimeType,
        kind: "unsupported-image",
      });
  });

  test("every extension in the table is refused, never kept as a file", () => {
    const rows = Object.entries(UNSHOWABLE_PICTURE_EXTENSIONS);
    expect(rows.length).toBeGreaterThan(0);
    for (const [extension, type] of rows) {
      expect(unshowablePictureTypeOfName(`a.${extension}`)).toBe(type);
      expect(unshowablePictureTypeOfName(`A.${extension.toUpperCase()}`)).toBe(
        type,
      );
      expect([extension, classifyAttachment(type)]).toEqual([
        extension,
        "unsupported-image",
      ]);
    }
  });

  test("a name ending in a property every object has names no picture", () => {
    for (const name of ["a.constructor", "a.__proto__", "a.CONSTRUCTOR"])
      expect(unshowablePictureTypeOfName(name)).toBe("");
  });

  test("reads a name that is only a dot and an extension as the server does", () => {
    // The server claims `.heic` by its extension (`claimedTypeOf`), so it is refused there.
    expect(unshowablePictureTypeOfName(".heic")).toBe("image/heic");
    expect(unshowablePictureTypeOfName(".svg")).toBe("image/svg+xml");
    expect(claimedTypeOfName(".csv")).toBe("text/csv");
  });
});

describe("formatAttachmentLimit", () => {
  test("says a whole number of megabytes as it always did", () => {
    expect(formatAttachmentLimit(8 * 1024 * 1024)).toBe("8MB");
    expect(formatAttachmentLimit(1024 * 1024)).toBe("1MB");
    expect(formatAttachmentLimit(100 * 1024 * 1024)).toBe("100MB");
  });

  test("never overstates a limit that is not a whole megabyte", () => {
    expect(formatAttachmentLimit(300 * 1024)).toBe("300KB");
    expect(formatAttachmentLimit(1.5 * 1024 * 1024)).toBe("1.5MB");
    expect(formatAttachmentLimit(Math.round(2.45 * 1024 * 1024))).toBe("2.4MB");
    expect(formatAttachmentLimit(Math.round(1.99 * 1024 * 1024))).toBe("1.9MB");
    expect(formatAttachmentLimit(512)).toBe("512 bytes");
    // Rounded down at every unit: a kilobyte and a half is 1KB, a byte under a megabyte is not 1.0MB.
    expect(formatAttachmentLimit(1536)).toBe("1KB");
    expect(formatAttachmentLimit(1024 * 1024 - 1)).toBe("1023KB");
    expect(formatAttachmentLimit(1024)).toBe("1KB");
    expect(formatAttachmentLimit(1023)).toBe("1023 bytes");
    expect(formatAttachmentLimit(1)).toBe("1 byte");
  });
});

describe("emptyFileRefusal", () => {
  test("names the file in quotes, as every refusal of one file does", () => {
    expect(emptyFileRefusal("notes.txt")).toBe(
      "'notes.txt' is empty. Choose a file with something in it.",
    );
    expect(refusalAfterName("notes.txt", emptyFileRefusal("notes.txt"))).toBe(
      "is empty. Choose a file with something in it.",
    );
  });
});

/*
 * ONE SENTENCE FOR A PICTURE OPENBOT CAN'T SHOW, SAID BY THE COMPOSER AT PICK TIME AND BY THE UPLOAD
 * ROUTE AFTER THE BYTES, naming the format as a person knows it, never as a MIME type
 * (`image/x-ms-bmp`). Every type either side can refuse by (the names' types and the other names
 * browsers give the same formats) has words here.
 */
describe("unshowablePictureRefusal", () => {
  test("names the format in words and ends with what can be attached", () => {
    expect(unshowablePictureRefusal("scan.bmp", "image/x-ms-bmp")).toBe(
      `'scan.bmp' can't be attached. OpenBot can't show BMP pictures. ${attachableFilesSentence()}`,
    );
    expect(unshowablePictureRefusal("logo.svg", "image/svg+xml")).toBe(
      `'logo.svg' can't be attached. SVG files aren't accepted. ${attachableFilesSentence()}`,
    );
    expect(unshowablePictureRefusal("clip.avifs", "image/avif-sequence")).toBe(
      `'clip.avifs' can't be attached. OpenBot can't show AVIF pictures. ${attachableFilesSentence()}`,
    );
    expect(
      refusalAfterName(
        "IMG_1.heic",
        unshowablePictureRefusal("IMG_1.heic", "image/heic"),
      ),
    ).toStartWith("can't be attached. OpenBot can't show HEIC pictures.");
  });

  test("has words for every type a picture is refused by, and never shows a MIME type", () => {
    const types = [
      ...Object.values(UNSHOWABLE_PICTURE_EXTENSIONS),
      "image/bmp",
      "image/x-bmp",
      "image/vnd.microsoft.icon",
      "image/avif-sequence",
      "image/heic; charset=binary",
    ];
    for (const type of types) {
      expect(classifyAttachment(type)).toBe("unsupported-image");
      const refusal = unshowablePictureRefusal("x", type);
      expect(refusal).not.toContain("image/");
      expect(refusal).not.toContain("this kind of picture");
    }
  });
});

describe("refusalAfterName", () => {
  test("drops the quoted name a refusal starts with, so a list names the file once", () => {
    expect(
      refusalAfterName(
        "logo.svg",
        "'logo.svg' can't be attached. SVG files aren't accepted.",
      ),
    ).toBe("can't be attached. SVG files aren't accepted.");
    expect(
      refusalAfterName("a b.png", `"a b.png" couldn't be uploaded. Try again.`),
    ).toBe("couldn't be uploaded. Try again.");
  });

  test("leaves a sentence that does not start with the name as it is", () => {
    const own = "not attached. This conversation can no longer take messages.";
    expect(refusalAfterName("map.html", own)).toBe(own);
    // Another file's name is not this one's.
    expect(
      refusalAfterName("map.html", "'other.html' couldn't be uploaded."),
    ).toBe("'other.html' couldn't be uploaded.");
    expect(refusalAfterName("", "'' is odd.")).toBe("'' is odd.");
  });
});

describe("classifyAttachment", () => {
  test("names the four accepted image types", () => {
    for (const mimeType of [
      "image/png",
      "image/jpeg",
      "image/gif",
      "image/webp",
    ]) {
      expect(classifyAttachment(mimeType)).toBe("image");
    }
  });

  test("an SVG is not an image we will serve", () => {
    expect(classifyAttachment("image/svg+xml")).toBe("unsupported-image");
  });

  test("a HEIC photo is refused as an image, not as an unknown file", () => {
    expect(classifyAttachment("image/heic")).toBe("unsupported-image");
  });

  test("text-ish files are text", () => {
    expect(classifyAttachment("text/markdown")).toBe("text");
    expect(classifyAttachment("application/json")).toBe("text");
  });

  test("an HTML page is text, as a browser and Bun both type it", () => {
    // Found on 1.2.9: five pages OpenBot had made, downloaded as .html and dragged back into the
    // composer, were each refused as "isn't a file type you can attach".
    expect(classifyAttachment("text/html")).toBe("text");
    expect(classifyAttachment("text/html;charset=utf-8")).toBe("text");
  });

  test("a PDF is a document, whose text the server reads out", () => {
    expect(classifyAttachment("application/pdf")).toBe("document");
    expect(classifyAttachment("Application/PDF")).toBe("document");
  });

  test("a Word, Excel or PowerPoint file is a document too", () => {
    expect(classifyAttachment(DOCX)).toBe("document");
    expect(classifyAttachment(`${XLSX}; charset=binary`)).toBe("document");
    expect(classifyAttachment(PPTX.toUpperCase())).toBe("document");
  });

  /*
   * A zip of results, a binary molecule file: OpenBot refused both as "isn't a file type OpenBot can
   * read", so a person could not hand them to a Bot at all. Any type that is not read, and is not a
   * picture, is a file now: kept, served as a download, and named to the model without its bytes.
   */
  test("any other type is a file, kept and downloaded but not read", () => {
    for (const mimeType of [
      "application/zip",
      "application/gzip",
      "chemical/x-mdl-molfile",
      "chemical/x-pdb",
      "application/octet-stream",
      "",
    ])
      expect(classifyAttachment(mimeType)).toBe("file");
  });

  test("a picture OpenBot can't show is still refused, never kept as a file", () => {
    for (const mimeType of ["image/svg+xml", "image/heic", "image/tiff"])
      expect(classifyAttachment(mimeType)).toBe("unsupported-image");
  });

  test("a charset parameter does not defeat the match", () => {
    expect(classifyAttachment("text/plain;charset=utf-8")).toBe("text");
    expect(classifyAttachment("application/json;charset=utf-8")).toBe("text");
  });

  test("a parameter with a space and mixed case still matches", () => {
    expect(classifyAttachment("text/plain; charset=UTF-8")).toBe("text");
  });

  test("a trailing space does not misfire as an unsupported image", () => {
    expect(classifyAttachment("image/png ")).toBe("image");
  });
});

describe("shouldClaimPaste", () => {
  test("a spreadsheet cell pastes its text, and does not attach a screenshot of itself", () => {
    // The flavour Chrome really produces for a copied cell: an `image/png` file AND the text. An
    // earlier version of this test used `kinds: ["text"]`, which is a text FILE — a shape Excel
    // never puts on the clipboard — so it passed while the real paste was broken.
    expect(shouldClaimPaste({ kinds: ["image"], plainText: "a\tb" })).toBe(
      false,
    );
  });

  test("a screenshot is claimed, because it arrives with no text at all", () => {
    expect(shouldClaimPaste({ kinds: ["image"], plainText: "" })).toBe(true);
  });

  test("an unsupported image with no text is claimed, so it can be refused out loud", () => {
    expect(
      shouldClaimPaste({ kinds: ["unsupported-image"], plainText: "" }),
    ).toBe(true);
  });

  test("a file OpenBot doesn't read, with no text, is claimed, so it is attached", () => {
    // The sibling of the `unsupported-image` case above, and the branch that
    // matters for a pasted `.zip`. Not claiming it would let the paste fall
    // through to the browser's default, which does nothing visible at all —
    // the file would simply not appear, with no reason given.
    expect(shouldClaimPaste({ kinds: ["file"], plainText: "" })).toBe(true);
  });

  test("text wins over a plain file too", () => {
    expect(shouldClaimPaste({ kinds: ["text"], plainText: "a\tb" })).toBe(
      false,
    );
  });

  test("a file with no text alongside it is claimed", () => {
    expect(shouldClaimPaste({ kinds: ["text"], plainText: "" })).toBe(true);
  });

  test("an empty clipboard is not claimed", () => {
    expect(shouldClaimPaste({ kinds: [], plainText: "" })).toBe(false);
  });

  /*
   * The clipboards a browser really hands over when somebody copies files, and the text that comes
   * with them. Text that only describes the files is not words somebody copied, and typing it in
   * place of attaching the files was the bug.
   */
  test("files copied in Finder arrive with their names as text, and the files are claimed", () => {
    // One name per line, as Firefox, Electron and some Chromium builds pass Finder's names through.
    expect(
      shouldClaimPaste({
        kinds: ["document", "image", "text"],
        names: ["q3-report.pdf", "chart.png", "notes.csv"],
        plainText: "q3-report.pdf\nchart.png\nnotes.csv",
      }),
    ).toBe(true);
    expect(
      shouldClaimPaste({
        kinds: ["document"],
        names: ["q3-report.pdf"],
        plainText: "q3-report.pdf\r",
      }),
    ).toBe(true);
  });

  test("files copied in Explorer arrive with their paths or file URLs as text, and are claimed", () => {
    expect(
      shouldClaimPaste({
        kinds: ["document", "image"],
        names: ["Q3 report.docx", "chart.png"],
        plainText:
          "C:\\Users\\sam\\Documents\\Q3 report.docx\r\nC:\\Users\\sam\\Pictures\\chart.png",
      }),
    ).toBe(true);
    expect(
      shouldClaimPaste({
        kinds: ["document"],
        names: ["Q3 report.pdf"],
        plainText: "file:///Users/sam/Desktop/Q3%20report.pdf",
      }),
    ).toBe(true);
  });

  test("an image copied from a web page arrives with its address as text, and is claimed", () => {
    // Safari's Copy Image: the picture, and its URL in text/plain.
    expect(
      shouldClaimPaste({
        kinds: ["image"],
        names: ["image.png"],
        plainText: "https://example.com/charts/q3.png",
      }),
    ).toBe(true);
  });

  test("words that are not only the files' names still win", () => {
    expect(
      shouldClaimPaste({
        kinds: ["document"],
        names: ["q3-report.pdf"],
        plainText: "Here is q3-report.pdf",
      }),
    ).toBe(false);
    // A spreadsheet cell's text, with a picture of the cell named like any image.
    expect(
      shouldClaimPaste({
        kinds: ["image"],
        names: ["image.png"],
        plainText: "north\t1.2",
      }),
    ).toBe(false);
  });

  test("an address alongside a file that is not an image is a link somebody copied, and wins", () => {
    expect(
      shouldClaimPaste({
        kinds: ["document"],
        names: ["q3-report.pdf"],
        plainText: "https://example.com/q3",
      }),
    ).toBe(false);
    // A file OpenBot doesn't read, such as a zip of results, is no picture either: the link wins.
    expect(
      shouldClaimPaste({
        kinds: ["file"],
        names: ["results.zip"],
        plainText: "https://example.com/results",
      }),
    ).toBe(false);
  });
});

test("the per-message cap is eight", () => {
  expect(MAX_ATTACHMENTS_PER_MESSAGE).toBe(8);
});

/**
 * The two text limits, pinned against each other rather than each alone.
 *
 * They bound different things — bytes uploaded versus characters the model
 * reads — and they are far apart, so a text file can be accepted whole and
 * still reach the model as a fraction of itself. That is deliberate and the
 * constants now explain it, but it is the kind of relationship that gets
 * broken by an innocent-looking edit to one number. This is here so the edit
 * lands on a failing test with the reasoning attached, rather than silently
 * changing what a person gets an answer about.
 */
describe("what is uploaded and what the model reads are different limits", () => {
  test("a text file may be accepted far larger than the model will read", () => {
    // If these ever converge, the truncation warning the composer owes the
    // sender stops being needed — and if they invert, `MAX_EXTRACTED_CHARACTERS`
    // stops doing anything at all, since no accepted file could reach it.
    expect(MAX_FILE_BYTES).toBeGreaterThan(MAX_EXTRACTED_CHARACTERS);
  });

  test("a file at the byte ceiling reaches the model as about an eighth of itself", () => {
    // Stated as the ratio rather than as the two numbers, because the ratio is
    // the thing a person would be surprised by. ASCII text, where a byte is a
    // character; anything multi-byte loses proportionally less.
    const readable = MAX_EXTRACTED_CHARACTERS / MAX_FILE_BYTES;
    expect(readable).toBeLessThan(0.125);
    expect(readable).toBeGreaterThan(0.1);
  });

  test("the byte size is a sound one-sided test for whether text will be cut", () => {
    // The predicate the composer can screen with: UTF-8 spends at least one
    // byte per code point, so a file of N bytes never decodes to more than N
    // characters. A file at or under the character ceiling therefore CANNOT be
    // truncated, which is what makes `file.size > MAX_EXTRACTED_CHARACTERS` a
    // warning that never fires on a file that arrives whole.
    expect(mayBeTruncatedForModel(MAX_EXTRACTED_CHARACTERS)).toBe(false);
    expect(mayBeTruncatedForModel(MAX_EXTRACTED_CHARACTERS + 1)).toBe(true);
    // The case the gap is about: an accepted upload that will still be cut.
    expect(mayBeTruncatedForModel(MAX_FILE_BYTES)).toBe(true);
  });
});

/**
 * The two functions the "the browser told us nothing, so the server gets to
 * look" design rests on, neither of which was tested anywhere in the repo.
 *
 * That is a gap worth closing rather than a style point. `namesNoFormat` is
 * the ONE copy of the list both halves screen against, and its whole reason
 * for living in this file is that the composer and the server drifted apart on
 * it once already: the server threw an unnamed claim away and read the bytes,
 * while the composer refused the same file at pick time on the claim alone.
 * Nothing failed while they disagreed, because nothing asked either of them
 * anything. `mediaTypeOf` is the normalisation every comparison in this file
 * and in `attachment-mime.ts` runs first, so a change to it moves every gate
 * at once.
 */
describe("mediaTypeOf", () => {
  test("a bare media type is handed back unchanged", () => {
    expect(mediaTypeOf("text/plain")).toBe("text/plain");
  });

  test("the charset Bun's File constructor appends is dropped", () => {
    // Not hypothetical: `new File(["x"], "a.txt", { type: "text/plain" })`
    // reports `text/plain;charset=utf-8`, so test fixtures and clipboard
    // entries in this app routinely arrive with a parameter attached.
    expect(mediaTypeOf("text/plain;charset=utf-8")).toBe("text/plain");
    expect(mediaTypeOf("application/json;charset=utf-8")).toBe(
      "application/json",
    );
  });

  test("a space after the semicolon does not survive into the type", () => {
    expect(mediaTypeOf("text/plain; charset=UTF-8")).toBe("text/plain");
  });

  test("case is folded, because RFC 2045 makes the type case-insensitive", () => {
    // A `File` this app never built — one off a drop or a clipboard — carries
    // whatever its source wrote, and `new File(...)` only lower-cases what it
    // is handed itself.
    expect(mediaTypeOf("IMAGE/PNG")).toBe("image/png");
    expect(mediaTypeOf("Text/Markdown")).toBe("text/markdown");
  });

  test("surrounding whitespace is trimmed", () => {
    expect(mediaTypeOf("  image/png  ")).toBe("image/png");
    expect(mediaTypeOf("image/png ")).toBe("image/png");
  });

  test("case, parameter and whitespace are all handled at once", () => {
    // The combination is the realistic one; handling each alone is not enough.
    expect(mediaTypeOf("  TEXT/CSV ; charset=UTF-8 ")).toBe("text/csv");
  });

  test("a claim named like an Object member is a claim like any other, never one of its members", () => {
    // A Bot's upload sends whatever content-type it likes; `constructor` once came back as the
    // function itself, and the classifiers threw on it (a 500, not a refusal).
    for (const claim of [
      "constructor",
      "__proto__",
      "Constructor; x=1",
      "toString",
    ]) {
      expect(typeof mediaTypeOf(claim)).toBe("string");
      expect(classifyAttachment(claim)).toBe("file");
      expect(namesNoFormat(claim)).toBe(true);
    }
    expect(mediaTypeOf("__proto__")).toBe("__proto__");
  });

  test("more than one parameter still leaves just the type", () => {
    expect(mediaTypeOf("text/plain; charset=utf-8; boundary=xyz")).toBe(
      "text/plain",
    );
  });

  test("a blank claim normalises to a blank string, not to a guess", () => {
    // This function normalises; it does not invent. `namesNoFormat` is what
    // turns the blank into a decision.
    expect(mediaTypeOf("")).toBe("");
    expect(mediaTypeOf("   ")).toBe("");
  });
});

describe("namesNoFormat", () => {
  test("every generic placeholder a browser sends names nothing", () => {
    // All four members of MIME_NAMES_NOTHING. Only the first had coverage
    // anywhere in the repo, and this list is precisely what the two sides
    // drifted on, so it is pinned member by member rather than sampled.
    for (const claim of [
      "application/octet-stream",
      "binary/octet-stream",
      "application/unknown",
      "application/force-download",
    ]) {
      expect(namesNoFormat(claim)).toBe(true);
    }
  });

  test("a blank claim names nothing", () => {
    // The commonest case of all: a browser with no mapping for an extension
    // sets `file.type` to the empty string rather than to a placeholder.
    expect(namesNoFormat("")).toBe(true);
  });

  test("anything not shaped like a MIME type names nothing", () => {
    // The `!mediaType.includes("/")` half of the rule, which nothing covered.
    expect(namesNoFormat("garbage")).toBe(true);
    expect(namesNoFormat("text")).toBe(true);
    expect(namesNoFormat("plain-text-please")).toBe(true);
  });

  test("a placeholder still names nothing through case and parameters", () => {
    // The list is matched against the NORMALISED form. Matching the raw claim
    // would let `APPLICATION/OCTET-STREAM` pose as a named format and be
    // refused at pick time — the exact drift this list exists to prevent.
    expect(namesNoFormat("APPLICATION/OCTET-STREAM")).toBe(true);
    expect(namesNoFormat("Application/Octet-Stream; charset=binary")).toBe(
      true,
    );
    expect(namesNoFormat("  binary/octet-stream  ")).toBe(true);
  });

  test("a claim that names a real format names a format", () => {
    for (const claim of [
      "text/plain",
      "text/csv",
      "image/png",
      "image/heic",
      "image/svg+xml",
      "text/html",
      "application/zip",
      "application/pdf",
    ]) {
      expect(namesNoFormat(claim)).toBe(false);
    }
  });

  test("a near-miss of a placeholder is not a placeholder", () => {
    // Set membership on the whole media type, not a prefix or a substring, so
    // a real format whose name merely starts the same way is not swept up.
    expect(namesNoFormat("application/octet-stream-plus")).toBe(false);
    expect(namesNoFormat("application/unknown-format")).toBe(false);
  });
});

/**
 * A claim that names nothing is a file by its kind, and leaves its bytes to decide.
 *
 * The composer stages a file of either sort. An unnamed claim is held to the largest limit, because
 * only the server, reading the bytes, can tell text (read) from a picture (shown) from anything else
 * (kept as a download); a named one OpenBot doesn't read is held to the limit for files.
 * `namesNoFormat` is what tells the server to read the bytes rather than the claim.
 */
describe("a claim OpenBot doesn't read is a file, named or not", () => {
  test("each placeholder is a file, and names nothing", () => {
    for (const claim of [
      "application/octet-stream",
      "binary/octet-stream",
      "application/unknown",
      "application/force-download",
      "",
    ]) {
      expect(classifyAttachment(claim)).toBe("file");
      expect(namesNoFormat(claim)).toBe(true);
    }
  });

  test("a format OpenBot doesn't read is a file, and names its format", () => {
    for (const claim of ["application/zip", "application/x-msdownload"]) {
      expect(classifyAttachment(claim)).toBe("file");
      expect(namesNoFormat(claim)).toBe(false);
    }
  });
});
