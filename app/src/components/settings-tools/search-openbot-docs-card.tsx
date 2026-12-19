import { useState } from "react";
import { IconArrowUpRight, IconBook } from "@/components/icons";
import { useOverflows } from "@/hooks/use-overflows";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
} from "@/lib/markdown";
import type { SettingsToolCardProps } from "./registry";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `search_openbot_docs`: what OpenBot's own docs say about a question that isn't a job on a screen
 * ("what's the difference between a routine and a goal", "why did my Bot ask me first"). `how_do_i`
 * draws the steps for a job; this draws the passages the docs answer with.
 *
 * Each passage is a section of a page: where it is (the page and the headings above it), its own
 * heading, a few paragraphs cut to a few lines with Show all, and Read more, which opens that heading
 * on the page in a new tab. Stacked, one under another, for the narrow chat column, in a list like
 * the one web search results are drawn in. A section read whole is drawn the same way, alone.
 */

type Passage = {
  id: string;
  document: string;
  headings: string[];
  text: string;
  link: string;
};

const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];

/** Only a web address leaves the card as a link. */
const webLink = (value: unknown): string =>
  typeof value === "string" && /^https:\/\//.test(value) ? value : "";

/** One result as the server sent it, or null where it doesn't read as one. */
function passageOf(
  value: unknown,
  textKey: "passage" | "text",
): Passage | null {
  if (!value || typeof value !== "object") return null;
  const one = value as Record<string, unknown>;
  const text = one[textKey];
  if (typeof one.id !== "string" || typeof text !== "string" || !text.trim())
    return null;
  return {
    id: one.id,
    document: typeof one.document === "string" ? one.document : "",
    headings: strings(one.headings),
    text,
    link: webLink(one.link),
  };
}

/** The passages a search answered with, and a section read whole with which part of it this is. */
export function docsAnswerOf(output: Record<string, unknown> | null): {
  results: Passage[];
  section: (Passage & { part: number; parts: number }) | null;
} {
  const results = (Array.isArray(output?.results) ? output.results : [])
    .map((value) => passageOf(value, "passage"))
    .filter((one): one is Passage => one !== null);
  const raw = output?.section;
  const section = passageOf(raw, "text");
  const numbers = (raw ?? {}) as Record<string, unknown>;
  return {
    results,
    section: section
      ? {
          ...section,
          part: typeof numbers.part === "number" ? numbers.part : 1,
          parts: typeof numbers.parts === "number" ? numbers.parts : 1,
        }
      : null,
  };
}

/** A passage's own heading: its deepest heading, or the page's title at the top of a page. */
const headingOf = (passage: Passage) =>
  passage.headings.at(-1) ?? passage.document;

/** Where a passage is: its page, then the headings over its own. */
const placeOf = (passage: Passage) =>
  [passage.document, ...passage.headings.slice(0, -1)]
    .filter(Boolean)
    .join(" › ");

