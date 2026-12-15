import { useEffect } from "react";
import { toast } from "@/components/ui/toast";
import { clientRequest } from "@/lib/client";
import { apiUrl } from "@/lib/embed/config";
import { onAppleMobile } from "@/lib/web-push/browser";

/**
 * A FILE SAVED ON AN IPHONE OR IPAD GOES TO THE SHARE SHEET, NEVER OVER THE APP.
 *
 * Every Download in this app is a link with `download` on it: a file the Bot sent, a picture it made,
 * a link to a file in its words, a table as CSV, a code block, an artifact made into a file, an
 * export. In a browser on a computer that link saves the file. On an iPhone opened from the Home
 * Screen it doesn't: WebKit ignores `download` there and shows the file in place of the app, full
 * screen, with no Back, no Done and no Share, and the only way out is to close the app (WebKit
 * bug 236943, "File download link in PWA cannot be exited", moved to Apple's own tracker). Found in
 * dogfooding on 2026-12-13: Download on a PDF a Bot made opened "a page where there is no way to
 * download it". In a Safari tab the same press asks whether to download and files it under
 * Downloads, out of sight.
 *
 * So on an iPhone or iPad the file is read here and handed to the share sheet (`navigator.share`
 * with the file), which is how iOS saves a file: Save to Files, Save Image, AirDrop, Mail, any app.
 * It is how the native assistants hand over a file they made on iOS, and how other web apps fixed
 * the same trap (multica #11740, stripstream-librarian #71). Anywhere else the link does what it
 * always did, a download, and OpenBot Desktop still says where its downloads went.
 *
 * ONCE, FOR EVERY LINK, AT THE ROOT. One listener on the document reads every press of a download
 * link, ours and the ones Streamdown makes for a code block or a picture, so a Download added later
 * is covered without knowing about this. It listens in the bubble phase and stands down for a press
 * somebody already handled (`defaultPrevented`), as the drop guard in `routes/__root.tsx` does.
 * Only this app's own files are read: its origin, its API's (when embedded) and a file the page
 * made itself (`blob:`, `data:`). A download link to another site is left to the browser: it isn't
 * ours to read, and browsers ignore `download` on another site's address anyway.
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

/** The origins whose files are this app's to read: the page's, and its API's when embedded. */
function ownOrigins(): Set<string> {
  const own = new Set([location.origin]);
  try {
    own.add(new URL(apiUrl("/"), location.href).origin);
  } catch {
    // An embed configured wrongly says so on its first request; its files stay the browser's.
  }
  return own;
}

/** The download link a press is on, when it is one of this app's own files. */
function downloadLink(event: MouseEvent): HTMLAnchorElement | null {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  )
    return null;
  const link =
    event.target instanceof Element
      ? event.target.closest("a[download]")
      : null;
  if (!(link instanceof HTMLAnchorElement) || !link.href) return null;
  let address: URL;
  try {
    address = new URL(link.href);
  } catch {
    return null;
  }
  // A file the page made: one it kept (below), or one written into the address itself.
  if (address.protocol === "blob:")
    return madeHere.has(link.href) ? link : null;
  if (address.protocol === "data:") return link;
  return ownOrigins().has(address.origin) ? link : null;
}

/** The name a `Content-Disposition` gives, when the link named none. */
function dispositionName(header: string | null): string | undefined {
  if (!header) return undefined;
  const encoded = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header);
  if (encoded?.[1]) {
    try {
      return decodeURIComponent(encoded[1].trim());
    } catch {
      // Not percent-encoded after all: the plain name, if there is one.
    }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/.exec(header);
  return plain?.[1]?.trim() || undefined;
}

