import { IconCornerDownRight, IconX } from "@/components/icons";
import type { RedirectTarget } from "@/lib/requests/drawn-once";

/**
 * What stands over the message box while it tells a piece of work more (Redirect, lib/tasks/redirect.ts):
 * "Redirecting {title}", and Close, which keeps the draft. Drawn in the dock's own place and look, as
 * the dock's reply band to work that is running says it (`rd-reply`, request-dock.css), so the box
 * reads the same whichever way the person came to it.
 */
export function RedirectBand({
  target,
  onClose,
}: {
  target: RedirectTarget;
  onClose: () => void;
}) {
  return (
    <div className="rd-slot">
      <section
        aria-label={`Redirecting ${target.title}`}
        className="request-dock before:rounded-t-dock before:shadow-dock @max-[570px]:before:rounded-t-dock-narrow"
        data-editing
        data-slot="redirect-band"
      >
        <div className="rd-contents">
          <div className="rd-reply">
            <div className="rd-reply-address">
              <div className="rd-reply-to">
                <IconCornerDownRight aria-hidden />
                <span title={target.title}>
                  Redirecting <bdi>{target.title}</bdi>
                </span>
                <button
                  aria-label="Close and keep draft"
                  onClick={onClose}
                  title="Close and keep draft"
                  type="button"
                >
                  <IconX aria-hidden />
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
