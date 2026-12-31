import { describe, expect, test } from "bun:test";
import {
  attachableFilesSentence,
  attachmentLimitsFrom,
  classifyAttachment,
  DEFAULT_ATTACHMENT_LIMITS,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_DOCUMENT_BYTES,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
} from "@/lib/channels/attachments";
import { screenPickedFiles, unshowablePictureOf } from "./picked-files";

/** A server that publishes nothing: today's 8MB and 1MB. */
const limits = DEFAULT_ATTACHMENT_LIMITS;

function file(name: string, type: string, size = 3): File {
  return new File(["x".repeat(size)], name, { type });
}

/**
 * A `File` that says it is `size` bytes without holding them, so a 100MB pick costs nothing to
 * build. `screenPickedFiles` reads `size` and `type` and never the bytes.
 */
function sized(name: string, type: string, size: number): File {
  const picked = new File(["x"], name, { type });
  Object.defineProperty(picked, "size", { value: size });
  return picked;
}

const MIB = 1024 * 1024;

describe("screenPickedFiles with the limits the server publishes", () => {
  /** What a server that keeps files in an object store answers: 100MB for every kind. */
  const larger = attachmentLimitsFrom({
    imageBytes: 100 * MIB,
    documentBytes: 100 * MIB,
    fileBytes: 100 * MIB,
  });

  test("takes files the defaults refuse, up to the server's number", () => {
    const image = sized("site-photo.png", "image/png", 40 * MIB);
    const pdf = sized("survey.pdf", "application/pdf", 100 * MIB);
    const csv = sized("export.csv", "text/csv", 20 * MIB);

    const result = screenPickedFiles([image, pdf, csv], {
      alreadyStaged: 0,
      limits: larger,
    });

    expect(result.rejected).toEqual([]);
    expect(result.accepted).toEqual([image, pdf, csv]);
  });

  test("refuses past the server's number and names it", () => {
    const image = sized("drone.png", "image/png", 100 * MIB + 1);
    const pdf = sized("scan.pdf", "application/pdf", 100 * MIB + 1);
    const text = sized("dump.txt", "text/plain", 100 * MIB + 1);
    const unnamed = sized("blob", "", 100 * MIB + 1);

    const result = screenPickedFiles([image, pdf, text, unnamed], {
      alreadyStaged: 0,
      limits: larger,
    });

    expect(result.accepted).toEqual([]);
    expect(result.rejected.map((rejection) => rejection.reason)).toEqual([
      "'drone.png' is too large. The largest file OpenBot takes is 100MB.",
      "'scan.pdf' is too large. The largest file OpenBot takes is 100MB.",
      "'dump.txt' is too large. The largest file OpenBot takes is 100MB.",
      "'blob' is too large. The largest file OpenBot takes is 100MB.",
    ]);
  });

  test("a server that says nothing is held to today's largest limit, 8MB", () => {
    const fromAnOlderServer = attachmentLimitsFrom(undefined);
    const image = sized("photo.png", "image/png", 8 * MIB + 1);
    const text = sized("notes.txt", "text/plain", 8 * MIB + 1);

    const result = screenPickedFiles([image, text], {
      alreadyStaged: 0,
      limits: fromAnOlderServer,
    });

    expect(fromAnOlderServer).toEqual(DEFAULT_ATTACHMENT_LIMITS);
    expect(result.rejected.map((rejection) => rejection.reason)).toEqual([
      "'photo.png' is too large. The largest file OpenBot takes is 8MB.",
      "'notes.txt' is too large. The largest file OpenBot takes is 8MB.",
    ]);
  });

  test("a field that is not a positive whole number reads as today's limit", () => {
    expect(
      attachmentLimitsFrom({
        imageBytes: 0,
        documentBytes: "100",
        fileBytes: 1.5,
      }),
    ).toEqual(DEFAULT_ATTACHMENT_LIMITS);
    expect(attachmentLimitsFrom({ imageBytes: 100 * MIB }).documentBytes).toBe(
      MAX_DOCUMENT_BYTES,
    );
  });

  /*
   * THE SCREEN HOLDS EVERY FILE TO THE LARGEST LIMIT AND NO OTHER. The server reads the bytes and
   * holds each kind to its own limit; the browser's type, which is all this screen has, is often
   * wrong about the kind (a `.csv` called `application/vnd.ms-excel`, a `.ts` called `video/mp2t`),
   * so a per-kind screen here refused files the server takes and passed files it refuses. A file
   * over its kind's limit but under the largest is uploaded and refused by the server, in its words.
   */
  test("a file over its kind's limit but under the largest is left to the server", () => {
    const unequal = attachmentLimitsFrom({
      imageBytes: 8 * MIB,
      documentBytes: 20 * MIB,
      fileBytes: 1 * MIB,
    });
    const picked = [
      sized("drone.png", "image/png", 9 * MIB),
      sized("notes.txt", "text/plain", 2 * MIB),
      sized("results.zip", "application/zip", 2 * MIB),
      sized("blob", "", 20 * MIB),
      sized("bigger.pdf", "application/pdf", 20 * MIB + 1),
    ];
    const result = screenPickedFiles(picked, {
      alreadyStaged: 0,
      limits: unequal,
    });

    expect(result.accepted.map((accepted) => accepted.name)).toEqual([
      "drone.png",
      "notes.txt",
      "results.zip",
      "blob",
    ]);
    expect(result.rejected.map((rejection) => rejection.reason)).toEqual([
      "'bigger.pdf' is too large. The largest file OpenBot takes is 20MB.",
    ]);
  });
});

