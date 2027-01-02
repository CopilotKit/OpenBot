import { appName } from "@openbot/shared/app-name";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { AppMark } from "@/components/chief-of-staff/sees-more";
import { IconChevronRight } from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { CheckInItem } from "@/lib/api/generated/model";
import { markCheckInItemOpenedMutationOptions } from "@/lib/check-in-items/mutations";
import { queryClient } from "@/query-client";
import "./finding-source.css";

/** The site a link goes to, for a source row with nothing else to name it by. */
function hostOf(link: string): string {
  try {
    return new URL(link).hostname.replace(/^www\./, "");
  } catch {
    return link;
  }
}

/**
 * A finding's source in a person's words: the app by its name (`appName`, the one naming rule), over
 * the site its link goes to. NEVER `sourceRef`: that is what the Bot read it with (a tool,
 * "gmail/search", an event's id, a staging seed's own key), which the row drew as its title ("openbot-
 * staging-seed:inbox:open" over "notion", seen in real use). No finding keeps the name of the page or
 * message it was found in, so the app and the site are what there is to say.
 */
export function sourceWords(
  item: Pick<CheckInItem, "sourceApp" | "sourceLink">,
): { app: string; where: string; under: string | null } {
  const named = item.sourceApp?.trim() ? appName(item.sourceApp.trim()) : null;
  const site = item.sourceLink ? hostOf(item.sourceLink) : null;
  return {
    app: named ?? "Source",
    where: named ?? site ?? "Where it was found",
    under: named ? site : null,
  };
}

/**
 * WHERE A FINDING CAME FROM, as the design's source row: the app, then the site ("Notion" over
 * "notion.so"), by `sourceWords`.
 *
 * With an excerpt (`item.excerpt`, what the Bot read there when it raised it, kept by the server
 * with secrets taken out), the row opens "{app} preview": that text, whole, under the source's
 * name, as the design's modal does, with a way on to the source itself where it has a link.
 * Without one it opens the source in its app, in a new tab, as it always did. With neither, nothing.
 */
export function FindingSource({ item }: { item: CheckInItem }) {
  const [open, setOpen] = useState(false);
  const { app, where, under } = sourceWords(item);
  const inside = (
    <>
      {item.sourceApp ? (
        <span aria-hidden="true" className="inbox-finding-app">
          <AppMark id={item.sourceApp} name={item.sourceApp} />
        </span>
      ) : null}
      <span className="inbox-finding-where">
        <b>{where}</b>
        {under ? <em>{under}</em> : null}
      </span>
    </>
  );
  if (item.excerpt)
    return (
      <div className="inbox-finding-source-box">
        <button
          aria-haspopup="dialog"
          className="inbox-finding-source inbox-finding-source-preview"
          data-source-preview=""
          onClick={() => setOpen(true)}
          type="button"
        >
          {inside}
          <span className="sr-only">(preview)</span>
          <IconChevronRight aria-hidden="true" />
        </button>
        <Dialog onOpenChange={setOpen} open={open}>
          <DialogContent className="shadow-dialog" showCloseButton={false}>
            <DialogHeader>
              <DialogTitle>{`${app} preview`}</DialogTitle>
            </DialogHeader>
            <article className="finding-source-preview">
              <h3 className="mb-2 font-medium">{where}</h3>
              {/* The excerpt keeps its own lines, as it read where the Bot found it. */}
              <p className="whitespace-pre-wrap text-muted-foreground">
                {item.excerpt}
              </p>
            </article>
            <DialogFooter>
              <DialogClose render={<Button type="button" variant="ghost" />}>
                Close
              </DialogClose>
              {item.sourceLink ? (
                // A real link, read out as one: a Button drawn as an anchor says "button".
                <a
                  className={buttonVariants()}
                  href={item.sourceLink}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  {`Open in ${app}`}
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              ) : null}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
    );
  if (!item.sourceLink) return null;
  return (
    <div className="inbox-finding-source-box">
      <a
        className="inbox-finding-source"
        href={item.sourceLink}
        rel="noreferrer"
        target="_blank"
      >
        {inside}
        <span className="sr-only">(opens in a new tab)</span>
        <IconChevronRight aria-hidden="true" />
      </a>
    </div>
  );
}

/**
 * Say once that the person opened this finding (markCheckInItemOpened), the first time its page
 * shows it to them. The server keeps the first opening, so a reload or a second tab changes nothing.
 * Only where the server keeps it: an item from a server from before has no `openedAt` at all.
 */
export function useMarkOpened(item: CheckInItem | undefined) {
  const mark = useMutation(markCheckInItemOpenedMutationOptions(queryClient));
  const said = useRef<string | null>(null);
  const { mutate } = mark;
  const id = item?.id;
  const opened = Boolean(item?.openedAt);
  const served = item ? "openedAt" in item : false;
  useEffect(() => {
    if (!id || opened || !served || said.current === id) return;
    said.current = id;
    mutate(id);
  }, [id, opened, served, mutate]);
}
