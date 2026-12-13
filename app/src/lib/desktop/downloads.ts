import { useEffect } from "react";
import { toast } from "@/components/ui/toast";
import { desktopRefusalSaid, invokeDesktop } from "./queries";

/**
 * A FILE DOWNLOADED INSIDE OPENBOT DESKTOP, AND WHERE IT WENT.
 *
 * In a browser a download shows in the browser's own downloads. The Desktop window is a web view
 * with no downloads of its own: a file the page handed over (an artifact's Download, a sent file, a
 * picture, a table) was saved in Downloads and nobody was told. Seen on 2026-12-02 in OpenBot
 * Desktop 1.2.8: "click download, spinner spins, nothing happens… oh wait, they DID download to my
 * downloads folder… but it was silent".
 *
 * Once a download ends, OpenBot Desktop dispatches `openbot:download` on the window
 * (desktop/src-tauri/src/downloads.rs). The page says where the file went, with Show in Finder (or
 * File Explorer), or that it wasn't saved. The event names the file and its folder, never a path;
 * Show asks the desktop for the file it saved by the number the event gave (`show_download`).
 */
export const DESKTOP_DOWNLOAD = "openbot:download";

/** `openbot:download`'s detail, as OpenBot Desktop sends it (`downloads::Told`). */
export type DesktopDownload = {
  id: number;
  fileName: string;
  /** The folder's name: Downloads. */
  folder: string;
  saved: boolean;
  system: "macos" | "windows" | "linux";
};

/** What the button that shows the file is called on each system. */
export function showLabel(system: DesktopDownload["system"]): string {
  if (system === "macos") return "Show in Finder";
  if (system === "windows") return "Show in File Explorer";
  return "Show in folder";
}

function isDownload(detail: unknown): detail is DesktopDownload {
  const told = detail as Partial<DesktopDownload> | null;
  return (
    typeof told?.id === "number" &&
    typeof told.fileName === "string" &&
    typeof told.folder === "string" &&
    typeof told.saved === "boolean"
  );
}

/** Ask the desktop to show the file; a refusal is said, never dropped. */
async function show(download: DesktopDownload) {
  try {
    await invokeDesktop("show_download", { id: download.id });
  } catch (refusal) {
    toast.add({
      title: `Couldn't show ${download.fileName}`,
      description: desktopRefusalSaid(refusal) || "Try again in a moment.",
      type: "error",
    });
  }
}

/** Say what became of one download. */
export function tellDownload(download: DesktopDownload) {
  if (!download.saved) {
    toast.add({
      title: `Couldn't download ${download.fileName}`,
      description: "Try again in a moment.",
      type: "error",
    });
    return;
  }
  toast.add({
    title: `Downloaded ${download.fileName}`,
    description: download.folder
      ? `It's in your ${download.folder} folder.`
      : undefined,
    type: "success",
    // Long enough to reach for the button.
    timeout: 10_000,
    actionProps: {
      children: showLabel(download.system),
      onClick: () => void show(download),
    },
  });
}

/**
 * Listens for OpenBot Desktop's word on each download, for as long as the app is open. Cancelling
 * the event tells the desktop the page said it.
 */
export function useDesktopDownloads() {
  useEffect(() => {
    const heard = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      if (!isDownload(detail)) return;
      event.preventDefault();
      tellDownload(detail);
    };
    window.addEventListener(DESKTOP_DOWNLOAD, heard);
    return () => window.removeEventListener(DESKTOP_DOWNLOAD, heard);
  }, []);
}
