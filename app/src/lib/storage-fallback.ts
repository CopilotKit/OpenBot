/*
 * Second, before anything else that reads storage is imported (main.tsx): where the browser refuses
 * this page its storage, `window.localStorage` and `window.sessionStorage` become storage held in
 * memory, so a library that reads them itself meets working storage, as our own code does through
 * @openbot/shared/browser-storage. Where the browser allows it, nothing changes.
 */
import { installStorageFallback } from "@openbot/shared/browser-storage";

installStorageFallback();
