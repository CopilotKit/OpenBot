/**
 * The server's table of app action names (getShortenedToolNames), learned into the phone's naming
 * (./shared-copy/tool-name.js): what each shortened name stands for, and each action's own title. Read by ./tool-names.ts.
 */
import type { ShortenedToolNames } from "./api/generated/model";
import {
  knowShortenedToolNames,
  knowToolTitles,
} from "./shared-copy/tool-name";

/** Learns the server's answer into the phone's naming. Returns how many names and titles it learned. */
export function learnToolNames(body: Partial<ShortenedToolNames>): number {
  const names = body.names && typeof body.names === "object" ? body.names : {};
  const titles =
    body.titles && typeof body.titles === "object" ? body.titles : {};
  knowShortenedToolNames(names);
  knowToolTitles(titles);
  return Object.keys(names).length + Object.keys(titles).length;
}
