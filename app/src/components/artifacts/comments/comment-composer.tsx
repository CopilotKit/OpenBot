import { IconX } from "@tabler/icons-react";
import { type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { CommentAnchor } from "@/lib/artifacts/comments/queries";
import { AnchorQuote } from "./comment-parts";

/** The most a comment holds, as the API takes it. */
export const MOST_COMMENT_CHARACTERS = 4000;

/**
 * Where a person writes a comment: a new thread (with the words or element they picked on the
 * artifact above it, which they can drop) or a reply. Enter with Cmd or Ctrl sends; Enter alone is a
 * new line, since a comment may run to a few.
 */
export function CommentComposer({
  label,
  placeholder,
  anchor,
  onClearAnchor,
  submitLabel,
  pending,
  onSubmit,
  extra,
  autoFocus,
  onCancel,
}: {
  /** What the box is, for a screen reader. */
  label: string;
  placeholder: string;
  anchor?: CommentAnchor | null;
  onClearAnchor?: () => void;
  submitLabel: string;
  pending: boolean;
  /** Resolves true when it was saved, so the box empties; false keeps what was written. */
  onSubmit: (body: string) => Promise<boolean>;
  /** A second action beside the first, given the words written so far. */
  extra?: (body: string, clear: () => void) => ReactNode;
  autoFocus?: boolean;
  onCancel?: () => void;
}) {
  const [body, setBody] = useState("");
  const id = useId();
  const blank = body.trim() === "";
  const clear = () => setBody("");
  const submit = async () => {
    if (blank || pending) return;
    if (await onSubmit(body)) clear();
  };
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {anchor ? (
        <div className="flex items-start gap-1">
          <AnchorQuote anchor={anchor} className="flex-1" />
          {onClearAnchor ? (
            <Button
              aria-label="Comment on the whole artifact"
              onClick={onClearAnchor}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <IconX />
            </Button>
          ) : null}
        </div>
      ) : null}
      <label className="sr-only" htmlFor={id}>
        {label}
      </label>
      <Textarea
        autoFocus={autoFocus}
        className="max-h-48 min-h-16 resize-none"
        disabled={pending}
        id={id}
        maxLength={MOST_COMMENT_CHARACTERS}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void submit();
          }
          if (event.key === "Escape" && onCancel) onCancel();
        }}
        placeholder={placeholder}
        value={body}
      />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {onCancel ? (
          <Button onClick={onCancel} size="sm" type="button" variant="ghost">
            Cancel
          </Button>
        ) : null}
        {extra?.(body, clear)}
        <Button disabled={blank || pending} size="sm" type="submit">
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
