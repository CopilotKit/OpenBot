import { type RefObject, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { MentionLabel } from "@/components/shared-chat/mention-label";
import { PERSON_MENTION } from "./draft";
import type { AgentOption } from "./triggers";

/**
 * PromptArea owns the non-editable buttons, their ids and all editing (including undo, replacing
 * a chip and copying @Name). It writes them itself, including when restoring a draft. Only replace
 * its text node, inside the button, with the same text and the mark a sent mention carries.
 */
export function DraftMentions({
  agents,
  box,
}: {
  agents: readonly AgentOption[];
  box: RefObject<HTMLFormElement | null>;
}) {
  const [chips, setChips] = useState<HTMLElement[]>([]);
  useEffect(() => {
    const editor = box.current?.querySelector(".prompt-area-editor");
    if (!editor) return;
    const read = () => {
      const next = Array.from(
        editor.querySelectorAll<HTMLElement>('[data-chip-trigger="@"]'),
      );
      setChips((before) =>
        before.length === next.length &&
        next.every((chip, i) => chip === before[i])
          ? before
          : next,
      );
    };
    read();
    // Only PromptArea's children. Typing in a text node and drawing the marks don't trigger it.
    const observer = new MutationObserver(read);
    observer.observe(editor, { childList: true });
    return () => observer.disconnect();
  }, [box]);
  return chips.map((chip) => {
    const id = chip.dataset.chipValue ?? "";
    const name = chip.dataset.chipDisplay ?? "";
    const person = id.startsWith(PERSON_MENTION);
    const bot = person
      ? undefined
      : agents.find((item) => !item.person && item.id === id);
    return createPortal(
      <span className="contents" ref={replaceLabel}>
        <MentionLabel
          bot={
            person
              ? undefined
              : { seed: bot?.avatarSeed ?? null, finish: bot?.finish }
          }
          name={name}
        />
      </span>,
      chip,
    );
  });
}

/** Keep the plain label until the replacement is on screen. Never touch the editor's text. */
function replaceLabel(mark: HTMLSpanElement | null) {
  const plain = mark?.previousSibling;
  if (plain?.nodeType === Node.TEXT_NODE) {
    mark?.parentElement?.setAttribute("aria-label", plain.textContent ?? "");
    plain.remove();
  }
}
