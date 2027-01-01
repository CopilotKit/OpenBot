import type { ImportSourceInput } from "../api/generated/model";

/**
 * THE ASSISTANTS THE PHONE IMPORTS FROM, as the design's phone Import screen offers them: ChatGPT, Claude and Grok, a
 * segment each. Their steps are the web app's, word for word (app/src/components/imports/sources/), each from that
 * assistant's own help pages:
 *
 * - ChatGPT: help.openai.com, article 7260999. Settings > Data controls > Export data, in the app or on the web; an
 *   email (a text for an account with only a phone number) within 7 days, with a link that lasts 24 hours.
 * - Claude: support.claude.com, article 9450526. Settings > Privacy > Export data, a link by email that lasts 24 hours
 *   and may work only once.
 * - Grok: accounts.x.ai/data, Download account data.
 *
 * The phone sends one file. A large Claude export comes as several zips, which the web app packs into one before it
 * goes up; the phone says to add those from a computer.
 */

/** One numbered step: what to do, and the place in that assistant it opens, where there is one. */
export type SourceStep = {
  text: string;
  link?: { label: string; url: string };
};

export type PhoneImportSource = {
  /** The `source` sent with its file. */
  id: ImportSourceInput;
  /** The assistant's name, as the person knows it: "ChatGPT". */
  name: string;
  steps: SourceStep[];
  /** A line under the steps, where the assistant's own rules need saying. */
  note?: string;
};

/** ChatGPT's data controls, where Export data is. */
export const CHATGPT_DATA_CONTROLS =
  "https://chatgpt.com/#settings/DataControls";
/** Claude's privacy settings, where Export data is. */
export const CLAUDE_PRIVACY_SETTINGS =
  "https://claude.ai/settings/data-privacy-controls";
/** xAI's data page, where Grok's export is. */
export const GROK_DATA_PAGE = "https://accounts.x.ai/data";

export const PHONE_IMPORT_SOURCES: readonly PhoneImportSource[] = [
  {
    id: "chatgpt",
    name: "ChatGPT",
    steps: [
      {
        text: "In ChatGPT, open Settings, then Data controls.",
        link: {
          label: "Open ChatGPT's data controls",
          url: CHATGPT_DATA_CONTROLS,
        },
      },
      { text: "Under Export data, press Export, then confirm." },
      {
        text: "ChatGPT emails you a link when the export is ready. If your account uses only a phone number, it texts you instead. It can take up to 7 days.",
      },
      { text: "Download the zip file within 24 hours, and add it here." },
    ],
    note: "ChatGPT Business and Enterprise workspaces can't export by themselves. Ask your workspace owner.",
  },
  {
    id: "claude",
    name: "Claude",
    steps: [
      {
        text: "In Claude, open Settings, then Privacy.",
        link: {
          label: "Open Claude's privacy settings",
          url: CLAUDE_PRIVACY_SETTINGS,
        },
      },
      { text: "Press Export data. Claude emails you a link to download it." },
      {
        text: "Download it right away. The link lasts 24 hours and may work only once.",
      },
      { text: "Add the zip file here." },
    ],
    note: "A large export comes as several zip files. Add those together from OpenBot on your computer.",
  },
  {
    id: "grok",
    name: "Grok",
    steps: [
      {
        text: "Open your Grok data page and sign in.",
        link: { label: "Open accounts.x.ai/data", url: GROK_DATA_PAGE },
      },
      { text: "Under Download account data, press Download." },
      {
        text: "Upload the zip here as it came. You don't need to unzip it.",
      },
    ],
    note: "Your conversations, the files you gave Grok and your Grok projects come over. Grok's export doesn't include its memory.",
  },
];

/** The source for an id, or ChatGPT, the first, for one the phone doesn't offer. */
export function phoneImportSource(id: string | undefined): PhoneImportSource {
  return (
    PHONE_IMPORT_SOURCES.find((source) => source.id === id) ??
    (PHONE_IMPORT_SOURCES[0] as PhoneImportSource)
  );
}

/** The design's line over the steps: what to ask for, and what to choose here. */
export function sourceHint(source: Pick<PhoneImportSource, "name">): string {
  return `Request your ${source.name} data export. In OpenBot, choose the original ZIP file.`;
}

/** What the document picker offers: a zip, as the web app's picker accepts it. */
export const EXPORT_TYPES = [
  "application/zip",
  "application/x-zip-compressed",
] as const;
