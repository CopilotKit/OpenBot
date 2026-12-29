/**
 * A Bot sending a file from its computer to the person, into the conversation.
 *
 * The server pulls the file through the computer's governed download (the policy decides, an
 * approval rule may ask, the audit trail records it), checks it as it checks an upload, and stores it
 * as an attachment of the conversation. The answer carries the stored file, and the conversation
 * draws it as a card any member can open (app/src/lib/computers/sent-file.ts).
 *
 * The name and the description are the server's too, for the turns it runs itself: change them
 * together.
 */
import {
  ACCEPTED_FILE_TYPES,
  acceptedFilesInWords,
  acceptedImagesInWords,
  eitherOf,
  UNSHOWABLE_PICTURE_EXTENSIONS,
  UNSHOWABLE_PICTURE_NAMES,
} from "./attachments";

export const SEND_FILE_TOOL = "computer_send_file";

/**
 * The Office files OpenBot reads, by extension, as a model reads them: ".docx, .xlsx or .pptx".
 * Built from `ACCEPTED_FILE_TYPES`' rows with a `mainPartType`, the files the server checks as an
 * Office package. Exported for the test that pins the description to the list.
 */
export function officeExtensionsInWords(): string {
  return eitherOf(
    ACCEPTED_FILE_TYPES.filter((type) => "mainPartType" in type).map(
      (type) => `.${type.extensions[0]}`,
    ),
  );
}

/**
 * The pictures OpenBot can't show, as a model reads them: "AVIF, BMP, HEIC, HEIF, ICO, JPEG 2000, SVG
 * or TIFF". Built from `UNSHOWABLE_PICTURE_EXTENSIONS`, in its order, each format once; a type with no
 * name in {@link UNSHOWABLE_PICTURE_NAMES} is said by its extension rather than left out.
 */
export function unshowablePicturesInWords(): string {
  const names = Object.entries(UNSHOWABLE_PICTURE_EXTENSIONS).map(
    ([extension, type]) =>
      UNSHOWABLE_PICTURE_NAMES[type] ?? extension.toUpperCase(),
  );
  return eitherOf([...new Set(names)]);
}

/**
 * What a Bot may send is what a person may attach: any file but these. What OpenBot reads of it is
 * the one list in attachments.ts (`ACCEPTED_FILE_TYPES`), and any other file whose bytes are text;
 * any other file is delivered as a download. Refused: an empty file and one over the size limit for
 * its kind, as every file is; a picture OpenBot can't show (`UNSHOWABLE_PICTURE_EXTENSIONS`; any
 * other image format, a Photoshop file or a JPEG XL, is a download); a file named as a picture
 * OpenBot shows or a PDF whose bytes are neither (`misnamedClaim`, server/src/channels/upload-stream.ts);
 * a file named as a Word, Excel or PowerPoint file whose bytes are not that Office package (an older
 * .doc renamed .docx, or one saved with a password, which makes it an OLE file like an older one,
 * refused by `storeBotFile` with `oleRefusalSentence`, server/src/files/bot-files.ts); and a real
 * package OpenBot can't open (with macros, a template or a slide show, or too large once unpacked),
 * which the server checks as it checks an upload (`checkOfficePackage`,
 * server/src/channels/office-package.ts).
 *
 * The picture and Office lists are built from the shared lists, and both tools' descriptions say
 * them from here, so neither promises a file the server refuses for what it is. Each list is said in
 * brackets after the words it names, never after "a" or "an": the article would be right only for
 * the list's first name. Of the refusals only `send_file` makes, the ones a Bot can avoid up front
 * (contents written as text that aren't, a path given as the contents, and, for a Bot offered the
 * upload, a file uploaded as text that isn't) are said in its own description
 * (`sendFileContentsToolDescription`); the rest (both or neither of `content` and `fileId`, contents
 * that aren't base64, an upload it can't find, an argument it doesn't take beside a `fileId`, an
 * upload of text whose stored contents are gone) only in the answer to the call. An argument it
 * doesn't take beside the contents is dropped, as it always was, and the call logged.
 */
const SENDABLE_FILES = `You can send any file but these: an empty file; one over the size limit for its kind; a picture OpenBot can't show (${unshowablePicturesInWords()}); a file named as a picture OpenBot shows (${acceptedImagesInWords()}) or as a PDF that isn't one; and a file named ${officeExtensionsInWords()} that isn't really that Office file (an older .doc, .xls or .ppt renamed, which you send under its own extension instead) or that OpenBot can't open (one saved with a password or with macros, a template or a slide show, or one too large once unpacked). Any other image format, such as a Photoshop file or a JPEG XL picture, is sent as any other file is. OpenBot reads ${acceptedFilesInWords()}, and any other file whose contents are text; any other file is delivered as a download for the person, and isn't read.`;

