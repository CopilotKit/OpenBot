import {
  SurfaceView,
  useGenerativeUIRuntime,
} from "@copilotkit/react-core/v2/generative-ui/native";
import type { ReactNode } from "react";
import { IconAlertTriangle } from "@/components/icons";
import {
  newestCanvasSurface,
  rejectedParts,
  useSurfacesVersion,
} from "./canvas";

/**
 * What the canvas holds: the conversation's newest canvas answer, drawn as it streams, and what of it
 * couldn't be shown. No frame of its own: the panel is the frame.
 *
 * DRAWN WITH `SurfaceView`, NOT `GenerativeUISurface`. CopilotKit's `GenerativeUISurface` registers
 * its id as a target while it is mounted, with no description, and takes the target away when it
 * unmounts: open and closed, the canvas would have rewritten what every run is told about the canvas
 * (`CanvasHost` holds that), and closing it would have stopped offering it. It also comes from the
 * full generative UI entry, whose DOM catalog loads maplibre-gl, which OpenBot does not ship.
 */
export function CanvasPanel({
  threadId,
  after,
}: {
  threadId: string;
  /** The rows after the answer, in the new design's side panel (`CanvasAfterList`). */
  after?: ReactNode;
}) {
  const runtime = useGenerativeUIRuntime();
  useSurfacesVersion(runtime);
  const surface = newestCanvasSurface(runtime, threadId);
  const rejected = rejectedParts(surface);
  return (
    <div
      className="flex min-h-full flex-col gap-4 bg-background p-4 sm:p-5"
      data-slot="canvas"
      data-state={surface?.status === "streaming" ? "streaming" : "ready"}
    >
      {surface ? (
        <div
          className="flex min-w-0 flex-col"
          data-generative-ui-surface="canvas"
        >
          <SurfaceView surface={surface} />
        </div>
      ) : (
        <p className="py-8 text-center text-muted-foreground text-sm">
          Nothing in the canvas yet. When a Bot draws an analysis, it opens
          here.
        </p>
      )}
      {rejected.length > 0 ? <CouldNotShow reasons={rejected} /> : null}
      {surface ? after : null}
    </div>
  );
}

/** One line that part of the answer is missing, with the reasons one press away. */
function CouldNotShow({ reasons }: { reasons: readonly { reason: string }[] }) {
  return (
    <div
      className="flex items-start gap-2 rounded-lg border border-border border-dashed p-3 text-muted-foreground text-sm"
      data-slot="canvas-rejected"
      role="note"
    >
      <IconAlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p>
          {reasons.length === 1
            ? "One part of this answer couldn't be shown. The Bot is told what went wrong and can fix it."
            : `${reasons.length} parts of this answer couldn't be shown. The Bot is told what went wrong and can fix them.`}
        </p>
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer select-none">Details</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 break-words">
            {reasons.map((each, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the list is rebuilt whole, in order.
              <li key={index}>{each.reason}</li>
            ))}
          </ul>
        </details>
      </div>
    </div>
  );
}
