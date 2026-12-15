import type { Attachment } from "@copilotkit/react-core/v2";
import { useCallback, useEffect, useRef } from "react";

/**
 * WHICH `File` EACH UPLOADING TILE IS, SO THE TILE CAN SHOW HOW FAR IT HAS GOT AND STOP IT.
 *
 * The SDK makes a placeholder for each file handed to `processFiles`, with an id of its own, and
 * calls `onUpload` with the `File` alone: it never says which placeholder a call is for. What it
 * does keep is the order. Every placeholder is appended to the attachments in the order its file
 * was handed over, with that file's name and size. So each file is noted here as it is handed over
 * (`willProcess`), and the next new placeholder with its name and size is that file
 * (`fileOf`). A file the SDK turned away makes no placeholder; it is passed over by the name and
 * size of the next one, and let go once nothing is uploading.
 */
export function usePlaceholderFiles(attachments: readonly Attachment[]): {
  willProcess: (files: readonly File[]) => void;
  fileOf: (attachment: Attachment) => File | undefined;
} {
  const waiting = useRef<File[]>([]);
  const known = useRef(new Map<string, File>());

  const willProcess = useCallback((files: readonly File[]) => {
    waiting.current.push(...files);
  }, []);

  /*
   * Called while drawing, for each attachment in order. It only ever adds what is certain (a new
   * placeholder and the first file it can be), so drawing twice changes nothing.
   */
  const fileOf = useCallback((attachment: Attachment): File | undefined => {
    const seen = known.current.get(attachment.id);
    if (seen || attachment.status !== "uploading") return seen;
    const index = waiting.current.findIndex(
      (file) =>
        file.name === attachment.filename && file.size === attachment.size,
    );
    if (index < 0) return undefined;
    const [file] = waiting.current.splice(index, 1);
    known.current.set(attachment.id, file);
    return file;
  }, []);

  // Nothing kept for a tile that has gone, nor, once nothing is uploading, for a file still waiting.
  useEffect(() => {
    const present = new Set(attachments.map((attachment) => attachment.id));
    for (const id of known.current.keys())
      if (!present.has(id)) known.current.delete(id);
    if (!attachments.some((attachment) => attachment.status === "uploading"))
      waiting.current = [];
  }, [attachments]);

  return { willProcess, fileOf };
}
