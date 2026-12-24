import { useEffect } from "react";
import { clientRequest } from "@/lib/client";
import { saveInDesktop } from "@/lib/desktop/downloads";
import { desktopShell } from "@/lib/desktop/shell";
import { apiUrl } from "@/lib/embed/config";
import { couldNotSave, savesBySharing, share } from "@/lib/save-on-phone";

/**
 * EVERY DOWNLOAD IN THIS APP GOES THROUGH HERE.
 *
 * A Download in this app is a link with `download` on it, pressed by a person (a file the Bot sent,
 * a picture it made, a link to a file in its words, the file viewer's Download, Streamdown's own
 * Download on a code block or a picture) or by the page (a table as CSV, a diff, an artifact made
 * into a file, an export, the troubleshooting logs). The page's own go through `saveFile`, which
 * makes that link, so one listener on the document sees every press of every one, and a Download
 * added later is covered without knowing about this.
 *
 * Where the file goes depends on where the page is:
 *
 * - A browser on a computer: the link does what browsers do, a download into the browser's
 *   downloads. Nothing here touches it.
 * - An iPhone or iPad: the share sheet, never over the app (`save-on-phone.ts`).
 * - OpenBot Desktop: the page reads the file itself, the way it read it to show it (with the
 *   session), and hands the bytes to the desktop app, which writes them into Downloads and offers
 *   Show in Finder (`desktop/downloads.ts`, the desktop's `save_download`). Found in dogfooding on
 *   2026-12-15 (OpenBot Desktop 1.2.23 on OpenBot Cloud): Download on a picture a Bot made said
 *   "Couldn't download" while the same picture showed in its card. Left to the link, the window's
 *   web view hands the address to WebKit's own downloader, a process of its own that fetches the
 *   file again outside the page and never says why it gave up; it also saved a server's refusal
 *   (a 401, a 404) under the file's name and called it downloaded. A desktop app from before
 *   `save_download` still gets the link, as before.
 *
 * ONCE, AT THE ROOT. The listener is in the bubble phase and stands down for a press somebody
 * already handled (`defaultPrevented`), as the drop guard in `routes/__root.tsx` does. Only this
 * app's own files are read: its origin, its API's (when embedded) and a file the page made itself
 * (`blob:`, `data:`). A download link to another site is left to the browser: it isn't ours to
 * read, and browsers ignore `download` on another site's address anyway.
 */

/** On a link this module hands to the browser itself, which the listener leaves alone. */
const HANDED_TO_BROWSER = "data-openbot-browser-download";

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
  if (
    !(link instanceof HTMLAnchorElement) ||
    !link.href ||
    link.hasAttribute(HANDED_TO_BROWSER)
  )
    return null;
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
 * every request does, and refuses a server's error with the server's own words rather than saving
 * it as the file).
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

/** Hands a file the page already holds to the browser's own download, which nothing here takes. */
export function handToBrowser(file: File, doc: Document = document): void {
  const address = (browsers?.createObjectURL ?? URL.createObjectURL).call(
    URL,
    file,
  );
  const link = doc.createElement("a");
  link.href = address;
  link.download = file.name;
  link.rel = "noopener";
  link.style.display = "none";
  link.setAttribute(HANDED_TO_BROWSER, "");
  doc.body.append(link);
  link.click();
  link.remove();
  // Safari starts the download after the click returns; the address is let go once it has.
  setTimeout(
    () => (browsers?.revokeObjectURL ?? URL.revokeObjectURL).call(URL, address),
    60_000,
  );
}

/** The listener: a press of one of this app's download links, on a phone or in OpenBot Desktop. */
function heard(event: MouseEvent) {
  const phone = savesBySharing();
  if (!phone && desktopShell() === null) return;
  const link = downloadLink(event);
  if (!link) return;
  event.preventDefault();
  const named = link.getAttribute("download")?.trim() ?? "";
  // Taken now, during the press: the page may let the address go the moment the press returns.
  const reading = readFile(link.href, named, madeHere.get(link.href));
  if (phone) {
    void reading.then(
      (file) => share(file),
      (error: unknown) =>
        couldNotSave(named || "that file", (error as Error | null)?.message),
    );
    return;
  }
  void saveInDesktop(reading, named || "that file", (file) =>
    handToBrowser(file, link.ownerDocument),
  );
}

/**
 * Hands a file the page has or names to the person: the one way this app's code starts a download.
 * A link with `download`, pressed, as the person's own Download is, so the listener above routes it:
 * the browser's download, the share sheet, or OpenBot Desktop's Downloads. `doc` is the document the
 * page is in, for a page in a frame.
 */
export function saveFile(
  file: { name: string } & ({ blob: Blob } | { href: string }),
  doc: Document = document,
): void {
  const made = "blob" in file;
  const address = made
    ? (browsers?.createObjectURL ?? URL.createObjectURL).call(URL, file.blob)
    : file.href;
  // Kept by its address while the press is read, whatever the listener's state.
  if (made) madeHere.set(address, file.blob);
  const link = doc.createElement("a");
  link.href = address;
  link.download = file.name;
  link.rel = "noopener";
  link.style.display = "none";
  doc.body.append(link);
  link.click();
  link.remove();
  if (made)
    // Safari starts the download after the click returns; the address is let go once it has.
    setTimeout(() => {
      madeHere.delete(address);
      (browsers?.revokeObjectURL ?? URL.revokeObjectURL).call(URL, address);
    }, 60_000);
}

/** Routes every download, for as long as the app is open. */
export function useDownloads() {
  useEffect(() => {
    if (!savesBySharing() && desktopShell() === null) return;
    const letGo = keepMadeFiles();
    document.addEventListener("click", heard);
    return () => {
      document.removeEventListener("click", heard);
      letGo();
    };
  }, []);
}

/** The same, for a page that is not the app's root (the artifacts host's, a test's). */
export function Downloads() {
  useDownloads();
  return null;
}
