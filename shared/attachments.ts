/**
 * What may be attached to a message, and how much of it.
 *
 * One declaration read from both sides, the same as `routine-firing.ts`: the composer refuses a
 * file before uploading it and the server refuses it again on arrival, and those two refusals have
 * to agree. A limit written twice is a limit that drifts, and the drift shows up as a file the
 * composer accepted and the server threw away with no explanation.
 */

export const MAX_ATTACHMENTS_PER_MESSAGE = 8;

/**
 * A hard ceiling, not a downscaling threshold: nothing in this path resizes
 * or re-encodes an image, so a file under this limit is stored and sent
 * whole. `resolvePart` (the server) then
 * base64-encodes those bytes into a single content part, which runs about
 * 4/3 the byte size — a file at this ceiling becomes a part of roughly
 * 10.7 MB.
 *
 * This is the image limit of an install that keeps files in Postgres. An
 * install with an object store takes images up to 100 MB
 * (`server/src/files/limits.ts`), and the composer and the server both
 * refuse at the install's limit, not at this one.
 *
 * What a model is handed is a separate limit, per provider
 * (`server/src/channels/model-image-limits.ts`): an image over its
 * provider's limit is stored and downloadable, and reaches the model as a
 * note saying it is too large to view.
 *
 * Downscaling is deliberately not built yet: a file over the install's
 * image limit is refused at pick time rather than shrunk, and building the
 * shrink step is a known follow-up, not something this constant can stand
 * in for.
 */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/**
 * How large a text file, or any file OpenBot doesn't read (a zip, a binary), may be UPLOADED. Not
 * how much of it the model reads.
 *
 * Text files are not downscaled, so this is a hard refusal like `MAX_IMAGE_BYTES`.
 *
 * This is the limit of an install that keeps files in Postgres; an install with an object store
 * takes files up to 100 MB (`server/src/files/limits.ts`).
 *
 * THIS IS NOT THE LIMIT THAT DECIDES WHAT REACHES THE MODEL, AND THE TWO NUMBERS ARE FAR APART.
 * `MAX_EXTRACTED_CHARACTERS` below is 120,000, and this is 1,048,576. A file accepted at this
 * ceiling is stored whole, and the model is handed its first 120,000 characters with the message,
 * a note saying where it was cut, and how to read the rest (`read_attachment`). Where the Bots read
 * the whole file (`attachmentsReadWhole`), the Bot reads the rest page by page when it needs it.
 *
 * The two are deliberately different numbers because they bound different things, and neither can
 * stand in for the other:
 *
 *   - this one bounds what is UPLOADED, STORED and SERVED — bandwidth, disk, and the size of the
 *     response `/api/attachments/:id` has to produce;
 *   - `MAX_EXTRACTED_CHARACTERS` bounds what one attachment may spend of a shared CONTEXT WINDOW,
 *     which is a budget split with the conversation and with up to seven other attachments.
 *
 * REJECTED: lowering this to 120,000 so the two agree. It would refuse files the app can already
 * do something useful with — the first 120,000 characters of a large CSV usually answers the
 * question that was asked of it — and would trade a partial read for no read at all.
 *
 * REJECTED: raising `MAX_EXTRACTED_CHARACTERS` to match this. A megabyte of text is a few hundred
 * thousand tokens, which is the context window this deployment targets spent entirely on one
 * attachment. That is the outcome that constant exists to prevent.
 *
 * So the gap stays. The composer tells the person a file may be cut (`mayBeTruncatedForModel`).
 */
export const MAX_FILE_BYTES = 1024 * 1024;

/**
 * How large a document (a PDF, or a Word, Excel or PowerPoint file) may be uploaded.
 *
 * A PDF is not read the way a text file is: its words are extracted on the server and only those
 * reach the model, capped by `MAX_EXTRACTED_CHARACTERS` like any text. Most of a PDF's bytes are
 * fonts, images and layout, so a one-page invoice can run to hundreds of kilobytes and a scanned
 * statement to several megabytes, and `MAX_FILE_BYTES` would refuse files whose text is short. The
 * image ceiling is used because it is already the largest file the upload route takes, so the
 * route's body limit holds a PDF at this size without a second number.
 */
export const MAX_DOCUMENT_BYTES = MAX_IMAGE_BYTES;

/**
 * The largest picture drawn in place in a conversation. A larger one is shown as its file (its
 * name, kind and size) with a way to open it full size, and is fetched only when somebody does.
 *
 * Pictures go up to 100MB on an install with an object store, and a thumbnail is drawn from the
 * whole file: drawing every picture would cost each reader that much on first paint. Set to the
 * image limit every install had before (`MAX_IMAGE_BYTES`), so every picture drawn in place before
 * larger ones were allowed is still drawn in place.
 */
export const LARGEST_PICTURE_DRAWN_INLINE = MAX_IMAGE_BYTES;

/**
 * How large an attached file of each kind may be, in bytes, as one server answers it.
 *
 * THE CONSTANTS ABOVE ARE THE DEFAULT, NOT THE ONLY ANSWER. A server may take larger files, and
 * says so in the API's `deployment` (`attachmentLimits`). The composer refuses at pick time with the
 * server's numbers, and the server refuses again on arrival with the same ones, so the two refusals
 * still agree: they are one answer read from one place, now the server rather than this file.
 *
 * What reaches the model is a separate limit and is the server's alone. A file larger than a model
 * provider takes is still stored and downloadable; the server hands the model what it can read, or a
 * note saying the file is too large for it to view.
 */
export type AttachmentLimits = {
  /** An image. */
  imageBytes: number;
  /** A document whose text the server reads out (a PDF, or a Word, Excel or PowerPoint file). */
  documentBytes: number;
  /** Text, and any file OpenBot doesn't read (kept as a download). */
  fileBytes: number;
};

