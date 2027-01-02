import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { type MouseEvent, useEffect, useRef } from "react";
import { IconChevronRight, IconCircleCheck, IconX } from "@/components/icons";
import { ItemDialog } from "@/components/items/item-page";
import { isNewTabPress } from "@/components/tasks-list/place-link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { useIsMobile } from "@/hooks/use-mobile";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { useListWords } from "@/lib/inbox/design-words";
import { closeItemBesideSheet } from "@/lib/item-dialog";
import { failureSaid } from "@/lib/load-failure";
import { setNeedsYouOpen, useNeedsYouOpen } from "@/lib/needs-you-panel";
import { groupTasksList } from "@/lib/tasks-list/groups";
import { tasksListQueryOptions } from "@/lib/tasks-list/queries";
import { EntryRow } from "./tasks-tab";

/**
 * NEEDS YOU, IN A FLOATING SHEET. What waits on the person from every Bot, in a sheet that floats in
 * from the right over a blurred page (`Sheet`, its inset variant): opened from its row at the top of
 * Conversations (`NeedsYouRow`) to act and closed again. A conversation stopped on the person says so
 * on its own row in Conversations, so nothing needs it held open beside a conversation.
 *
 * Each row says which Bot it came from and takes its answer on the right (`EntryRow`, compact). All
 * tasks has the rest: what is being handled and what is done. A phone gets it full width.
 *
 * It closes on Esc, a click on the page behind it, its ✕, and when an answer takes the person
 * somewhere (Review, Answer, Open, Work on it, All tasks), which it would otherwise cover.
 *
 * The count is the Tasks list's Needs you group (`groupTasksList`), the one its row counts.
 */
export function NeedsYouPanel() {
  const open = useNeedsYouOpen();
  const mobile = useIsMobile();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  // Going to another page closes it: it lies over the page, and would cover the one just opened.
  const lastPath = useRef(pathname);
  // Closed by any way at all: an item open beside it closes with it.
  useEffect(() => {
    if (!open) closeItemBesideSheet();
  }, [open]);
  useEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    setNeedsYouOpen(false);
  }, [pathname]);
  return (
    <Sheet onOpenChange={setNeedsYouOpen} open={open}>
      <SheetContent
        className={
          mobile
            ? "w-full gap-0 p-0"
            : "gap-0 overflow-hidden p-0 data-[side=right]:w-[460px] data-[side=right]:sm:max-w-[calc(100vw-1rem)]"
        }
        data-needs-you-panel=""
        onClickCapture={closeOnGoing}
        showCloseButton={false}
        side="right"
        variant={mobile ? "default" : "inset"}
      >
        <SheetDescription className="sr-only">
          What needs you, from all your Bots
        </SheetDescription>
        <PanelBody />
        {/* Nested in the sheet, so a press in it is not a press outside the sheet. */}
        <ItemDialog besideSheet />
      </SheetContent>
    </Sheet>
  );
}

/**
 * A press on a link in the sheet that goes somewhere in this tab closes it, whether or not it changes
 * the page. Closing only when the address moved left the sheet open over the very conversation it
 * pointed to: Review on an approval in the conversation already open did nothing (found in
 * dogfooding, 20 Dec 2026), and so did All tasks over All tasks. Every leader's panel closes on the
 * pick: Microsoft Teams' activity feed jumps to the message, and a modal drawer closes on the item
 * chosen (Material). A link that opens another tab, or a press held with a modifier, leaves it open.
 */
function closeOnGoing(event: MouseEvent<HTMLElement>) {
  if (isNewTabPress(event)) return;
  const link =
    event.target instanceof Element ? event.target.closest("a[href]") : null;
  if (!link || link.getAttribute("target") === "_blank") return;
  // Something a Bot found opens beside the sheet, which stays open (`ItemDialog`).
  if (link.hasAttribute("data-opens-item")) return;
  setNeedsYouOpen(false);
}

function PanelBody() {
  const list = useQuery(tasksListQueryOptions());
  const words = useListWords();
  const grouped = list.data ? groupTasksList(list.data.entries) : null;
  const needsYou = grouped?.needsYou ?? [];
  const now = grouped?.now ?? 0;
  /*
   * Two groups, so twelve rows don't read as one block: what a Bot is stopped on (a question, an
   * approval, a task, a paused run), each with its answer in sight, then what the Bots found for the
   * person to take up or let go, whose Work on it and dismiss show on hover.
   */
  const waiting = needsYou.filter((entry) => entry.kind !== "item");
  const found = needsYou.filter((entry) => entry.kind === "item");
  return (
    <>
      <div className="flex min-h-12 shrink-0 items-center gap-2 border-border border-b py-2 pr-2 pl-5">
        <SheetTitle className="flex min-w-0 flex-1 items-center gap-2 font-medium text-sm">
          {words.review}
          {needsYou.length > 0 ? (
            <span className="font-normal text-muted-foreground tabular-nums">
              {needsYou.length}
            </span>
          ) : null}
          {now > 0 ? <Badge variant="warning">{now} now</Badge> : null}
        </SheetTitle>
        <SheetClose
          render={
            <Button
              aria-label={`Close ${words.review}`}
              size="icon-sm"
              variant="ghost"
            />
          }
        >
          <IconX />
        </SheetClose>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {list.error ? (
          <p className="px-5 py-4 text-destructive text-sm" role="alert">
            Couldn't read what needs you. {failureSaid(list.error)}
          </p>
        ) : !list.data ? null : needsYou.length === 0 ? (
          <Empty className="py-16">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <IconCircleCheck />
              </EmptyMedia>
              <EmptyTitle>Nothing needs you</EmptyTitle>
              <EmptyDescription>
                Your Bots will put anything that needs your answer here.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="flex flex-col gap-4 p-2">
            <Group entries={waiting} title="Waiting on you" />
            <Group entries={found} title="Found by your Bots" />
          </div>
        )}
      </div>
      <Link
        className="flex shrink-0 items-center justify-between gap-2 border-border border-t py-3 pr-3 pl-5 text-muted-foreground text-sm hover:text-foreground"
        to="/chief-of-staff/tasks"
      >
        All tasks
        <IconChevronRight className="size-4" />
      </Link>
    </>
  );
}

function Group({
  title,
  entries,
}: {
  title: string;
  entries: TaskListEntry[];
}) {
  if (entries.length === 0) return null;
  return (
    <section aria-label={title}>
      <h3 className="flex items-center gap-1.5 px-2.5 pt-1 pb-1.5 font-medium text-muted-foreground text-xs">
        {title}
        <span className="tabular-nums">{entries.length}</span>
      </h3>
      <div className="flex flex-col gap-0.5">
        {entries.map((entry) => (
          <EntryRow compact entry={entry} key={entry.id} />
        ))}
      </div>
    </section>
  );
}
