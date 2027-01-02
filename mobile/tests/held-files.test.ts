/**
 * The files a person attaches on the phone reach the Bot with their message (src/held-files.ts).
 *
 * Found in dogfooding: photos attached on an iPhone uploaded, the message went, and the Bot said
 * nothing had arrived. The phone sends a message's text alone and the server holds its files, so
 * the phone may offer attaching only where the server sends what it holds with the message, and
 * may not send while a file is still on its way up. The conversation screen needs a phone to draw,
 * so the rules are checked here and the screen's source is read for where it uses them.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  attachingOffered,
  STILL_UPLOADING,
  sendWaitsOn,
} from "../src/held-files";

const source = (...path: string[]) =>
  readFileSync(join(import.meta.dir, "..", ...path), "utf8");

test("attaching is offered only where the server sends the files held for a message with it", () => {
  expect(attachingOffered({ attachmentsSentWithMessage: true })).toBe(true);
  // An older OpenBot says nothing, and sends the text alone.
  expect(attachingOffered({})).toBe(false);
  expect(attachingOffered({ attachmentsSentWithMessage: false })).toBe(false);
  // Not known yet: nothing is offered until it is.
  expect(attachingOffered(undefined)).toBe(false);

  // The conversation screen gives the message box its attach control only behind that answer, in
  // a conversation with one Bot and in a group alike.
  const screen = source("app", "conversation.tsx");
  expect(screen).toContain("const attaching = attachingOffered(deployment);");
  expect(screen).toMatch(
    /onAttach=\{\s*attaching\s*\?\s*\(from\) => void chatFiles\.attach\(from\)\s*:\s*undefined\s*\}/,
  );
});

test("Send waits while a picked file is still uploading, and says so", () => {
  expect(sendWaitsOn([])).toBeNull();
  expect(sendWaitsOn([{ uploading: false }, { uploading: false }])).toBeNull();
  expect(sendWaitsOn([{ uploading: false }, { uploading: true }])).toBe(
    STILL_UPLOADING,
  );

  // The Send button is held by the same rule, and so is a message sent from anywhere else on the
  // screen (an app's card carrying the task on), which would otherwise go without the file.
  expect(source("src", "components", "composer.tsx")).toContain(
    "sendWaitsOn(files) === null",
  );
  expect(source("app", "conversation.tsx")).toMatch(
    /const waiting = sendWaitsOn\(chatFiles\.files\);\s*if \(waiting\) \{\s*setError\(waiting\);\s*return;/,
  );
});

test("a photo from the library comes as a JPEG, not the iPhone's HEIC the server refuses", () => {
  // Every message box picks through the one picker (the chat's and Home's).
  expect(source("src", "pick-files.ts")).toContain(
    "preferredAssetRepresentationMode:\n        ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible",
  );
  expect(source("src", "chat-extras.ts")).toContain(
    "await pickFiles(from, files.length)",
  );
});