/** The limits a server that does not publish its own takes: the constants above. */
export const DEFAULT_ATTACHMENT_LIMITS: AttachmentLimits = {
  imageBytes: MAX_IMAGE_BYTES,
  documentBytes: MAX_DOCUMENT_BYTES,
  fileBytes: MAX_FILE_BYTES,
};

/**
 * The limits a server published, read field by field.
 *
 * Absent reads as today's numbers: an older server publishes nothing and takes exactly the defaults,
 * so assuming more would have the composer pass files that server then refuses. A field that is not
 * a positive whole number is read the same way, rather than as a limit of zero that refuses every
 * file or one of infinity that refuses none.
 */
export function attachmentLimitsFrom(published: unknown): AttachmentLimits {
  const fields =
    typeof published === "object" && published !== null
      ? (published as Record<string, unknown>)
      : {};
  const read = (key: keyof AttachmentLimits): number => {
    const value = fields[key];
    return typeof value === "number" && Number.isSafeInteger(value) && value > 0
      ? value
      : DEFAULT_ATTACHMENT_LIMITS[key];
  };
  return {
    imageBytes: read("imageBytes"),
    documentBytes: read("documentBytes"),
    fileBytes: read("fileBytes"),
  };
}

/** The largest file of any kind these limits take: the ceiling for a file whose kind is not known yet. */
export function largestAttachmentBytes(limits: AttachmentLimits): number {
  return Math.max(limits.imageBytes, limits.documentBytes, limits.fileBytes);
}

/**
 * A limit as a person reads it: megabytes, counted in 1,048,576 bytes as the limits are ("8MB",
 * "1MB", "100MB"). The composer's refusals, the server's refusals of an upload and of a Bot's sent
 * file, and its limit sentences (`files/limits.ts`) all say it from here, so they name the same
 * number.
 *
 * A limit that is not a whole megabyte (a server may set any) is said to a tenth of one ("1.5MB"),
 * one under a megabyte in kilobytes ("300KB"), and one under a kilobyte in bytes. Never rounded up:
 * "the limit is 2MB" beside a 1.8MB file refused at 1.5MB would be wrong about the file.
 */
export function formatAttachmentLimit(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);
  if (Number.isInteger(megabytes)) return `${megabytes}MB`;
  if (megabytes >= 1)
    return `${(Math.floor(megabytes * 10) / 10).toString()}MB`;
  const kilobytes = bytes / 1024;
  if (kilobytes >= 1) return `${Math.floor(kilobytes)}KB`;
  return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
}

/**
 * The refusal of a file with nothing in it: nothing to read and nothing to download. Said by the
 * composer when the file is picked and by the server's upload route, from here, so the two say the
 * same; the name first, in quotes, as the composer's and the upload route's refusals of one file are
 * (`refusalAfterName`).
 */
export function emptyFileRefusal(name: string): string {
  return `'${name}' is empty. Choose a file with something in it.`;
}

/**
 * How much extracted text may reach the model from one file.
 *
 * The real limit on a text attachment is tokens, not bytes: a one-megabyte file is a few hundred
 * thousand tokens and would fill the window on its own. 120,000 characters is roughly 30,000
 * tokens, which every model this deployment targets can hold alongside a conversation. Text past
 * this point is cut and the part says so, rather than being silently dropped.
 *
 * The server ends a cut part with a note (`truncationNote`, server/src/channels/attachment-parts.ts)
 * that says where it stopped, how long the file is, and how to read the rest with
 * `read_attachment`. The composer tells the person: a file whose SIZE IN BYTES exceeds this
 * constant is marked "may be cut" (`mayBeTruncatedForModel`), unless the server's Bots read the
 * whole file (`attachmentsReadWhole`). That direction is exact rather than approximate — UTF-8
 * spends at least one byte per code point, so a file of N bytes can never decode to more than N
 * characters — which makes `file.size > MAX_EXTRACTED_CHARACTERS` a warning that never fires on a
 * file that will arrive whole. It is deliberately a "may", since the same byte count is fewer characters in any script
 * that costs more than a byte each.
 */
export const MAX_EXTRACTED_CHARACTERS = 120_000;

/**
 * Whether a file of this many BYTES may reach the model truncated.
 *
 * Exact in the safe direction: UTF-8 decodes N bytes to at most N characters,
 * so `size <= MAX_EXTRACTED_CHARACTERS` cannot be cut, and `size > ...` may be
 * (fewer characters for multi-byte scripts, hence "may"). Callers show a
 * warning, never a refusal — the server still accepts and reads the prefix.
 */
export function mayBeTruncatedForModel(sizeBytes: number): boolean {
  return sizeBytes > MAX_EXTRACTED_CHARACTERS;
}