/** The docs' words, as Markdown, cut to a few lines with Show all to read the rest. */
function PassageText({ text, cut = true }: { text: string; cut?: boolean }) {
  const [open, setOpen] = useState(false);
  const { ref, long } = useOverflows<HTMLDivElement>();
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <div
        className={`relative w-full min-w-0 ${cut && !open ? "max-h-28 overflow-hidden" : ""}`}
        data-passage
        ref={ref}
      >
        <div className="min-w-0 break-words text-foreground/80 text-sm [&_h1]:font-medium [&_h1]:text-sm [&_h2]:font-medium [&_h2]:text-sm [&_h3]:font-medium [&_h3]:text-sm [&_h4]:text-sm">
          <BotMarkdown
            components={markdownComponents}
            plugins={markdownPlugins}
          >
            {text}
          </BotMarkdown>
        </div>
        {long && !open ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-card to-transparent" />
        ) : null}
      </div>
      {long || open ? (
        <button
          aria-expanded={open}
          className="text-muted-foreground text-xs hover:text-foreground"
          onClick={() => setOpen(!open)}
          type="button"
        >
          {open ? "Show less" : "Show all"}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Read more: the passage's heading on its page, in a new tab. The look of the link every settings
 * card ends with (primary, small, medium weight), with the arrow the app's links out of OpenBot
 * carry in place of the chevron of a link to one of its own screens.
 */
function ReadMore({ href, about }: { href: string; about: string }) {
  return (
    <a
      aria-label={`Read more about ${about} in OpenBot's docs`}
      className="inline-flex items-center gap-0.5 self-start rounded-md font-medium text-primary text-xs underline-offset-2 outline-none hover:underline focus-visible:underline focus-visible:ring-3 focus-visible:ring-ring"
      data-read-more
      href={href}
      rel="noopener noreferrer"
      target="_blank"
    >
      Read more
      <IconArrowUpRight aria-hidden className="size-3.5" />
    </a>
  );
}

/** One passage: where it is, its heading, its words and Read more. */
function PassageEntry({
  passage,
  cut = true,
}: {
  passage: Passage;
  cut?: boolean;
}) {
  const place = placeOf(passage);
  const heading = headingOf(passage);
  return (
    <li
      className="flex min-w-0 flex-col gap-1.5 px-3 py-3"
      data-doc={passage.id}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        {place && place !== heading ? (
          <p className="truncate text-muted-foreground text-xs" data-place>
            {place}
          </p>
        ) : null}
        <h3 className="break-words font-medium text-sm">{heading}</h3>
      </div>
      <PassageText cut={cut} text={passage.text} />
      {passage.link ? <ReadMore about={heading} href={passage.link} /> : null}
    </li>
  );
}

export function SearchOpenBotDocsCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const { results, section } = docsAnswerOf(output);
  const question =
    typeof args.question === "string" && args.question.trim()
      ? args.question.trim().charAt(0).toUpperCase() +
        args.question.trim().slice(1)
      : null;
  if (section)
    return (
      <SettingsReadCard
        caption={
          section.parts > 1
            ? `From OpenBot's docs, part ${section.part} of ${section.parts}.`
            : "From OpenBot's docs."
        }
        icon={IconBook}
        state={state}
        title={headingOf(section)}
        wrapTitle
        {...(reason ? { reason } : {})}
      >
        <ul
          className="overflow-hidden rounded-lg border border-border"
          data-docs
        >
          <PassageEntry cut={false} passage={section} />
        </ul>
      </SettingsReadCard>
    );
  /*
   * TITLED WITH WHAT WAS DONE, NOT WITH THE QUESTION, as the leaders title a search: "Searched the
   * web" over its sources (ChatGPT, Claude), the query under it. Titled with the Bot's question, the
   * card claimed to answer it whatever the passages said. FOUND IN DOGFOODING (12 Dec 2026): "Does
   * Twitter or X only work on Grok, and why can't a Bot pull Twitter bookmarks?" stood over a
   * passage about routines, read as OpenBot's docs answering it.
   */
  const title =
    state === "running"
      ? "Searching OpenBot's docs"
      : state === "done"
        ? "Searched OpenBot's docs"
        : "OpenBot's docs";
  return (
    <SettingsReadCard
      caption={
        results.length === 0
          ? "Nothing found."
          : question
            ? `For “${question}”`
            : "From OpenBot's docs."
      }
      icon={IconBook}
      state={state}
      title={title}
      wrapTitle
      {...(reason ? { reason } : {})}
    >
      {results.length > 0 ? (
        <ul
          aria-label="From OpenBot's docs"
          className="divide-y divide-border overflow-hidden rounded-lg border border-border"
          data-docs
        >
          {results.map((passage) => (
            <PassageEntry key={passage.id} passage={passage} />
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground text-sm" data-no-docs>
          Nothing in OpenBot's docs matches this.
        </p>
      )}
    </SettingsReadCard>
  );
}
