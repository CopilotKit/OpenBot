import type * as React from "react";
import type { ImportSourceInput } from "@/lib/api/generated/model";
import { ChatgptSourceSteps } from "./chatgpt";
import { ClaudeSourceSteps } from "./claude";
import { GrokSourceSteps } from "./grok";
import { GrokBotSourceSteps } from "./grok-bot";
import { MemoryPromptSourceSteps } from "./memory-prompt";

/**
 * THE PLACES A PERSON CAN IMPORT FROM, as the Import screen lists them.
 *
 * Each source is one entry here and one file beside this one holding its steps
 * (`sources/<id>.tsx`, a component with no props that says how to get the export). The Import screen
 * lists every entry in this order and gives each its own screen at /settings/import/<id>: its steps,
 * then, for a source that sends a file, the place to add it. A new source adds its file and one entry,
 * and nothing else on the screens changes.
 */
export type ImportSourceEntry = {
  /** Its address under /settings/import, and the `source` sent with its file. */
  id: ImportSourceInput;
  /** The assistant's name, as the person knows it: "ChatGPT". */
  name: string;
  /** The source screen's heading, where "Import from <name>" doesn't read. */
  title?: string;
  /** One sentence under the name: what comes over from there. */
  description: string;
  /** Its brand mark in `shared/marks/`, or null where none is kept. */
  mark: string | null;
  /** How to get the export: numbered steps, with a link to the place in that assistant. */
  Steps: React.ComponentType;
  /**
   * The file the screen takes, for a source that sends one: what the picker offers, and whether
   * several files come at once (a large Claude export comes as several zips). Files added together
   * are one import: the importer reads them all at once (`lib/imports/pack.ts`). Absent for a source
   * whose steps hold all they need, such as pasting an answer.
   */
  file?: { accept: string; multiple?: boolean };
};

export const IMPORT_SOURCES: readonly ImportSourceEntry[] = [
  {
    id: "chatgpt",
    name: "ChatGPT",
    description:
      "Bring your conversations, pictures and custom instructions from ChatGPT.",
    mark: "openai",
    Steps: ChatgptSourceSteps,
    file: { accept: ".zip,application/zip" },
  },
  {
    id: "claude",
    name: "Claude",
    description:
      "Bring your conversations, projects and memory from Claude. Projects become Bots.",
    mark: "claude",
    Steps: ClaudeSourceSteps,
    // A large Claude export comes as several zips.
    file: { accept: ".zip,application/zip", multiple: true },
  },
  {
    id: "grok",
    name: "Grok",
    description:
      "Bring your conversations, files and projects from Grok. Projects become Bots.",
    // Named alone: SpaceXSI gives no Grok mark for this use (shared/ai-provider-brands.ts).
    mark: null,
    Steps: GrokSourceSteps,
    file: { accept: ".zip,application/zip" },
  },
  {
    id: "grok-bot",
    name: "Grok Bot",
    description:
      "Bring your Bots with their skills, memory, connectors and routines from Grok Bot.",
    // Named alone: SpaceXSI gives no Grok mark for this use (shared/ai-provider-brands.ts).
    mark: null,
    Steps: GrokBotSourceSteps,
    // One file per Bot, a Bot's answer saved as text, or all of them in a zip.
    file: {
      accept: ".json,.txt,.zip,application/json,text/plain,application/zip",
      multiple: true,
    },
  },
  {
    id: "memory-prompt",
    name: "Memory from another assistant",
    title: "Import memory from another assistant",
    description:
      "Bring what any assistant remembers about you, and your custom instructions.",
    mark: null,
    // No file: its steps hold the prompt and the box the answer is pasted into.
    Steps: MemoryPromptSourceSteps,
  },
];

/** The entry for an address, or undefined for one no source has. */
export function importSource(id: string): ImportSourceEntry | undefined {
  return IMPORT_SOURCES.find((source) => source.id === id);
}