/**
 * EVERY KIND OF FILE OPENBOT READS, IN ONE LIST, AND THE ONE PLACE TO ADD ONE.
 *
 * What OpenBot reads from a file a person attaches or a Bot sends is read from here: the composer's
 * limits and refusals, the server's sniff and its refusals, the Bot's send tool, its description
 * and its refusal sentence. So the two can never read different files, and a kind added here is
 * added everywhere at once.
 *
 * ANY OTHER FILE IS STILL TAKEN, AS A FILE: a zip of results, a binary molecule file, an old .doc.
 * It is kept under the type its bytes show (a zip or a gzip by its signature) or `application/octet-stream`,
 * held to the limit for files, served back only as a download, and named to the model (its name,
 * type, size and attachment_id) without its bytes, which no model reads. Refusing it left a person
 * no way to hand the file to a Bot at all, not even for its computer to open. There are two
 * exceptions. A picture: an image is a picture to everybody who receives it, served inline and drawn
 * in place up to `LARGEST_PICTURE_DRAWN_INLINE`, so a picture this list does not name (an SVG, a HEIC
 * photo) is refused, never kept as a download nobody expected (`classifyAttachment`). And a file
 * named as one of the Office files below that isn't one, or that OpenBot can't open (a password,
 * macros, too large once unpacked): by the server's upload check when it isn't a zip at all, and by
 * its package check when it is a zip. Both say what to change.
 *
 * A row is the media type the server serves the file as, its kind (which decides its size limit and
 * how the model reads it), the name a person reads, and the extensions that claim it. A Bot's file
 * has no browser to name its type, so its extension is the claim; the bytes still decide.
 *
 * ADDING A ROW IS NOT ALL OF ADDING A TYPE. A type needs four things, and the row is one of them:
 *
 *   1. The row here, with the name a person reads (a document's name takes an "s" in a list, so
 *      "Word document" becomes "Word documents") and every extension that claims it.
 *   2. The server recognising it by its BYTES, never by its name or the client's word: images and
 *      PDFs by their signatures, text only when every byte is UTF-8, and an Office file only when it
 *      is a zip package whose `[Content_Types].xml` gives its main part the row's `mainPartType`.
 *   3. A way for the model to read it: a document's text is extracted on the server and handed on
 *      as text, cut at `MAX_EXTRACTED_CHARACTERS` and marked so, and a file whose text cannot be read
 *      reaches the model as a note saying so.
 *   4. An icon for the file's card in the app.
 *
 * Without all four, a row makes a file the composer reads as one kind and the server keeps as an
 * unread download, or one the server stores and the model cannot read. The test beside this file
 * pins today's set, so a change here is one somebody decided on.
 *
 * `image/svg+xml` is deliberately absent. An SVG is an image and can also carry script. Served inline
 * from this app's own origin, one pasted into a channel is stored XSS against everybody in it. Nobody
 * pastes an SVG expecting a model to read it, so it is refused at the door rather than sanitised.
 *
 * HTML IS TEXT, READ AND NEVER RENDERED. A page OpenBot made downloads as an `.html` file, and a
 * person attaches it back for the Bot to read, as its source. It carries script just as an SVG does,
 * and what keeps that script from running is the same rule every type here that is not an image
 * keeps: the server serves it back only as a download (`Content-Disposition: attachment`, `nosniff`,
 * and a sandboxing Content-Security-Policy), never inline and never as a page on this app's origin.
 * The model is handed its text, like any text file, named by the file's name. An SVG is still
 * refused, because an SVG is an image and images are the one kind served inline.
 *
 * A DEVELOPER'S TEXT FILES ARE TEXT TOO: a change as a diff (.diff, .patch), data and config (TSV,
 * YAML, TOML, XML, INI) and source code. Found when a Bot working on a pull request wanted to show
 * the person its change, read that a .diff was not on this list, renamed it .diff.txt and sent a
 * download nobody asked for. The server already took any UTF-8 file as plain text; what kept the
 * Bot from sending it was this list, which is what it is told it may send.
 *
 * SERVED AS PLAIN TEXT: a kind a browser would run or apply from this app's origin. A row's type is
 * the type the server serves the file as, and `Content-Disposition: attachment` does not stop
 * `<script src>` or `<link rel=stylesheet>`: with `nosniff` a browser runs a file as script only
 * when its type is a JavaScript type, and applies it as a stylesheet only when it is `text/css`. So
 * JavaScript and CSS are served as `text/plain`, which no browser runs, and XML too, which a browser
 * renders as a page that can carry script. Each is still a row of its own, so its name is in the
 * list a person and a Bot read; `acceptedFileTypeOf("text/plain")` is the plain text row, which comes
 * first.
 *
 * DOCUMENTS ARE READ, NEVER RENDERED. A PDF is accepted only when the bytes start with the PDF
 * signature (`%PDF-`), or, for a file named as a PDF, have it within their first 1024 bytes, where
 * PDF readers look for it. A Word, Excel or PowerPoint file is accepted only in the Office Open XML form (.docx,
 * .xlsx, .pptx): a zip package naming its main part. The older binary forms (.doc, .xls, .ppt) and the
 * macro-enabled ones (.docm, .xlsm, .pptm) are not on the list; a macro-enabled package names a
 * different main part, so renaming one to .xlsx does not get it read: it is refused as a
 * macro-enabled file or a template. Every document is served back as
 * a download, never inline, like every type that is not an image.
 */
