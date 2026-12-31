import {
  DIVIDER_WORDS,
  type DividerLabel,
} from "@/lib/main-chat/unread-divider";

/** A hairline that fades in from the edge, as each side of the line draws it. */
const SIDE =
  "before:h-px before:flex-1 before:content-[''] before:bg-[linear-gradient(to_right,transparent,color-mix(in_srgb,currentColor_27%,transparent))] after:h-px after:flex-1 after:content-[''] after:bg-[linear-gradient(to_right,transparent,color-mix(in_srgb,currentColor_27%,transparent))] after:-scale-x-100";

/**
 * The line above the first thing the person hasn't read in a Bot's main chat: "New since you left"
 * when they come back to it, "New messages" when something arrived below while they were reading
 * further up. It stays where it is until they send (`nextDivider`).
 *
 * The handoff's `.newInMain`: 12px/17px at weight 520 in the softest text color, a hairline either
 * side fading in from the edges, 21px above and 16px below (15px and 12px on a small screen).
 */
export function UnreadDivider({ label }: { label: DividerLabel }) {
  const words = DIVIDER_WORDS[label];
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> can't hold the words the line shows; the handoff's line is a labelled separator.
    <div
      aria-label={words}
      className={`flex items-center gap-3 mt-[21px] mb-4 max-[600px]:mt-[15px] max-[600px]:mb-3 [@media(max-height:470px)]:mt-[15px] [@media(max-height:470px)]:mb-3 text-center text-[12px]/[17px] font-[520] tracking-[.005em] text-muted-foreground/80 ${SIDE}`}
      data-label={label}
      data-slot="unread-divider"
      role="separator"
    >
      {words}
    </div>
  );
}
