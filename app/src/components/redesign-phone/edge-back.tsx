import { useRef } from "react";
import { IconArrowLeft } from "@/components/icons";
import { useEdgeBack } from "@/lib/phone/edge-back";

/**
 * The swipe that goes Back in a subthread on a phone (lib/phone/edge-back.ts), and its cue: an
 * arrow in a glass circle that follows the finger in from the left edge and fills with the Bot's
 * colour once letting go would go back. PhoneShell draws it; it is hidden until a swipe starts and
 * is only a picture (the Back button it presses is the one a screen reader reaches).
 */
export function PhoneEdgeBack() {
  const cue = useRef<HTMLSpanElement | null>(null);
  useEdgeBack(cue);
  return (
    <span
      aria-hidden="true"
      className="phone-back-cue"
      data-phone-back-cue=""
      ref={cue}
    >
      <IconArrowLeft aria-hidden />
    </span>
  );
}