export const ACCEPTED_FILE_TYPES = [
  { mimeType: "image/png", kind: "image", name: "PNG", extensions: ["png"] },
  {
    mimeType: "image/jpeg",
    kind: "image",
    name: "JPEG",
    extensions: ["jpg", "jpeg"],
  },
  { mimeType: "image/gif", kind: "image", name: "GIF", extensions: ["gif"] },
  { mimeType: "image/webp", kind: "image", name: "WebP", extensions: ["webp"] },
  {
    mimeType: "application/pdf",
    kind: "document",
    name: "PDF",
    extensions: ["pdf"],
  },
  {
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    kind: "document",
    name: "Word document",
    extensions: ["docx"],
    mainPartType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
  },
  {
    mimeType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    kind: "document",
    name: "Excel workbook",
    extensions: ["xlsx"],
    mainPartType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
  },
  {
    mimeType:
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    kind: "document",
    name: "PowerPoint presentation",
    extensions: ["pptx"],
    mainPartType:
      "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
  },
  {
    mimeType: "text/plain",
    kind: "text",
    name: "text",
    extensions: ["txt", "text", "log", "ini", "cfg", "conf"],
  },
  {
    mimeType: "text/markdown",
    kind: "text",
    name: "Markdown",
    extensions: ["md", "markdown"],
  },
  { mimeType: "text/csv", kind: "text", name: "CSV", extensions: ["csv"] },
  {
    mimeType: "application/json",
    kind: "text",
    name: "JSON",
    extensions: ["json"],
  },
  {
    mimeType: "text/html",
    kind: "text",
    name: "HTML",
    extensions: ["html", "htm"],
  },
  /*
   * A developer's text files: a change as a diff, data and config, and source code. Each is text,
   * read and never rendered, and served back only as a download, like every text type above. The
   * types are the ones OpenAI's file search table gives these extensions, or the one the server's
   * upload path already names them by (Bun's table), where that is a type no browser runs.
   */
  {
    mimeType: "text/x-diff",
    kind: "text",
    name: "diff",
    extensions: ["diff", "patch"],
  },
  {
    mimeType: "text/tab-separated-values",
    kind: "text",
    name: "TSV",
    extensions: ["tsv"],
  },
  {
    mimeType: "text/yaml",
    kind: "text",
    name: "YAML",
    extensions: ["yaml", "yml"],
  },
  {
    mimeType: "application/toml",
    kind: "text",
    name: "TOML",
    extensions: ["toml"],
  },
  // Served as plain text, never as an XML type: see "SERVED AS PLAIN TEXT" above.
  { mimeType: "text/plain", kind: "text", name: "XML", extensions: ["xml"] },
  {
    mimeType: "application/x-sql",
    kind: "text",
    name: "SQL",
    extensions: ["sql"],
  },
  {
    mimeType: "text/x-python",
    kind: "text",
    name: "Python",
    extensions: ["py", "pyi"],
  },
  // Served as plain text, never as a JavaScript type: see "SERVED AS PLAIN TEXT" above.
  {
    mimeType: "text/plain",
    kind: "text",
    name: "JavaScript",
    extensions: ["js", "jsx", "mjs", "cjs"],
  },
  {
    mimeType: "application/typescript",
    kind: "text",
    name: "TypeScript",
    extensions: ["ts", "tsx", "mts", "cts"],
  },
  { mimeType: "text/x-golang", kind: "text", name: "Go", extensions: ["go"] },
  { mimeType: "text/x-rust", kind: "text", name: "Rust", extensions: ["rs"] },
  {
    mimeType: "text/x-java-source",
    kind: "text",
    name: "Java",
    extensions: ["java"],
  },
  { mimeType: "text/x-ruby", kind: "text", name: "Ruby", extensions: ["rb"] },
  { mimeType: "text/x-c", kind: "text", name: "C", extensions: ["c", "h"] },
  {
    mimeType: "text/x-c++",
    kind: "text",
    name: "C++",
    extensions: ["cpp", "cc", "cxx", "hpp", "hh"],
  },
  { mimeType: "text/x-csharp", kind: "text", name: "C#", extensions: ["cs"] },
  { mimeType: "text/x-php", kind: "text", name: "PHP", extensions: ["php"] },
  {
    mimeType: "application/x-sh",
    kind: "text",
    name: "shell script",
    extensions: ["sh", "bash", "zsh"],
  },
  // Served as plain text, never as a stylesheet: see "SERVED AS PLAIN TEXT" above.
  { mimeType: "text/plain", kind: "text", name: "CSS", extensions: ["css"] },
] as const satisfies readonly {
  mimeType: string;
  kind: "image" | "text" | "document";
  name: string;
  extensions: readonly string[];
  /**
   * An Office file's main part, as its package's `[Content_Types].xml` types it. The server takes a
   * zip as this file only when that part is in the package with exactly this type.
   */
  mainPartType?: string;
}[];

export type AcceptedFileType = (typeof ACCEPTED_FILE_TYPES)[number];

type MimeTypeOf<Kind extends AcceptedFileType["kind"]> = Extract<
  AcceptedFileType,
  { kind: Kind }
>["mimeType"];

/**
 * The media types of one kind, from {@link ACCEPTED_FILE_TYPES}, each once: several rows are served
 * as `text/plain`.
 */
function mimeTypesOf<Kind extends AcceptedFileType["kind"]>(
  kind: Kind,
): readonly MimeTypeOf<Kind>[] {
  return [
    ...new Set(
      ACCEPTED_FILE_TYPES.filter((type) => type.kind === kind).map(
        (type) => type.mimeType as MimeTypeOf<Kind>,
      ),
    ),
  ];
}

export const ACCEPTED_IMAGE_MIME = mimeTypesOf("image");

export const ACCEPTED_TEXT_MIME = mimeTypesOf("text");

/** Documents whose text the server extracts before the model sees them: PDF, Word, Excel and PowerPoint. */
export const ACCEPTED_DOCUMENT_MIME = mimeTypesOf("document");

/** The accepted Office types: each is a zip package, known by the main part it names. */
export type OfficeFileType = Extract<
  AcceptedFileType,
  { mainPartType: string }
>;

/**
 * The Office type whose package names this main part, or undefined for any other part type (a
 * macro-enabled workbook, a template, a slide show, or anything that is not an accepted Office file).
 * Compared as media types are, ignoring case and surrounding space.
 */
export function officeFileTypeOfMainPart(
  mainPartType: string,
): OfficeFileType | undefined {
  const wanted = mainPartType.trim().toLowerCase();
  return ACCEPTED_FILE_TYPES.find(
    (type): type is OfficeFileType =>
      "mainPartType" in type && type.mainPartType.toLowerCase() === wanted,
  );
}

/** The accepted Office type a media type names, or undefined for any other type. */
export function officeFileTypeOf(mimeType: string): OfficeFileType | undefined {
  const type = acceptedFileTypeOf(mimeType);
  return type && "mainPartType" in type ? (type as OfficeFileType) : undefined;
}

