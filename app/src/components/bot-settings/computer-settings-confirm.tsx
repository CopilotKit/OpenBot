import { type ReactNode, useEffect, useRef } from "react";
import { Button } from "@/components/ui/button";
import type { AgentProfile } from "@/lib/agents/queries";
import { finishAttributes } from "@/lib/finish";
import { failureSaid } from "@/lib/load-failure";

/**
 * The design's question in the page (`.pcConfirmInline`), in place of the row it is about: what it
 * asks, what happens, then the change (in the Bot's colour) and Cancel. A refusal stays in it with the
 * server's words. It takes focus from the row it replaced, so the question is what is read next.
 */
export function Confirm({
  bot,
  title,
  children,
  action,
  pending,
  error,
  onConfirm,
  onCancel,
}: {
  bot: AgentProfile;
  title: string;
  children: ReactNode;
  action: string;
  pending: boolean;
  error: Error | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const box = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
  }, []);
  return (
    <fieldset
      className="computer-settings-confirm"
      ref={box}
      tabIndex={-1}
      {...finishAttributes(bot.avatarSeed, bot.finish)}
    >
      {/* Names the question; the same words are drawn as its heading. */}
      <legend className="sr-only">{title}</legend>
      <b aria-hidden>{title}</b>
      <p className="computer-settings-said">{children}</p>
      {error ? (
        <p className="computer-settings-refused" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
      <div>
        <Button
          className="computer-button"
          data-primary=""
          disabled={pending}
          onClick={onConfirm}
          size="sm"
        >
          {action}
        </Button>
        <Button
          className="computer-button"
          data-quiet=""
          disabled={pending}
          onClick={onCancel}
          size="sm"
          variant="ghost"
        >
          Cancel
        </Button>
      </div>
    </fieldset>
  );
}
