/**
 * What the phone kept on disk of OpenBot's answers, thrown away with the sign-in: who was signed in, and pictures from
 * chats, which app versions before this one kept (./held-images.ts asks for them so that they no longer are).
 *
 * iOS keeps answers in a folder named after the app in Library/Caches: small ones inside `Cache.db`, larger ones as
 * files in `fsCachedData`. On Android the renderer keeps pictures in `enrm_image_cache`. They are copies the app can
 * always ask for again. The folder is found by what is in it, as the app's name differs between builds.
 */
import { Directory, Paths } from "expo-file-system";

export function forgetKeptAnswers(): void {
  try {
    for (const folder of Paths.cache.list()) {
      if (!(folder instanceof Directory)) continue;
      if (folder.name === "enrm_image_cache") folder.delete();
      else
        for (const kept of folder.list())
          if (kept.name === "fsCachedData" || kept.name.startsWith("Cache.db"))
            kept.delete();
    }
  } catch {
    // The phone clears this folder on its own when it needs the space: what is gone already needs no deleting.
  }
}