/** Whether a media type is one of the accepted Office types. */
export function isOfficeFileType(mimeType: string): boolean {
  return officeFileTypeOf(mimeType) !== undefined;
}

/** The accepted type a media type names, or undefined for one OpenBot does not read (kept as a `file`). */
export function acceptedFileTypeOf(
  mimeType: string,
): AcceptedFileType | undefined {
  const mediaType = mediaTypeOf(mimeType);
  return ACCEPTED_FILE_TYPES.find((type) => type.mimeType === mediaType);
}

/**
 * The type a file's name claims, for the server's sniff to corroborate. Blank for an extension no
 * accepted type has, which the sniff reads as a claim that names nothing.
 */
export function claimedTypeOfName(name: string): string {
  const dot = name.lastIndexOf(".");
  // A name that is only a dot and an extension (`.csv`) is claimed by it, as the server's upload
  // route claims a person's file (`claimedTypeOf`).
  if (dot === -1) return "";
  const extension = name.slice(dot + 1).toLowerCase();
  return (
    ACCEPTED_FILE_TYPES.find((type) =>
      (type.extensions as readonly string[]).includes(extension),
    )?.mimeType ?? ""
  );
}

/**
 * The picture a file's name says it is, for a picture OpenBot can't show: `image/svg+xml` for an
 * `.svg`, `image/heic` for a `.heic`, `image/tiff` for a `.tif`, and every other name in
 * {@link UNSHOWABLE_PICTURE_EXTENSIONS}. Blank for any other name.
 *
 * The server claims a person's upload by its name and refuses such a name whatever its bytes
 * (`claimedTypeOf`), and so does a Bot's file; the composer refuses it at pick time too, when the
 * browser names no type for it (`""`, `application/octet-stream`), rather than after the upload. Not
 * in {@link claimedTypeOfName}, which is the list of types OpenBot reads. A name that is only a dot
 * and an extension (`.heic`) is read by its extension, as the server reads it.
 */
export function unshowablePictureTypeOfName(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot === -1) return "";
  const extension = name.slice(dot + 1).toLowerCase();
  return Object.hasOwn(UNSHOWABLE_PICTURE_EXTENSIONS, extension)
    ? (UNSHOWABLE_PICTURE_EXTENSIONS[extension] ?? "")
    : "";
}

/**
 * THE PICTURES A PERSON EXPECTS DRAWN THAT OPENBOT CAN'T SHOW, by extension, with the type Bun's
 * table names each, which is what the server claims an upload of that name as (`claimedTypeOf`). An
 * SVG (which can carry script), the HEIF family (an iPhone photo, AVIF), BMP, TIFF, an icon and JPEG
 * 2000: a picture is drawn in place, and these can't be, so they are refused by name, with the
 * sentence that says what a picture has to be. Not JPEG XL: Bun's table doesn't know `.jxl`, so the
 * server claims nothing for it and keeps it as a download, and the composer does the same.
 *
 * ONLY THOSE. Bun's table names many formats that aren't pictures anybody expects to see as
 * `image/*`: a CAD drawing (`.dwg`, `.dxf`, which is text), a Photoshop file, a 3D model, an
 * astronomer's `.fits`. Each of those is kept as a download (or read, where it is text), as any
 * other file is: {@link classifyAttachment} refuses only the types here.
 */
export const UNSHOWABLE_PICTURE_EXTENSIONS: Readonly<Record<string, string>> = {
  avif: "image/avif",
  bmp: "image/x-ms-bmp",
  heic: "image/heic",
  heics: "image/heic-sequence",
  heif: "image/heif",
  heifs: "image/heif-sequence",
  ico: "image/x-icon",
  jp2: "image/jp2",
  jpg2: "image/jp2",
  svg: "image/svg+xml",
  svgz: "image/svg+xml",
  tif: "image/tiff",
  tiff: "image/tiff",
};

/**
 * The other names browsers give the pictures {@link UNSHOWABLE_PICTURE_EXTENSIONS} names, each with
 * the type that list gives the same format: `image/bmp` for a `.bmp`, `image/vnd.microsoft.icon` for
 * a `.ico`, `image/avif-sequence` for an animated AVIF. The composer refuses by a browser's type what
 * the server refuses by name, and says it as the same format.
 */
const UNSHOWABLE_PICTURE_ALIASES: Readonly<Record<string, string>> = {
  "image/bmp": "image/x-ms-bmp",
  "image/x-bmp": "image/x-ms-bmp",
  "image/vnd.microsoft.icon": "image/x-icon",
  "image/avif-sequence": "image/avif",
};

/** The picture types OpenBot refuses: every type {@link UNSHOWABLE_PICTURE_EXTENSIONS} names, and their aliases. */
const UNSHOWABLE_PICTURE_TYPES: ReadonlySet<string> = new Set([
  ...Object.values(UNSHOWABLE_PICTURE_EXTENSIONS),
  ...Object.keys(UNSHOWABLE_PICTURE_ALIASES),
]);

/**
 * What each picture OpenBot can't show is called, by the type `UNSHOWABLE_PICTURE_EXTENSIONS` gives
 * it. Every type that list names has a name here and no other, which the test beside this file
 * checks, so a picture added to or taken off the list can't leave the refusal or the tool
 * descriptions (`unshowablePicturesInWords`, send-file.ts) behind.
 */
export const UNSHOWABLE_PICTURE_NAMES: Readonly<Record<string, string>> = {
  "image/avif": "AVIF",
  "image/x-ms-bmp": "BMP",
  "image/heic": "HEIC",
  "image/heic-sequence": "HEIC",
  "image/heif": "HEIF",
  "image/heif-sequence": "HEIF",
  "image/x-icon": "ICO",
  "image/jp2": "JPEG 2000",
  "image/svg+xml": "SVG",
  "image/tiff": "TIFF",
};

