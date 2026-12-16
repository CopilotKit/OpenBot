import { toast } from "@/components/ui/toast";
import { onAppleMobile } from "@/lib/web-push/browser";

/**
 * A FILE SAVED ON AN IPHONE OR IPAD GOES TO THE SHARE SHEET, NEVER OVER THE APP.
 *
 * Every Download in this app goes through `downloads.ts`. In a browser on a computer it saves the
 * file. On an iPhone opened from the Home Screen a link with `download` doesn't: WebKit ignores
 * `download` there and shows the file in place of the app, full screen, with no Back, no Done and no
 * Share, and the only way out is to close the app (WebKit bug 236943, "File download link in PWA
 * cannot be exited", moved to Apple's own tracker). Found in dogfooding on 2026-12-13: Download on a
 * PDF a Bot made opened "a page where there is no way to download it". In a Safari tab the same
 * press asks whether to download and files it under Downloads, out of sight.
 *
 * So on an iPhone or iPad the file is read (`downloads.ts`) and handed here to the share sheet
 * (`navigator.share` with the file), which is how iOS saves a file: Save to Files, Save Image,
 * AirDrop, Mail, any app. It is how the native assistants hand over a file they made on iOS, and
 * how other web apps fixed the same trap (multica #11740, stripstream-librarian #71).
 *
 * THE PRESS CAN RUN OUT WHILE THE FILE IS READ. iOS opens the share sheet only from a person's
 * press, and reading a large file (or making an artifact into one) can outlast it. Then the file is
 * already here, and a notice says it is ready with a Save that opens the sheet from its own press.
 */

/** Whether this browser saves a file through the share sheet rather than as a download. */
export function savesBySharing(): boolean {
  return (
    onAppleMobile() &&
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function"
  );
}

/** Opens the file in a window over the app, for a file the share sheet won't take. */
function openBeside(file: File): boolean {
  const address = URL.createObjectURL(file);
  const opened = window.open(address, "_blank");
  // Read by then; a minute is long enough for a slow phone to start.
  setTimeout(() => URL.revokeObjectURL(address), 60_000);
  return opened !== null;
}

/** Says the file is ready, with a press of its own to hand it over. */
function offer(file: File, step: (file: File) => Promise<void>, label: string) {
  toast.add({
    title: `${file.name} is ready`,
    // Until used or closed: the person may have looked away while a large file was read.
    timeout: 0,
    actionProps: { children: label, onClick: () => void step(file) },
  });
}

/** Says a file couldn't be saved, and why when there is a why. */
export function couldNotSave(name: string, description?: string) {
  toast.add({
    title: `Couldn't save ${name}`,
    description: description || "Try again in a moment.",
    type: "error",
  });
}

/** The share sheet, from a press: Save to Files, Save Image, AirDrop, Mail, another app. */
export async function share(file: File, fromNotice = false): Promise<void> {
  if (!navigator.canShare({ files: [file] })) {
    if (!openBeside(file))
      offer(file, async (again) => void openBeside(again), "Open");
    return;
  }
  try {
    await navigator.share({ files: [file] });
  } catch (error) {
    const name = (error as { name?: string } | null)?.name;
    // The person closed the sheet: nothing to say.
    if (name === "AbortError") return;
    // The press ran out while the file was read: the file is here, and a press of its own opens it.
    if (name === "NotAllowedError" && !fromNotice) {
      offer(file, (again) => share(again, true), "Save");
      return;
    }
    // Refused even from its own press (a page in a frame that may not share): open it over the app.
    if (name === "NotAllowedError" && openBeside(file)) return;
    couldNotSave(file.name, (error as Error | null)?.message);
  }
}
