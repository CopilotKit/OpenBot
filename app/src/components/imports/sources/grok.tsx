import type { ReactNode } from "react";
import { IconExternalLink } from "@/components/icons";

/**
 * How to get a Grok (grok.com) export, for the import screen to show above its upload.
 *
 * xAI's own data page, accounts.x.ai/data, is where every guide sends people (Grok's Settings >
 * Data Controls opens it too). Its Download makes a zip of JSON and the files the person uploaded.
 * xAI's FAQ (x.ai/legal/faq, checked 2026-12-08) says only to download from Settings > Data
 * Controls, with nothing about an email or how long it takes, so the steps promise neither. The zip
 * is uploaded as it came: the server finds the chats in it wherever they sit.
 */
export const GROK_DATA_PAGE = "https://accounts.x.ai/data";

export function GrokSourceSteps() {
  return (
    <div className="flex flex-col gap-3" data-source-steps="grok">
      <ol className="flex flex-col gap-2.5 text-sm">
        <SourceStep number={1}>
          <span className="flex flex-col gap-1">
            <span>Open your Grok data page and sign in.</span>
            <span>
              <ExternalLink href={GROK_DATA_PAGE}>
                Open accounts.x.ai/data
              </ExternalLink>
            </span>
          </span>
        </SourceStep>
        <SourceStep number={2}>
          Under Download account data, press Download.
        </SourceStep>
        <SourceStep number={3}>
          Upload the zip here as it came. You don't need to unzip it.
        </SourceStep>
      </ol>
      <p className="max-w-prose text-muted-foreground text-sm">
        Your conversations, the files you gave Grok and your Grok projects come
        over. Grok's export doesn't include its memory.
      </p>
    </div>
  );
}

/** One numbered step, drawn as the app's other step lists draw theirs. */
export function SourceStep({
  number,
  children,
}: {
  number: number;
  children: ReactNode;
}) {
  return (
    <li className="flex items-start gap-2.5">
      <span
        aria-hidden="true"
        className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-muted-foreground text-xs tabular-nums"
      >
        {number}
      </span>
      <span className="min-w-0 pt-px text-pretty">{children}</span>
    </li>
  );
}

/** A link that opens another site in a new tab, marked as one. */
export function ExternalLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      className="text-foreground underline underline-offset-4"
      href={href}
      rel="noreferrer"
      target="_blank"
    >
      {children}
      <IconExternalLink className="ml-0.5 inline size-3.5" />
    </a>
  );
}