/**
 * THE REFUSAL OF A PICTURE OPENBOT CAN'T SHOW, said by the composer when the file is picked
 * (`screenPickedFiles`) and by the server's upload route once it has the bytes, from here, so the
 * two say the same: the name first, in quotes (`refusalAfterName`), the format as a person knows it
 * ("BMP", "HEIC", never `image/x-ms-bmp`), and then what can be attached
 * ({@link attachableFilesSentence}), as every refusal of a file's type ends. An SVG is said as not
 * accepted, since it is a drawing that can carry script rather than a photo saved in the wrong format.
 */
export function unshowablePictureRefusal(
  name: string,
  mimeType: string,
): string {
  const mediaType = mediaTypeOf(mimeType);
  const canonical = Object.hasOwn(UNSHOWABLE_PICTURE_ALIASES, mediaType)
    ? (UNSHOWABLE_PICTURE_ALIASES[mediaType] ?? mediaType)
    : mediaType;
  const format = Object.hasOwn(UNSHOWABLE_PICTURE_NAMES, canonical)
    ? UNSHOWABLE_PICTURE_NAMES[canonical]
    : undefined;
  const problem =
    canonical === "image/svg+xml"
      ? "SVG files aren't accepted."
      : format
        ? `OpenBot can't show ${format} pictures.`
        : "OpenBot can't show this kind of picture.";
  return `'${name}' can't be attached. ${problem} ${attachableFilesSentence()}`;
}

/**
 * Words as one list reads them: "a, b or c". The one way every list built in shared/ is said, to the
 * person and to a model alike (here, and send-file.ts).
 */
export function eitherOf(words: readonly string[]): string {
  return words.length < 2
    ? words.join("")
    : `${words.slice(0, -1).join(", ")} or ${words[words.length - 1]}`;
}

/**
 * What OpenBot reads, as a person or a model reads it: "images (PNG, JPEG, GIF, WebP), PDFs, Word
 * documents, Excel workbooks, PowerPoint presentations, and text, Markdown, CSV, JSON, HTML, diff,
 * … or CSS files". Built from {@link ACCEPTED_FILE_TYPES}, so it never lists a kind OpenBot doesn't
 * read or leaves out one it reads. Any other file is taken too, as a download, and is not listed.
 */
export function acceptedFilesInWords(): string {
  const names = (kind: AcceptedFileType["kind"]) =>
    ACCEPTED_FILE_TYPES.filter((type) => type.kind === kind).map(
      (type) => type.name,
    );
  const images = names("image");
  const documents = names("document");
  const texts = names("text");
  const groups = [
    images.length > 0 ? `images (${images.join(", ")})` : "",
    ...documents.map((name) => `${name}s`),
    texts.length > 0 ? `${eitherOf(texts)} files` : "",
  ].filter(Boolean);
  if (groups.length < 2) return groups.join("");
  return `${groups.slice(0, -1).join(", ")}, and ${groups[groups.length - 1]}`;
}

/** The pictures OpenBot shows, as a person reads them: "PNG, JPEG, GIF or WebP". */
export function acceptedImagesInWords(): string {
  return eitherOf(
    ACCEPTED_FILE_TYPES.filter((type) => type.kind === "image").map(
      (type) => type.name,
    ),
  );
}

/**
 * The one line every refusal of a file's TYPE ends with, so the person learns what would have worked:
 * "OpenBot reads images (PNG, JPEG, GIF, WebP), PDFs, ... Any other file that isn't a picture can be
 * attached too, as a download." It ends the refusal of a picture OpenBot can't show, so the sentence
 * says what is read and that anything else but a picture is taken. Said by the composer and by the
 * server from here, so the two end the same. A file named as an Office file that isn't one is refused
 * too, in words of its own (`officeRefusalSentence`, server/src/channels/office-package.ts).
 */
export function attachableFilesSentence(): string {
  return `OpenBot reads ${acceptedFilesInWords()}. Any other file that isn't a picture can be attached too, as a download.`;
}

/**
 * A refusal as a list of refusals shows it, after the file's name: the sentence without the name it
 * starts with.
 *
 * Every refusal of one file, the composer's and the server's alike, is a whole sentence that starts
 * with the file's name in quotes ("'logo.svg' can't be attached. SVG files aren't accepted."), so it still
 * reads on its own wherever only the sentence is shown. A list that puts the name in front of each
 * line would say it twice ("logo.svg: 'logo.svg' can't ..."), so it shows what follows the name.
 * A sentence that does not start with the name is returned as it is.
 */
export function refusalAfterName(name: string, refusal: string): string {
  for (const quote of ["'", '"']) {
    const opening = `${quote}${name}${quote} `;
    if (name && refusal.startsWith(opening))
      return refusal.slice(opening.length);
  }
  return refusal;
}

/**
 * A document's kind as a size refusal names it, from the one list: one of them ("a PDF", "an Excel
 * workbook") for the composer's "too large for ...", and several ("PDFs", "Excel workbooks") for the
 * server's "the limit for ...". One function for both sides, so the two refusals name the same kind.
 * A type that is not a document on the list reads as a document in general.
 */
export function documentKindInWords(
  mimeType: string,
  form: "one" | "many",
): string {
  const type = acceptedFileTypeOf(mimeType);
  const name = type?.kind === "document" ? type.name : "document";
  if (form === "many") return `${name}s`;
  return `${/^[AEIOU]/i.test(name) ? "an" : "a"} ${name}`;
}