/** The last part of an address's path, for a file nobody named. */
function lastPart(href: string): string | undefined {
  try {
    const part = new URL(href).pathname.split("/").pop();
    return part ? decodeURIComponent(part) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * THE FILES THIS PAGE MADE ITSELF, BY THEIR `blob:` ADDRESS, until the page lets each one go.
 *
 * A file the page makes (a table's CSV, a code block's file, an export) is handed over the way
 * every library does it: an address for it (`URL.createObjectURL`), a link to it pressed, and the
 * address let go (`URL.revokeObjectURL`) as soon as the press returns. WebKit refuses to read an
 * address that was let go, even when the read began during the press ("WebKitBlobResource error
 * 1"), so the file is kept here, by its address, from the moment the address is made, and taken
 * during the press. This keeps nothing alive that the browser wasn't already keeping: it holds a
 * file exactly as long as its address does.
 */
const madeHere = new Map<string, Blob>();

/** How many mounted listeners want the files kept: the browser's own functions are back at none. */
let keepers = 0;
let browsers: Pick<typeof URL, "createObjectURL" | "revokeObjectURL"> | null =
  null;

/** Keeps each file the page makes an address for, until the address is let go; undone on return. */
function keepMadeFiles(): () => void {
  keepers += 1;
  if (!browsers) {
    const create = URL.createObjectURL;
    const revoke = URL.revokeObjectURL;
    browsers = { createObjectURL: create, revokeObjectURL: revoke };
    URL.createObjectURL = (object: Blob | MediaSource) => {
      const address = create.call(URL, object);
      if (object instanceof Blob) madeHere.set(address, object);
      return address;
    };
    URL.revokeObjectURL = (address: string) => {
      madeHere.delete(address);
      revoke.call(URL, address);
    };
  }
  return () => {
    keepers -= 1;
    if (keepers > 0 || !browsers) return;
    URL.createObjectURL = browsers.createObjectURL;
    URL.revokeObjectURL = browsers.revokeObjectURL;
    browsers = null;
    madeHere.clear();
  };
}

/** The file written into a `data:` address (RFC 2397), or undefined for any other address. */
function writtenIn(href: string): Blob | undefined {
  const parts = /^data:([^,]*?)(;base64)?,(.*)$/s.exec(href);
  if (!parts) return undefined;
  const type = parts[1] || "text/plain;charset=US-ASCII";
  const body = decodeURIComponent(parts[3] ?? "");
  if (!parts[2]) return new Blob([body], { type });
  const bytes = Uint8Array.from(atob(body), (each) => each.charCodeAt(0));
  return new Blob([bytes], { type });
}

/**
 * The file a link points at: one the page made, as it was made; one at a `data:` address, read from
 * it; anything else read with the session (`clientRequest`, which renews an embedded session as
 * every request does).
 */
async function readFile(
  href: string,
  named: string,
  made: Blob | undefined,
): Promise<File> {
  const here = made ?? writtenIn(href);
  if (here) return new File([here], named || "file", { type: here.type });
  const response = await clientRequest(
    href,
    { method: "GET" },
    `Couldn't get ${named || "that file"}. Try again in a moment.`,
  );
  const blob = await response.blob();
  const name =
    named ||
    dispositionName(response.headers.get("content-disposition")) ||
    lastPart(href) ||
    "file";
  return new File([blob], name, {
    type: blob.type || response.headers.get("content-type") || "",
  });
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

function couldNotSave(name: string, description?: string) {
  toast.add({
    title: `Couldn't save ${name}`,
    description: description || "Try again in a moment.",
    type: "error",
  });
}

/** The share sheet, from a press: Save to Files, Save Image, AirDrop, Mail, another app. */
async function share(file: File, fromNotice = false): Promise<void> {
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

/** Reads the link's file and hands it to the share sheet. */
async function saveBySharing(
  href: string,
  named: string,
  made: Blob | undefined,
): Promise<void> {
  let file: File;
  try {
    file = await readFile(href, named, made);
  } catch (error) {
    couldNotSave(named || "that file", (error as Error | null)?.message);
    return;
  }
  await share(file);
}

/** The listener: on an iPhone or iPad, a press of one of this app's download links shares the file. */
function heard(event: MouseEvent) {
  const link = downloadLink(event);
  if (!link) return;
  event.preventDefault();
  // Taken now, during the press: the page may let the address go the moment the press returns.
  void saveBySharing(
    link.href,
    link.getAttribute("download")?.trim() ?? "",
    madeHere.get(link.href),
  );
}

/** Saves every download through the share sheet on an iPhone or iPad, for as long as the app is open. */
export function useSaveOnPhone() {
  useEffect(() => {
    if (!savesBySharing()) return;
    const letGo = keepMadeFiles();
    document.addEventListener("click", heard);
    return () => {
      document.removeEventListener("click", heard);
      letGo();
    };
  }, []);
}

/** The same, for a page that is not the app's root (the artifacts host's). */
export function SaveOnPhone() {
  useSaveOnPhone();
  return null;
}
