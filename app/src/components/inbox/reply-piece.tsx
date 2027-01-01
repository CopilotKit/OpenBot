import { type FormEvent, useEffect, useState } from "react";
import { IconArrowUp } from "@/components/icons";
import { pressedKey } from "@/lib/hotkeys/hotkeys";

/**
 * THE ANSWER PIECE, the design's one way to answer a Bot from Inbox (prototype `pSuggestions` over
 * `replyBox`): the answers it offers as chips, then a box to write your own, with Send. A finding's
 * page and a question opened in place on an Inbox row both draw it, so the two never differ.
 *
 * A chip sends its words at once. Enter in the box sends (Shift+Enter is a new line); Send waits,
 * disabled, until something is written. While an answer is on its way, everything waits.
 */
export function ReplyPiece({
  choices,
  botName,
  placeholder,
  disabled,
  kept,
  onSend,
}: {
  /** The answers offered, each sent as it reads; none draws no chips. */
  choices?: readonly string[] | null | undefined;
  /** Who the reply goes to, for the box's name ("Reply to Growth Analyst"). */
  botName: string;
  /** What the empty box says; the design's "Reply to {Bot}…" by default. */
  placeholder?: string;
  disabled: boolean;
  /** Words to put back in the box, as when sending them failed. */
  kept?: string | undefined;
  onSend: (text: string) => void;
}) {
  return (
    <>
      {choices?.length ? (
        // biome-ignore lint/a11y/useSemanticElements: a named row of reply buttons, not a form's fieldset.
        <div
          aria-label="Suggested replies"
          className="inbox-suggestions"
          role="group"
        >
          {choices.map((choice) => (
            <button
              disabled={disabled}
              key={choice}
              onClick={() => onSend(choice)}
              type="button"
            >
              {choice}
            </button>
          ))}
        </div>
      ) : null}
      <ReplyBox
        botName={botName}
        disabled={disabled}
        kept={kept}
        onSend={onSend}
        placeholder={placeholder ?? `Reply to ${botName}…`}
      />
    </>
  );
}

function ReplyBox({
  botName,
  disabled,
  kept,
  onSend,
  placeholder,
}: {
  botName: string;
  disabled: boolean;
  kept: string | undefined;
  onSend: (text: string) => void;
  placeholder: string;
}) {
  const [text, setText] = useState(kept ?? "");
  useEffect(() => {
    if (kept) setText(kept);
  }, [kept]);
  const send = () => {
    if (disabled || !text.trim()) return;
    onSend(text.trim());
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    send();
  };
  return (
    <form className="inbox-reply" onSubmit={submit}>
      <textarea
        aria-label={`Reply to ${botName}`}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (
            pressedKey(event.nativeEvent) === "Enter" &&
            !event.shiftKey &&
            !event.nativeEvent.isComposing
          ) {
            event.preventDefault();
            send();
          }
        }}
        placeholder={placeholder}
        rows={2}
        value={text}
      />
      <button
        aria-label="Send reply"
        className="inbox-send"
        disabled={disabled || !text.trim()}
        title="Send reply"
        type="submit"
      >
        <IconArrowUp aria-hidden="true" />
      </button>
    </form>
  );
}
