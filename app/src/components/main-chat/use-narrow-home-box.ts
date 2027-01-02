import { createElement, type ReactNode, useEffect, useState } from "react";
import type { ComposerMenuRow } from "@/components/channels/composer/message-options";
import { IconChip, IconShieldCheck } from "@/components/icons";

/**
 * The width of a message box's controls row at and under which the model and approvals leave it, as
 * the design's box does (`@container (max-width:588px)` on its composer stack, 10px in on each side
 * with a 1px edge: 566px of row). The same width as message-box.css's rule that moves them.
 */
export const NARROW_BOX_ROW = 566;

/** Which picker a press in the message options opens. */
type Picker = "model" | "approvals";

/**
 * THE DESIGN'S NARROW BOX, for the boxes that start something with the Home pill in them (Home, and a
 * new subthread's draft): when its controls row is no wider than {@link NARROW_BOX_ROW}, the model and
 * approvals leave the row for the message options (+) (prototype `#chatApp.atHome` at
 * `max-width:588px`). Their own buttons stay in the box, unseen (`BoxPickers`), for their menus to
 * open from when a row in + asks (`opens`, each picker's `openRequest`). A conversation's box keeps
 * them, as the design's phone box does: the Bot switcher leaves its row instead, and the model is a
 * pill of its name (phone-composer-pickers-browser.test.tsx).
 *
 * Measured from inside the box (`pickersRef` on `BoxPickers`), so any page that draws the box gets the
 * same rule without a ref of its own; a box drawn again (a failed send put back) is measured again.
 */
export function useNarrowBox(on: boolean) {
  const [pickers, setPickers] = useState<HTMLElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  const [opens, setOpens] = useState<Record<Picker, number>>({
    model: 0,
    approvals: 0,
  });
  useEffect(() => {
    const box = pickers?.closest<HTMLElement>("[data-slot='composer']");
    if (!on || !box || typeof ResizeObserver === "undefined") {
      setNarrow(false);
      return;
    }
    const measure = () => {
      const row = box.querySelector<HTMLElement>("[data-slot='composer-bar']");
      setNarrow(
        row !== null && row.getBoundingClientRect().width <= NARROW_BOX_ROW,
      );
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [pickers, on]);
  const open = (picker: Picker) =>
    // After the options menu has closed and handed focus back, so the picker's menu keeps it.
    window.setTimeout(() =>
      setOpens((now) => ({ ...now, [picker]: now[picker] + 1 })),
    );
  /** The rows + gains while the box is narrow: Model and Approvals, where the box offers them. */
  const rows = (offered: { model: boolean; approvals: boolean }) =>
    narrow
      ? ([
          ...(offered.model
            ? [
                {
                  id: "model",
                  label: "Model",
                  icon: createElement(IconChip),
                  onSelect: () => open("model"),
                },
              ]
            : []),
          ...(offered.approvals
            ? [
                {
                  id: "approvals",
                  label: "Approvals",
                  icon: createElement(IconShieldCheck),
                  onSelect: () => open("approvals"),
                },
              ]
            : []),
        ] satisfies ComposerMenuRow[])
      : [];
  return { narrow, opens, rows, pickersRef: setPickers };
}

/**
 * The model and approvals in the box's row, unseen while the box is narrow (message-box.css
 * `home-pickers`), where + opens them (`useNarrowBox`).
 */
export function BoxPickers({
  box,
  children,
}: {
  box: ReturnType<typeof useNarrowBox>;
  children: ReactNode;
}) {
  return createElement(
    "span",
    {
      className: "contents",
      "data-narrow": box.narrow ? "" : undefined,
      "data-slot": "home-pickers",
      ref: box.pickersRef,
    },
    children,
  );
}