export const SEND_FILE_TOOL_DESCRIPTION = `Send a file from your workspace to the person, into this conversation, where they and everyone in it can open and download it. Use this whenever you made a file for them (a chart, a report, a spreadsheet, a slide deck, a CSV, a PDF) instead of only saying where it is: they cannot reach your computer's files any other way. Give the path relative to your workspace, such as reports/august.pdf. ${SENDABLE_FILES} You are told whether it arrived. It shows in the conversation as a card with its own Download button; to link it in your words, link the url the answer gives, never its path on your computer, which nobody else can open. A file that isn't in your workspace goes with send_file instead, with its contents.`;

/**
 * A Bot sending a file it has the contents of, wherever it made it: its own machine, a connected
 * Bot's sandbox, or text it wrote out. Every Bot holds it on every run, whether or not it has an
 * OpenBot computer, and the server answers it: it stores the bytes exactly as it stores a file from
 * the computer (the same types, limits and checks), and answers in the same shape, so the
 * conversation draws the same card (app/src/lib/copilot/send-file-tool.tsx).
 *
 * WHY A SECOND TOOL, NOT A SECOND WAY TO CALL THE FIRST. `computer_send_file` names a path, and the
 * server pulls that path through the computer's governed download; it is offered only with the
 * computer. A Bot that works on its own machine has no such computer, and no path OpenBot can reach.
 * Folded into one tool, its path would mean nothing for most of the Bots that hold it, and its
 * offer could follow neither the computer nor every Bot. So the computer keeps its tool, and this one
 * carries the bytes.
 *
 * Found by a customer's connected Bot, which said it had "no file-attachment channel" and told the
 * person to pick the file up from a path on its machine.
 *
 * A `fileId` may stand in for the contents: the id of a file the Bot's harness uploaded to
 * `POST /api/agent-tools/files` (docs/agent-frameworks.md). Arguments stay in the run's history, so a
 * large file goes over HTTP once and only its id goes through the model. Only a Bot that holds a
 * callback token of its own is shown `fileId` and told so (`sendFileContentsToolDescription`): that
 * token is known to be its harness's, and the upload needs a token and the run's signed statement,
 * which only the harness holds, never a model. The server reads a `fileId` from any Bot's call, and
 * finds only this Bot's own unsent upload for the run's person, in that run's conversation, while
 * the person is still in it.
 */
export const SEND_FILE_CONTENTS_TOOL = "send_file";

/** How the contents are written: the text itself, or base64 for anything that isn't text. */
export const SEND_FILE_ENCODINGS = ["text", "base64"] as const;
export type SendFileEncoding = (typeof SEND_FILE_ENCODINGS)[number];

/**
 * The sentence only a Bot offered the upload is told (above). The upload is the harness's: it holds
 * the callback token and the run's signed statement, and the model holds neither, so the model is
 * never asked to make it, nor told of a token or a header: told to, it would try a request it can't
 * make. A harness that uploads names its own way in (a `path` argument, say);
 * docs/agent-frameworks.md says how a harness uploads. The upload keeps its name: a Bot is told so
 * before it calls (here, and in the schema's own text for fileId) and, when it gave another name,
 * after (the answer's `note`).
 */
const UPLOAD_INSTEAD =
  "A file on your own machine that your harness uploaded to OpenBot goes by the fileId it was given: pass that fileId instead of its contents. It is sent under the name it was uploaded under, so a name given with it isn't used. The upload is your harness's to make, with a credential you don't hold, so never make the upload yourself.";

/**
 * The text rule below, as the server holds an upload to it (`uploadRefusedAsText`,
 * server/src/files/send-file-tool.ts): told only to a Bot offered the upload. The bytes are the file
 * the harness uploaded, so the model is told to have the file itself uploaded, not to change an
 * encoding it never chose.
 */
const UPLOADED_AS_TEXT =
  "A file uploaded as text is held to the same rule: text uploaded under such a name, or the base64 of such a file uploaded as text, is refused; have the file itself uploaded.";

