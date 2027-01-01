import { type PointerEvent, type ReactNode, useRef, useState } from "react";
import { IconCheck, IconX } from "@/components/icons";
import { PhoneSheet } from "@/components/redesign-phone/phone-sheet";
import { PhoneSheetItem } from "@/components/redesign-phone/row-preview";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useDevicePreference } from "@/lib/sidebar-layout/device";
import {
  DRIVER_FILTER_LABEL,
  DRIVER_FILTERS,
  type DriverFilter,
} from "@/lib/sidebar-layout/subthread-sections";
import { ListIcon } from "./icons";
import { lastPressWasKey } from "./modality";

/** How long a section takes to open, and to fold. */
const OPEN_MS = 180;
const FOLD_MS = 145;

const reduced = () =>
  typeof matchMedia === "function" &&
  matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * ONE SECTION OF THE LIST: its heading, which folds it when it has rows, and the rows. A folded
 * section's rows can't be reached (inert) and it stays folded on this device, per list.
 */
export function Section({
  id,
  scope,
  section,
  title,
  count,
  filter,
  children,
  rowsRef,
  onRowsPointerDown,
}: {
  /** The heading's id; the rows are `${id}-rows`. */
  id: string;
  /** "home" or the Bot's id: each list folds its own sections. */
  scope: string;
  section: string;
  title: string;
  /** How many rows it has: a heading with none doesn't fold. */
  count: number;
  /** What sits at the end of the heading: the driver filter, on Subthreads. */
  filter?: ReactNode;
  children: ReactNode;
  rowsRef?: (element: HTMLDivElement | null) => void;
  /** A press on the rows: Pinned starts a drag with it. */
  onRowsPointerDown?: (event: PointerEvent<HTMLDivElement>) => void;
}) {
  const [folded, setFolded] = useDevicePreference<boolean>(
    `folded:${scope}-${section}`,
    false,
    (value) => (typeof value === "boolean" ? value : undefined),
  );
  const rows = useRef<HTMLDivElement | null>(null);
  const open = !folded;

  const toggle = () => {
    const element = rows.current;
    const opening = folded;
    const from = element?.getBoundingClientRect().height ?? 0;
    setFolded(!folded);
    if (!element || reduced()) return;
    requestAnimationFrame(() => {
      const to = opening ? element.scrollHeight : 0;
      element.animate(
        [
          {
            height: `${from}px`,
            opacity: opening ? 0.2 : 1,
            visibility: "visible",
            overflow: "clip",
          },
          {
            height: `${to}px`,
            opacity: opening ? 1 : 0,
            visibility: "visible",
            overflow: "clip",
          },
        ],
        { duration: opening ? OPEN_MS : FOLD_MS, easing: "ease" },
      );
    });
  };

  return (
    <div className="chatSection" data-section={section}>
      <div className="listTitle">
        <h2 id={id}>
          {count > 0 ? (
            <button
              aria-controls={`${id}-rows`}
              aria-expanded={open}
              data-toggle-section=""
              onClick={toggle}
              type="button"
            >
              {title}
              <ListIcon.disclose aria-hidden="true" />
            </button>
          ) : (
            title
          )}
        </h2>
        {filter}
      </div>
      {count > 0 ? (
        // biome-ignore lint/a11y/useSemanticElements: a section's rows named by its heading; a <fieldset> is for form controls.
        <div
          aria-labelledby={id}
          className="chatRows"
          data-bucket={section}
          id={`${id}-rows`}
          inert={!open}
          onPointerDown={onRowsPointerDown}
          ref={(element) => {
            rows.current = element;
            rowsRef?.(element);
          }}
          role="group"
        >
          {children}
        </div>
      ) : (
        children
      )}
    </div>
  );
}

/**
 * The driver filter on the Subthreads heading: who drives the subthreads shown. Each choice says how
 * many it shows once that is known for certain.
 */
export function DriverFilterMenu({
  value,
  counts,
  choose,
  phone = false,
}: {
  value: DriverFilter;
  counts: () => Record<DriverFilter, number | null>;
  /** A new choice; `keyboard` when it was made from the keyboard. */
  choose: (next: DriverFilter, keyboard: boolean) => void;
  /** On a phone the choices come up in a sheet from the bottom, as the design's do. */
  phone?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [known, setKnown] = useState<Record<DriverFilter, number | null>>({
    you: null,
    bot: null,
    all: null,
  });
  if (phone)
    return (
      <>
        <button
          aria-description={DRIVER_FILTER_LABEL[value]}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label="Filter subthreads"
          className="chatFilter"
          data-driver-filter={value}
          onClick={() => {
            setKnown(counts());
            setOpen(true);
          }}
          type="button"
        >
          <ListIcon.filter aria-hidden="true" />
        </button>
        <PhoneSheet
          actions={
            <Button
              aria-label="Close"
              onClick={() => setOpen(false)}
              size="icon"
              type="button"
              variant="ghost"
            >
              <IconX />
            </Button>
          }
          className="driver-sheet"
          kind="form"
          onOpenChange={setOpen}
          open={open}
          title="Filter subthreads"
        >
          {/* The design's sheet (prototype openFilter): each choice, its count, a tick on the one shown. */}
          <div className="driver-choices">
            {DRIVER_FILTERS.map((choice) => (
              <PhoneSheetItem
                aria-pressed={choice === value}
                data-select-driver={choice}
                key={choice}
                onClick={(event) => {
                  setOpen(false);
                  if (choice !== value) choose(choice, event.detail === 0);
                }}
              >
                <span className="driver-label">
                  {DRIVER_FILTER_LABEL[choice]}
                </span>
                {known[choice] !== null ? (
                  <em className="driver-count">{known[choice]}</em>
                ) : null}
                <IconCheck aria-hidden="true" className="driver-tick" />
              </PhoneSheetItem>
            ))}
          </div>
        </PhoneSheet>
      </>
    );
  return (
    <DropdownMenu
      modal={false}
      onOpenChange={(next) => {
        if (next) setKnown(counts());
        setOpen(next);
      }}
      open={open}
    >
      <DropdownMenuTrigger
        aria-description={DRIVER_FILTER_LABEL[value]}
        aria-label="Filter subthreads"
        className="chatFilter"
        data-driver-filter={value}
        render={<button type="button" />}
      >
        <ListIcon.filter aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="driver-choices">
        <DropdownMenuRadioGroup
          onValueChange={(next) => {
            setOpen(false);
            if (next !== value) choose(next as DriverFilter, lastPressWasKey());
          }}
          value={value}
        >
          {DRIVER_FILTERS.map((choice) => (
            <DropdownMenuRadioItem key={choice} value={choice}>
              <span className="driver-label">
                {DRIVER_FILTER_LABEL[choice]}
              </span>
              {known[choice] !== null ? (
                <em className="driver-count">{known[choice]}</em>
              ) : null}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
