import { IconArrowLeft, IconX } from "@/components/icons";

/**
 * "Dismissed from review", with Undo, at the foot of the page. The status line says it to a screen
 * reader whole ("Dismissed … from review. Undo available.") and shows the short words.
 */
export function UndoBar({
  title,
  onUndo,
  onHold,
  onClose,
}: {
  /** Close the bar now; the dismissal stands. */
  onClose: () => void;
  /** What was dismissed. */
  title: string;
  onUndo: () => void;
  /** The pointer or focus came onto the bar (true) or left it (false). */
  onHold: (on: boolean) => void;
}) {
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the bar only notices the pointer and focus resting on it, to hold its clock; its buttons are the controls.
    <div
      className="inbox-undo"
      data-inbox-undo=""
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          onHold(false);
      }}
      onFocus={() => onHold(true)}
      onPointerEnter={() => onHold(true)}
      onPointerLeave={() => onHold(false)}
    >
      <p className="inbox-undo-said" role="status">
        <span aria-hidden="true">Dismissed from review</span>
        <span className="sr-only">
          Dismissed {title} from review. Undo available.
        </span>
      </p>
      <button className="inbox-act" onClick={onUndo} type="button">
        <IconArrowLeft aria-hidden="true" />
        Undo
      </button>
      <button
        aria-label="Dismiss message"
        className="inbox-glyph inbox-undo-close"
        onClick={onClose}
        type="button"
      >
        <IconX aria-hidden="true" />
      </button>
    </div>
  );
}