/**
 * `send_file`'s description for one Bot. `uploads`: the Bot holds a callback token of its own, so its
 * harness is known to hold what `POST /api/agent-tools/files` asks for, and its model is told a file
 * the harness uploaded goes by its fileId. Every other Bot is told of no upload, and sends the
 * contents: one proved only by a listed agent's token or the deployment-wide token can still reach
 * the address, but is not offered it.
 */
export function sendFileContentsToolDescription(options: {
  uploads: boolean;
}): string {
  const upload = options.uploads ? ` ${UPLOAD_INSTEAD}` : "";
  const uploadedAsText = options.uploads ? ` ${UPLOADED_AS_TEXT}` : "";
  return `Send a file you made to the person, into this conversation, where they and everyone in it can open and download it. Give its name with its extension, such as report.md or chart.png, and its whole contents: the text itself for a text file (Markdown, plain text, CSV, JSON, HTML), or the bytes in base64 with encoding "base64" for anything else (a PDF, a picture, a spreadsheet, a slide deck). \`content\` is the file itself, never a path or file name: OpenBot can't read your machine.${upload} Contents written as text (encoding "text", the default) are refused under the name of a file that is never text, such as a picture OpenBot shows (${acceptedImagesInWords()}), a PDF, an Office file (${officeExtensionsInWords()}), a sound or video file, or a zip, and, under a name of no type OpenBot reads, when they are the base64 of such a file: send those with encoding "base64".${uploadedAsText} Use this whenever you made a file for them anywhere OpenBot can't reach, such as on your own machine, or wrote one out yourself: the person can't open any path on your machine, so never tell them to pick a file up from one. For a file in your OpenBot computer's workspace, use ${SEND_FILE_TOOL} with its path instead. ${SENDABLE_FILES} You are told whether it arrived. It shows in the conversation as a card with its own Download button; to link it in your words, link the url the answer gives.`;
}

/** `send_file`'s description for a Bot not offered the upload: it sends the contents. */
export const SEND_FILE_CONTENTS_TOOL_DESCRIPTION =
  sendFileContentsToolDescription({ uploads: false });

/**
 * What the person reads when a Bot's file was refused as a picture OpenBot can't show: the pictures
 * it can. Its one caller is `storeBotFile` (`BOT_FILE_WORDS.unsupported`,
 * server/src/files/bot-files.ts). There a file named as a Word, Excel or PowerPoint file, a picture
 * OpenBot shows or a PDF that isn't one is refused only when its bytes make it a `file`
 * (`officeRefusalSentence` and `oleRefusalSentence`, server/src/channels/office-package.ts;
 * `misnamedFileSentence`, server/src/channels/upload-stream.ts), and a file refused here is an
 * `unsupported-image`, so it is never one of those.
 *
 * The verdict may come from the name alone: a file named as a picture in
 * `UNSHOWABLE_PICTURE_EXTENSIONS` is refused unless its bytes are a picture OpenBot shows or a PDF,
 * and a HEIC, HEIF or AVIF photo is refused by its bytes whatever it is called. So the sentence names
 * no extension to send the file under: a HEIC photo renamed .docx is still a picture, and would be
 * refused again. It says what a picture has to be.
 *
 * It starts with the name in quotes, as `oleRefusalSentence` and most of `officeRefusalSentence`'s
 * sentences do, so a list of refusals shows what follows the name (`refusalAfterName`). The misnamed
 * sentence (`misnamedFileSentence`), `officeRefusalSentence`'s that start "OpenBot can't open" (as
 * for a file that isn't a package at all), and the empty and too-large sentences of a Bot's file
 * (`BOT_FILE_WORDS`) don't start with the quoted name, so a list shows those whole. It names the
 * pictures OpenBot shows with no article before them, which would be right only for the list's
 * first name. Read by the person as well as the Bot, so it asks for no step only the Bot can take,
 * and it ends "Nothing was sent." as the other refusals of a Bot's file do.
 */
export function sendFileUnsupported(name: string): string {
  return `'${name}' can't be sent. A picture has to be ${acceptedImagesInWords()}. Nothing was sent.`;
}

/** The tools whose answer is a file the Bot sent, in the one shape the card reads. */
export function isSendFileTool(name: string): boolean {
  return name === SEND_FILE_TOOL || name === SEND_FILE_CONTENTS_TOOL;
}

/** What a surface with no conversation to send into answers. */
export const SEND_FILE_NO_CONVERSATION =
  "Files can only be sent in a conversation. Nothing was sent.";
