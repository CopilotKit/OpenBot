import { useState } from "react";
import { createRoot } from "react-dom/client";
import { IconInbox } from "@/components/icons";
import {
  dismissSwipeAction,
  pinSwipeAction,
  SwipeRow,
} from "@/components/redesign-phone/swipe-row";

/**
 * Phone list rows that swipe, as a page of their own for phone-swipe-row-browser.test.tsx: a
 * subthread's row (Pin), an Inbox row with a safe review action and Dismiss, and one with Dismiss
 * only, in a list that scrolls. Every action and every press on a row's own link is counted where
 * the test can read it (`window.swipeCalls`), and `window.swipeRerender()` draws the list again with
 * a new tick, as a live update does.
 */

type Calls = {
  pin: number;
  review: number;
  dismiss: number;
  dismissOnly: number;
  open: number;
  preview: number;
};

declare global {
  interface Window {
    swipeCalls: Calls;
    swipeRerender: () => void;
  }
}

window.swipeCalls = {
  pin: 0,
  review: 0,
  dismiss: 0,
  dismissOnly: 0,
  open: 0,
  preview: 0,
};
const count = (key: keyof Calls) => () => {
  window.swipeCalls[key] += 1;
};

function RowBody({ title, detail }: { title: string; detail: string }) {
  return (
    <a
      href={`/rows/${title.toLowerCase().replaceAll(" ", "-")}`}
      className="flex min-h-14 flex-col justify-center gap-0.5 px-4 py-2 text-foreground no-underline"
      onClick={(event) => {
        event.preventDefault();
        count("open")();
      }}
    >
      <span className="font-[550] text-[15px]">{title}</span>
      <span className="text-[13px] text-muted-foreground">{detail}</span>
    </a>
  );
}

function List() {
  const [tick, setTick] = useState(0);
  const [pinned, setPinned] = useState(false);
  window.swipeRerender = () => setTick((n) => n + 1);
  return (
    <main
      className="h-svh overflow-y-auto bg-background px-0 py-4"
      data-slot="list"
      data-tick={tick}
    >
      <ul className="m-0 flex list-none flex-col p-0">
        <li>
          <SwipeRow
            rowKey="subthread-1"
            kind="pin"
            enabled
            onPreview={count("preview")}
            end={pinSwipeAction({
              title: "Weekly report",
              pinned,
              onToggle: () => {
                count("pin")();
                setPinned((p) => !p);
              },
            })}
          >
            <RowBody title="Weekly report" detail={`Research · ${tick}`} />
          </SwipeRow>
        </li>
        <li>
          <SwipeRow
            rowKey="review-1"
            kind="review"
            enabled
            start={{
              label: "Review",
              description: "Review Expense report",
              icon: <IconInbox aria-hidden />,
              onActivate: count("review"),
            }}
            end={dismissSwipeAction({
              title: "Expense report",
              onDismiss: count("dismiss"),
            })}
          >
            <RowBody title="Expense report" detail="Finance · needs review" />
          </SwipeRow>
        </li>
        <li>
          <SwipeRow
            rowKey="review-2"
            kind="review"
            enabled
            end={dismissSwipeAction({
              title: "Travel booking",
              onDismiss: count("dismissOnly"),
            })}
          >
            <RowBody title="Travel booking" detail="Travel · finished" />
          </SwipeRow>
        </li>
        {Array.from({ length: 14 }, (_, n) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list of filler rows
          <li key={n}>
            <RowBody title={`Filler ${n + 1}`} detail="So the list scrolls" />
          </li>
        ))}
      </ul>
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<List />);