/**
 * THE MEDIA TYPE ON ITS OWN: LOWER CASE, PARAMETERS GONE, AN ALIAS READ AS THE LIST'S OWN NAME — AND
 * THE ONLY FORM ANYTHING HERE COMPARES.
 *
 * A `File`'s type is whatever produced it. Bun's constructor appends `;charset=utf-8` to
 * `text/plain` and `application/json`, and a browser does the same for some clipboard entries; RFC
 * 2045 makes the type case-insensitive besides, and while `new File(...)` ASCII-lower-cases what it
 * is given, a `File` this app never built — one off a drop or a clipboard — carries whatever its
 * source wrote. The server's `sniffMimeType` reads its claim through this function, so it applies
 * the same three steps before handing its answer to `classifyAttachment`.
 *
 * Exported because the composer needs the identical normalisation for a different reason: the SDK's
 * own `accept` check is a case-sensitive `file.type === filter`, so anything handed to it has to
 * have been through here first or the two gates disagree about the same file.
 */
export function mediaTypeOf(mimeType: string): string {
  const mediaType = mimeType.toLowerCase().split(";")[0].trim();
  // Its own entries only: a claim of `constructor` or `__proto__` is no alias, not Object's member.
  return Object.hasOwn(MEDIA_TYPE_ALIASES, mediaType)
    ? (MEDIA_TYPE_ALIASES[mediaType] ?? mediaType)
    : mediaType;
}

/**
 * Another name a computer gives a type on the list, read as the list's own. Linux's shared MIME
 * database calls a `.patch` `text/x-patch`, and Linux Chrome and Firefox report that, so a patch
 * picked there is the diff it is, held to the text limit and read as text.
 */
const MEDIA_TYPE_ALIASES: Readonly<Record<string, string>> = {
  "text/x-patch": "text/x-diff",
};

/**
 * CLAIMS THAT NAME NO FORMAT AT ALL, AND THE ONE COPY OF THAT LIST.
 *
 * A browser sends one of these for a file it has no mapping for — a `.txt` dragged out of an
 * editor, anything with an unfamiliar extension. Both sides have to treat them the same way and for
 * a while did not: `sniffMimeType` discards such a claim and reads the bytes, so the server accepts
 * the text file behind it, while the composer screened the claim alone and refused the same file at
 * pick time. That is the drift the note at the top of this file exists to prevent, so the list lives
 * here and `attachment-mime.ts` reads it from here rather than keeping its own.
 *
 * A blank claim, and anything not shaped like a MIME type, names nothing by the same reasoning.
 */
const MIME_NAMES_NOTHING: ReadonlySet<string> = new Set([
  "application/octet-stream",
  "binary/octet-stream",
  "application/unknown",
  "application/force-download",
]);

export function namesNoFormat(mimeType: string): boolean {
  const mediaType = mediaTypeOf(mimeType);
  return !mediaType.includes("/") || MIME_NAMES_NOTHING.has(mediaType);
}

/**
 * What OpenBot does with a file of a type: `image`, `text` and `document` are read (a picture shown,
 * words handed to the model); `file` is kept and served as a download but not read; and
 * `unsupported-image` is refused.
 */
export type AttachmentKind =
  | "image"
  | "text"
  | "document"
  | "file"
  | "unsupported-image";

/**
 * EVERY TYPE IS TAKEN BUT A PICTURE OPENBOT CAN'T SHOW. A picture is served inline and drawn in
 * place (up to `LARGEST_PICTURE_DRAWN_INLINE`; a larger one is a card that opens it), so a picture a
 * person expects drawn that this list does not name ({@link UNSHOWABLE_PICTURE_TYPES}: an SVG, which
 * can carry script; a HEIC photo, which most browsers can't draw) is refused as an image, and the
 * refusal names the real problem: that it is a picture OpenBot can't show, which tells somebody with
 * a HEIC photo what to do. Every other type the list does not read is a `file`, an `image/*` type no
 * person expects drawn among them (a CAD drawing, `image/vnd.dwg`): kept, downloaded, named to the
 * model, not read. The callers still refuse a `file` whose
 * name says it is a Word, Excel or PowerPoint file (the upload route and a Bot's sent file).
 *
 * THE MIME TYPE AND NOTHING ELSE, WHICH IS WHY THE FILENAME IS NO LONGER ASKED FOR. This took
 * `{ name, mimeType }` and read only the second, and the dead argument was not merely untidy: it
 * read as a promise that a file called `notes.txt` would be given the benefit of the doubt, which
 * is exactly the doubt the composer's callers had. It must not be kept, either. The server calls
 * this with the type `sniffMimeType` earned from the BYTES, and letting an extension override that
 * answer is how a binary blob named `.txt` — or an empty file, which sniffs to
 * `application/octet-stream` on purpose — would be stored and served from this origin as text.
 * Where a name does deserve the benefit of the doubt the door is `namesNoFormat`, and it is the
 * client's alone: it is asked of a claim nobody has corroborated yet, not of an answer the bytes
 * have already given.
 */
export function classifyAttachment(mimeType: string): AttachmentKind {
  // The media type is what decides here — see `mediaTypeOf`. Without this the composer refused a
  // file the server then accepted, which is the drift the note at the top of this file exists to
  // prevent.
  const mediaType = mediaTypeOf(mimeType);
  if ((ACCEPTED_IMAGE_MIME as readonly string[]).includes(mediaType)) {
    return "image";
  }
  if (UNSHOWABLE_PICTURE_TYPES.has(mediaType)) return "unsupported-image";
  if ((ACCEPTED_TEXT_MIME as readonly string[]).includes(mediaType)) {
    return "text";
  }
  if ((ACCEPTED_DOCUMENT_MIME as readonly string[]).includes(mediaType)) {
    return "document";
  }
  return "file";
}

