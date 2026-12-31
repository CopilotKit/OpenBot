import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  IconArchive,
  IconDots,
  IconPencil,
  IconPin,
  IconTrash,
} from "@/components/icons";
import { PhoneEdgeBack } from "@/components/redesign-phone/edge-back";
import {
  PhoneRowPreview,
  PhoneSheetItem,
  PhoneSheetRule,
} from "@/components/redesign-phone/row-preview";
import {
  pinSwipeAction,
  SwipeRow,
} from "@/components/redesign-phone/swipe-row";
import { finishAttributes } from "@/lib/finish";
import { useReadingHeader } from "@/lib/phone/reading-header";

/**
 * The phone shell's gestures, as pages of their own for phone-shell-browser.test.tsx:
 *
 * - `/subthread`: a subthread on a phone, its header and transcript as the conversation marks them
 *   (the reading header's layer and header, `data-phone-transcript`, a Back button marked
 *   `data-phone-back`), a wide table that scrolls across and a button in the transcript, in the
 *   Bot's saved finish (Lilac), with the swipe that goes Back;
 * - `/list`: a subthread's row that swipes to Pin and, held, shows its options with a preview.
 *
 * Everything pressed is counted where the test reads it (`window.shellCalls`).
 */

type Calls = {
  back: number;
  open: number;
  rowLink: number;
  rename: number;
  inTranscript: number;
};

declare global {
  interface Window {
    shellCalls: Calls;
  }
}

window.shellCalls = {
  back: 0,
  open: 0,
  rowLink: 0,
  rename: 0,
  inTranscript: 0,
};
const count = (key: keyof Calls) => () => {
  window.shellCalls[key] += 1;
};

const BOT = { name: "Engineering", seed: "engineering", finish: "lilac" };

const WORDS = Array.from(
  { length: 14 },
  (_, n) =>
    `Step ${n + 1}. All 82 integration tests passed on the release branch, and the flaky upload test held on three reruns before it was marked fixed.`,
);

function Subthread() {
  const scroller = useRef<HTMLDivElement | null>(null);
  const { layerProps, headerProps } = useReadingHeader(scroller);
  return (
    <div
      {...layerProps}
      {...finishAttributes(BOT.seed, BOT.finish)}
      className="flex h-svh flex-col bg-background"
      data-slot="subthread"
    >
      <header
        {...headerProps}
        className="flex h-[54px] shrink-0 items-center gap-1 px-2"
      >
        <a
          aria-label={`Back to ${BOT.name}`}
          className="inline-flex size-11 items-center justify-center"
          data-phone-back=""
          href="/main"
          onClick={(event) => {
            event.preventDefault();
            count("back")();
          }}
        >
          ‹
        </a>
        <h1 className="m-0 truncate font-[560] text-16">
          Integration test results
        </h1>
      </header>
      <div
        className="min-h-0 flex-1 overflow-y-auto"
        data-phone-transcript=""
        ref={scroller}
      >
        <div className="px-4 pb-8" data-phone-transcript-content="">
          <button
            className="mb-4 h-11 px-3"
            data-slot="in-transcript"
            onClick={count("inTranscript")}
            type="button"
          >
            Retry the failed job
          </button>
          <div className="mb-4 overflow-x-auto" data-slot="wide-table">
            <table className="w-[900px]">
              <tbody>
                <tr>
                  {Array.from({ length: 9 }, (_, n) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: fixed cells
                    <td className="h-24 w-24 border" key={n}>
                      Run {n + 1}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          {WORDS.map((words) => (
            <p className="my-3 text-16 leading-[1.55]" key={words}>
              {words}
            </p>
          ))}
        </div>
      </div>
      <PhoneEdgeBack />
    </div>
  );
}

function List() {
  const [pinned, setPinned] = useState(true);
  const [preview, setPreview] = useState<HTMLElement | null>(null);
  // `?open`: the options already open, for a look where no finger can hold (the iOS simulator).
  const [open, setOpen] = useState(
    new URLSearchParams(location.search).has("open"),
  );
  return (
    <main className="h-svh overflow-y-auto bg-background py-4" data-slot="list">
      <ul className="m-0 flex list-none flex-col p-0">
        <li>
          <SwipeRow
            end={pinSwipeAction({
              title: "Integration test results",
              pinned,
              onToggle: () => setPinned((p) => !p),
            })}
            enabled
            kind="pin"
            onPreview={(anchor) => {
              setPreview(anchor);
              setOpen(true);
            }}
            rowKey="subthread-1"
          >
            <a
              className="flex min-h-14 flex-col justify-center gap-0.5 px-5 py-2 text-foreground no-underline"
              href="/subthread"
              onClick={(event) => {
                event.preventDefault();
                count("rowLink")();
              }}
            >
              <span className="text-15">Integration test results</span>
              <span className="text-13 text-muted-foreground">Engineering</span>
            </a>
          </SwipeRow>
        </li>
        {Array.from({ length: 8 }, (_, n) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed filler rows
          <li className="flex min-h-14 items-center px-5" key={n}>
            Quarterly review {n + 1}
          </li>
        ))}
      </ul>
      <PhoneRowPreview
        anchor={preview}
        bot={BOT}
        onOpen={count("open")}
        onOpenChange={setOpen}
        open={open}
        status="9:56 AM"
        text="All 82 integration tests passed."
        title="Integration test results"
      >
        <PhoneSheetItem
          icon={<IconPin aria-hidden />}
          onClick={() => {
            setPinned((p) => !p);
            setOpen(false);
          }}
        >
          {pinned ? "Unpin" : "Pin"}
        </PhoneSheetItem>
        <PhoneSheetItem
          icon={<IconPencil aria-hidden />}
          onClick={() => {
            count("rename")();
            setOpen(false);
          }}
        >
          Rename
        </PhoneSheetItem>
        <PhoneSheetItem icon={<IconDots aria-hidden />}>
          All subthread options
        </PhoneSheetItem>
        <PhoneSheetRule />
        <PhoneSheetItem icon={<IconArchive aria-hidden />}>
          Archive
        </PhoneSheetItem>
        <PhoneSheetItem icon={<IconTrash aria-hidden />} tone="danger">
          Delete
        </PhoneSheetItem>
      </PhoneRowPreview>
    </main>
  );
}

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    location.pathname === "/subthread" ? <Subthread /> : <List />,
  );