describe("screenPickedFiles", () => {
  test("accepts a PNG under the ceiling", () => {
    const png = file("photo.png", "image/png");
    const result = screenPickedFiles([png], { alreadyStaged: 0, limits });

    expect(result.accepted).toEqual([png]);
    expect(result.rejected).toEqual([]);
  });

  test("rejects an SVG with a reason naming the script risk", () => {
    const svg = file("logo.svg", "image/svg+xml");
    const result = screenPickedFiles([svg], { alreadyStaged: 0, limits });

    expect(result.accepted).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toMatch(/SVG/);
    expect(result.rejected[0].name).toBe("logo.svg");
  });

  /**
   * An SVG off a clipboard arrives as `image/svg+xml;charset=utf-8`, and a type may come in capitals.
   * Neither decides: the composer refuses an SVG by its name, as the server claims an upload by its
   * name (`unshowablePictureOf`), so the script-risk wording holds whatever the type carries.
   */
  test("refuses an .svg by its name, with the script-risk wording, whatever charset or case its type has", () => {
    const charset = file("logo.svg", "image/svg+xml;charset=utf-8");
    const capitals = file("logo.svg", "image/png");
    Object.defineProperty(capitals, "type", { value: "IMAGE/SVG+XML" });
    for (const svg of [charset, capitals]) {
      const result = screenPickedFiles([svg], { alreadyStaged: 0, limits });
      expect(result.accepted).toEqual([]);
      expect(result.rejected[0].reason).toMatch(/SVG/);
    }
  });

  /*
   * The type alone refuses no SVG: a file not named .svg is the server's to judge by its bytes, as
   * the server never reads the browser's type ("the server decides the rest").
   */
  test("leaves a file not named .svg to the server, whatever SVG type the browser gives it", () => {
    for (const type of ["image/svg+xml;charset=utf-8", "IMAGE/SVG+XML"])
      expect(unshowablePictureOf({ type, name: "logo" })).toBe("");
  });

  test("accepts a PDF invoice", () => {
    const invoice = file("invoice-4471.pdf", "application/pdf", 200_000);
    const result = screenPickedFiles([invoice], { alreadyStaged: 0, limits });

    expect(result.rejected).toEqual([]);
    expect(result.accepted).toEqual([invoice]);
  });

  test("accepts Word, Excel and PowerPoint files", () => {
    const picked = [
      file(
        "memo.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ),
      file(
        "budget.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ),
      file(
        "deck.pptx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      ),
    ];
    const result = screenPickedFiles(picked, { alreadyStaged: 0, limits });

    expect(result.rejected).toEqual([]);
    expect(result.accepted).toEqual(picked);
  });

  /*
   * The older Office formats go to the server, which keeps a genuine one as a download and refuses
   * one named as a file it isn't, by its bytes.
   */
  test("leaves the older Office formats to the server", () => {
    const picked = [
      file("old.doc", "application/msword"),
      file("old.xls", "application/vnd.ms-excel"),
      file("macros.xlsm", "application/vnd.ms-excel.sheet.macroEnabled.12"),
    ];
    const result = screenPickedFiles(picked, { alreadyStaged: 0, limits });

    expect(result.rejected).toEqual([]);
    expect(result.accepted).toEqual(picked);
  });

  /**
   * A browser reports `""` or `application/octet-stream` for a file it has no mapping for (a `.txt`
   * dragged out of an editor, anything with an unfamiliar extension). The server reads the bytes,
   * so such a file is staged for it.
   */
  test("lets a file the browser could not name through for the server to sniff", () => {
    const unnamed = file("notes.txt", "");
    const generic = file("notes.txt", "application/octet-stream");

    const result = screenPickedFiles([unnamed, generic], {
      alreadyStaged: 0,
      limits,
    });

    expect(result.accepted).toEqual([unnamed, generic]);
    expect(result.rejected).toEqual([]);
  });

  /**
   * Protein structures and molecules. Each is plain text, and the browser's type for it is whatever
   * the computer registered for the extension: Linux calls a `.pdb` `chemical/x-pdb`, and a Windows
   * machine with chemistry software installed names `.mol` and `.cif` too. The server takes every
   * one of them as text, so this screen must not refuse them by that name.
   */
  test("lets a text file the browser names as another format through for the server to read", () => {
    const picked = [
      file("model2.pdb", "chemical/x-pdb"),
      file("model2.pdb", "application/x-pilot"),
      file("1crn.cif", "chemical/x-cif"),
      file("water.xyz", "chemical/x-xyz"),
      file("water.mol", "chemical/x-mdl-molfile"),
      file("plate-layout.xml", "application/xml"),
      file("pipeline.yaml", "application/yaml"),
      file("run.sh", "application/x-sh"),
    ];
    const result = screenPickedFiles(picked, { alreadyStaged: 0, limits });

    expect(result.rejected).toEqual([]);
    expect(result.accepted).toEqual(picked);
  });

  /*
   * A zip of results and a binary molecule file were refused, by the server, as "isn't a file type
   * OpenBot can read". Any file that isn't a picture is attached now, and the server keeps one it
   * doesn't read as a download.
   */
  test("a zip and a molecule file are staged", () => {
    const zip = file("archive.zip", "application/zip");
    const molecule = file("ligand.mol", "chemical/x-mdl-molfile");
    const result = screenPickedFiles([zip, molecule], {
      alreadyStaged: 0,
      limits,
    });

    expect(result.rejected).toEqual([]);
    expect(result.accepted).toEqual([zip, molecule]);
    expect(classifyAttachment(zip.type)).toBe("file");
  });

  test("refuses an empty file when it is picked, as the server does", () => {
    const result = screenPickedFiles(
      [file("empty.txt", "text/plain", 0), file("blank", "", 0)],
      { alreadyStaged: 0, limits },
    );
    expect(result.accepted).toEqual([]);
    expect(result.rejected.map((rejection) => rejection.reason)).toEqual([
      "'empty.txt' is empty. Choose a file with something in it.",
      "'blank' is empty. Choose a file with something in it.",
    ]);
  });

  test("refuses an empty file as empty before anything else it could be refused for", () => {
    const result = screenPickedFiles(
      [
        file("logo.svg", "image/svg+xml", 0),
        file("notes.txt", "text/plain", 0),
      ],
      { alreadyStaged: MAX_ATTACHMENTS_PER_MESSAGE, limits },
    );
    expect(result.accepted).toEqual([]);
    expect(result.rejected.map((rejection) => rejection.reason)).toEqual([
      "'logo.svg' is empty. Choose a file with something in it.",
      "'notes.txt' is empty. Choose a file with something in it.",
    ]);
  });

  /*
   * The server claims a person's upload by its name, so it refuses an `.svg` or a `.heic` whatever
   * type the browser gave it. A browser that names none (Windows often gives a HEIC photo no type)
   * would otherwise let it through, to be refused only after its upload.
   */
  test("an SVG or a HEIC photo the browser gave no type is refused at pick time", () => {
    const picked = [
      file("logo.svg", ""),
      file("logo2.SVG", "application/octet-stream"),
      file("IMG_0042.heic", ""),
      file("IMG_0043.HEIF", "application/octet-stream"),
    ];
    const result = screenPickedFiles(picked, { alreadyStaged: 0, limits });

    expect(result.accepted).toEqual([]);
    // Each ends with the sentence every refusal of a type ends with.
    expect(
      result.rejected.map(
        (rejection) =>
          rejection.reason.split(` ${attachableFilesSentence()}`)[0],
      ),
    ).toEqual([
      "'logo.svg' can't be attached. SVG files aren't accepted.",
      "'logo2.SVG' can't be attached. SVG files aren't accepted.",
      "'IMG_0042.heic' can't be attached. OpenBot can't show HEIC pictures.",
      "'IMG_0043.HEIF' can't be attached. OpenBot can't show HEIF pictures.",
    ]);
  });

  test("refuses by name every picture format the server refuses, and a name that is only an extension", () => {
    const picked = [
      file("photo.avif", ""),
      file("scan.tiff", "application/octet-stream"),
      file("scan.bmp", ""),
      file("favicon.ico", ""),
      file(".heic", ""),
    ];
    const result = screenPickedFiles(picked, { alreadyStaged: 0, limits });
    expect(result.accepted).toEqual([]);
    expect(result.rejected.map((rejection) => rejection.name)).toEqual(
      picked.map((picture) => picture.name),
    );
  });

  /*
   * The name is read only when the browser's type is not one OpenBot reads: a picture the browser
   * calls a PNG is the PNG the server sniffs, whatever its name says.
   */
  test("a picture's name is read only when the browser's type says nothing OpenBot reads", () => {
    expect(unshowablePictureOf({ type: "", name: "IMG_0042.heic" })).toBe(
      "image/heic",
    );
    expect(unshowablePictureOf({ type: "image/png", name: "shot.heic" })).toBe(
      "",
    );
    expect(unshowablePictureOf({ type: "image/heic", name: "photo.jpg" })).toBe(
      "image/heic",
    );
    expect(unshowablePictureOf({ type: "", name: "results.zip" })).toBe("");
  });

  /*
   * AN ANIMATED AVIF IS A HEIF PICTURE TOO: the server knows it by its first bytes (the `avis`
   * brand) whatever it is called, and refuses it. A browser types it `image/avif-sequence`, and its
   * `.avifs` name claims nothing on the server (Bun's table has no type for it), so the type decides.
   */
  test("an AVIF sequence the browser typed as one is refused at pick time, whatever its name", () => {
    for (const name of ["clip.avifs", "clip"]) {
      expect(unshowablePictureOf({ type: "image/avif-sequence", name })).toBe(
        "image/avif-sequence",
      );
    }
    const result = screenPickedFiles(
      [file("clip.avifs", "image/avif-sequence")],
      { alreadyStaged: 0, limits },
    );
    expect(result.accepted).toEqual([]);
    expect(result.rejected.map((rejection) => rejection.reason)).toEqual([
      `'clip.avifs' can't be attached. OpenBot can't show AVIF pictures. ${attachableFilesSentence()}`,
    ]);
  });

  test("reports one rejection per bad file, each naming its own file", () => {
    const svg = file("a.svg", "image/svg+xml");
    const heic = file("b.heic", "image/heic");
    const result = screenPickedFiles([svg, heic], { alreadyStaged: 0, limits });

    expect(result.rejected).toHaveLength(2);
    expect(result.rejected[0].name).toBe("a.svg");
    expect(result.rejected[1].name).toBe("b.heic");
    expect(result.rejected[1].reason).toBe(
      `'b.heic' can't be attached. OpenBot can't show HEIC pictures. ${attachableFilesSentence()}`,
    );
  });

  test("a .diff and a .patch are staged as text", () => {
    const diff = file("pr22-website.diff", "text/x-diff");
    const patch = file("fix.patch", "text/x-patch");
    const result = screenPickedFiles([diff, patch], {
      alreadyStaged: 0,
      limits,
    });
    expect(result.rejected).toEqual([]);
    expect(result.accepted).toEqual([diff, patch]);
    expect(classifyAttachment(diff.type)).toBe("text");
    expect(classifyAttachment(patch.type)).toBe("text");
  });

  test("an HTML page OpenBot made is staged as text, beside pictures", () => {
    // Five .png and five .html files dragged in together, and every .html refused.
    const page = file("slide_1_map.html", "text/html");
    const picture = file("slide_1_map.png", "image/png");
    const result = screenPickedFiles([picture, page], {
      alreadyStaged: 0,
      limits,
    });

    expect(result.rejected).toEqual([]);
    expect(result.accepted).toEqual([picture, page]);
  });

  test("counts the cap after kind and size, against already-staged files", () => {
    const first = file("one.png", "image/png");
    const second = file("two.png", "image/png");
    const result = screenPickedFiles([first, second], {
      alreadyStaged: MAX_ATTACHMENTS_PER_MESSAGE - 1,
      limits,
    });

    expect(result.accepted).toEqual([first]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].name).toBe("two.png");
    expect(result.rejected[0].reason).toMatch(
      new RegExp(String(MAX_ATTACHMENTS_PER_MESSAGE)),
    );
  });

  /**
   * The observable difference between checking the cap first and last is WHICH SENTENCE the person
   * is given, and it only appears for a file that would fail both. A full composer and one SVG:
   * judged in the documented order it is refused for being an SVG, which tells somebody what to do
   * about it; re-sending with fewer files would not help, because the SVG is still an SVG.
   */
  test("a file that fails kind is refused for its kind, not for the cap", () => {
    const svg = file("logo.svg", "image/svg+xml");
    const result = screenPickedFiles([svg], {
      alreadyStaged: MAX_ATTACHMENTS_PER_MESSAGE,
      limits,
    });

    expect(result.accepted).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toMatch(/SVG/);
    expect(result.rejected[0].reason).not.toMatch(/at most/);
  });

  /** The same, for the size ceiling: an oversized file is too large, not one file too many. */
  test("a file that fails size is refused for its size, not for the cap", () => {
    const huge = file("huge.png", "image/png", MAX_IMAGE_BYTES + 1);
    const result = screenPickedFiles([huge], {
      alreadyStaged: MAX_ATTACHMENTS_PER_MESSAGE,
      limits,
    });

    expect(result.accepted).toEqual([]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toBe(
      "'huge.png' is too large. The largest file OpenBot takes is 8MB.",
    );
    expect(result.rejected[0].reason).not.toMatch(/at most/);
  });

  test("keeps accepted files in input order when good and bad are interleaved", () => {
    const good1 = file("good1.png", "image/png");
    const bad = file("bad.svg", "image/svg+xml");
    const good2 = file("good2.md", "text/plain");

    const result = screenPickedFiles([good1, bad, good2], {
      alreadyStaged: 0,
      limits,
    });

    expect(result.accepted).toEqual([good1, good2]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].name).toBe("bad.svg");
  });

  test("a text file between the text limit and the largest is staged for the server to judge", () => {
    const notes = sized("notes.md", "text/plain", MAX_FILE_BYTES + 1);
    const result = screenPickedFiles([notes], { alreadyStaged: 0, limits });

    expect(result.rejected).toEqual([]);
    expect(result.accepted).toEqual([notes]);
  });
});

describe("the screen refuses a picture as the server does, by its name", () => {
  test("a picture format the server keeps as a download is staged whatever the browser calls it", () => {
    // Bun's table names none of these, so the server claims nothing for them and keeps their bytes.
    const kept = [
      file("IMG_0001.CR2", "image/x-canon-cr2"),
      file("shot.dng", "image/x-adobe-dng"),
      file("layers.xcf", "image/x-xcf"),
    ];
    for (const picked of kept) expect(unshowablePictureOf(picked)).toBe("");
    const result = screenPickedFiles(kept, { alreadyStaged: 0, limits });
    expect(result.rejected).toEqual([]);
    expect(result.accepted).toEqual(kept);
  });

  test("an .svg or a .heic the browser typed as text, or as a document, is refused by its name", () => {
    expect(unshowablePictureOf({ type: "text/plain", name: "logo.svg" })).toBe(
      "image/svg+xml",
    );
    expect(unshowablePictureOf({ type: "text/html", name: "logo.svg" })).toBe(
      "image/svg+xml",
    );
    expect(
      unshowablePictureOf({ type: "application/pdf", name: "IMG_1.heic" }),
    ).toBe("image/heic");
    const result = screenPickedFiles([file("logo.svg", "text/plain")], {
      alreadyStaged: 0,
      limits,
    });
    expect(result.accepted).toEqual([]);
    expect(result.rejected.map((refused) => refused.reason)).toEqual([
      `'logo.svg' can't be attached. SVG files aren't accepted. ${attachableFilesSentence()}`,
    ]);
  });

  test("a HEIF picture is refused by the browser's type too, as the server refuses its bytes", () => {
    expect(unshowablePictureOf({ type: "image/heif", name: "photo" })).toBe(
      "image/heif",
    );
    expect(unshowablePictureOf({ type: "image/avif", name: "photo" })).toBe(
      "image/avif",
    );
  });
});

describe("the size refusal names only what the screen knows", () => {
  test("a file over the largest limit is told that limit is the largest, not its own", () => {
    const huge = sized("dump.txt", "text/plain", 9 * MIB);
    const result = screenPickedFiles([huge], { alreadyStaged: 0, limits });
    expect(result.rejected.map((refused) => refused.reason)).toEqual([
      "'dump.txt' is too large. The largest file OpenBot takes is 8MB.",
    ]);
  });
});