/**
 * Whether a paste is an attachment or an ordinary text paste.
 *
 * Text wins whenever the clipboard carries words. A file is ours when there are none to prefer:
 * no text at all, or text that only names the files or gives a copied image's address (below).
 *
 * This is the one rule here that is NOT T3 Code's. Theirs claims an image even when text came with
 * it, on the reasoning that an image is unambiguously what was meant. It is not: copying a cell
 * from a spreadsheet, or a block from a word processor, puts an `image/png` rendering of the
 * selection on the clipboard ALONGSIDE the text. Under "an image always wins" that paste attached a
 * screenshot of the cell and typed nothing — verified in Chrome against the real app, not
 * theorised.
 *
 * A screenshot carries no text at all, so the case this rule exists for is untouched.
 *
 * DECLINING A PASTE IS NOT THE SAME AS THE TEXT BEING TYPED, AND FOR SOME SOURCES IT IS NOT WHAT
 * HAPPENS. This function only says "not ours". What the paste then does is PromptArea's rule, and
 * that rule is: if the clipboard carries an image AND the `text/html` is Microsoft Office markup —
 * it looks for `urn:schemas-microsoft-com:office`, a `ProgId` name, a `Mso` class, or an `mso-*`
 * property — the text is inserted and the image ignored. Anything else with an image on the
 * clipboard calls `onImagePaste` and RETURNS, having already called `preventDefault` and inserted
 * nothing.
 *
 * So the two halves of the spreadsheet case land differently, and it is worth being exact about
 * which is which:
 *
 *   - Word and Excel put Office markup in the `text/html`. Their text is typed. Handled.
 *   - Google Sheets, Numbers, and every other source that behaves like Office without being it,
 *     take the second branch. Their IMAGE is attached and THEIR TEXT IS NOT TYPED — the same
 *     outcome "an image always wins" gave, arrived at by a different route.
 *
 * That second bullet is a known defect and is being kept for now rather than fixed, so this comment
 * says so instead of implying the spreadsheet case is covered. Fixing it means teaching this rule
 * or PromptArea's the difference between an image that IS the selection and an image that merely
 * accompanies it, which no clipboard flag reports.
 *
 * TWO KINDS OF TEXT ARE NOT TEXT, AND THE FILES WIN OVER THEM. Both are the clipboard describing
 * the files it carries, not words somebody copied:
 *
 *   - THE FILES' OWN NAMES. A file copied in Finder or Explorer is offered to a page as the file AND
 *     as its name in `text/plain`, one line per file, by the browsers and webviews that pass the
 *     name through (Firefox before it filtered them, Electron apps, some Chromium builds: Mozilla
 *     bug 1699743, the Obsidian report "pastes file names from Finder instead of adding files").
 *     Text winning there typed `q3-report.pdf` into the box and attached nothing.
 *   - THE ADDRESS OF A COPIED IMAGE. Safari's Copy Image puts the picture on the clipboard with its
 *     URL as `text/plain`. Text winning there handed the paste to PromptArea's own rule, which
 *     attaches only the first image it finds.
 *
 * A spreadsheet cell is neither: its text is the cell, so it still wins over the picture of it.
 */
export function shouldClaimPaste(input: {
  kinds: readonly AttachmentKind[];
  plainText: string;
  /** The names of the files on the clipboard, in the order of `kinds`. */
  names?: readonly string[];
}): boolean {
  if (input.kinds.length === 0) return false;
  const text = input.plainText.trim();
  if (text.length === 0) return true;
  if (input.names && textIsOnlyFileNames(text, input.names)) return true;
  return (
    /^https?:\/\/\S+$/.test(text) &&
    input.kinds.every(
      (kind) => kind === "image" || kind === "unsupported-image",
    )
  );
}

/**
 * Whether every line of a clipboard's text names one of the files that came with it: the name
 * itself, a path ending in it (`/Users/sam/q3.pdf`, `C:\Users\sam\q3.pdf`), or a `file://` URL.
 */
function textIsOnlyFileNames(text: string, names: readonly string[]): boolean {
  const wanted = new Set(names.filter((name) => name.length > 0));
  if (wanted.size === 0) return false;
  const lines = text
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return lines.every((line) => {
    let path = line;
    if (/^file:\/\//i.test(path)) {
      try {
        path = decodeURIComponent(new URL(path).pathname);
      } catch {
        return false;
      }
    }
    const base = path.split(/[\\/]/).pop() ?? "";
    return wanted.has(base);
  });
}

/**
 * What a sent message carries instead of the bytes.
 *
 * This is an AG-UI `image`/`document` part with a URL source, NOT a part type of our own. AG-UI has
 * no reference member: `RunAgentInputSchema.parse` rejects `{type:"attachment"}` outright and the
 * runtime answers 400, verified against the installed 0.0.59 schema. The union is
 * `text | image | audio | video | document | binary`, and a source is `{type:"data"|"url"}` — there
 * is no `base64` literal and no `media_type` key anywhere.
 *
 * The URL is relative and is never fetched by a provider. `copilot.ts` swaps the source for
 * `{type:"data", value:<base64>}` as the run is built, which is what keeps the bytes out of the
 * stored thread while still putting the image in front of the model. `metadata` carries the id
 * because it is `z.unknown().optional()` and survives the parse; a sibling key would be silently
 * stripped.
 */
export type AttachmentSource =
  | { type: "data"; value: string; mimeType: string }
  | { type: "url"; value: string; mimeType?: string };

export type AttachmentPart = {
  type: "image" | "document";
  source: AttachmentSource;
  metadata?: {
    attachmentId: string;
    filename?: string;
    /** The file's size, so a reader can decide how to show it without fetching it. */
    sizeBytes?: number;
  };
};

/** The relative URL form stored in a sent message. Resolved server-side, never by a provider. */
export function attachmentUrl(attachmentId: string): string {
  return `/api/attachments/${attachmentId}`;
}
