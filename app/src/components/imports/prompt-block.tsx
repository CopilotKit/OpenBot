/**
 * A prompt the person copies into another assistant, shown whole: every line of it, wrapped to the
 * column, at any width. A box of fixed height cut its last line in half ("END OF INSTRUCTIONS"), so
 * a person couldn't see where the prompt ends. One click selects all of it, for where the Copy
 * button is refused.
 */
export function PromptBlock({
  className,
  label,
  prompt,
}: {
  className?: string;
  /** What the block is called to a screen reader: "The project prompt". */
  label: string;
  prompt: string;
}) {
  return (
    <figure aria-label={label} className={className} data-slot="prompt-block">
      <pre className="whitespace-pre-wrap break-words rounded-md border border-input bg-muted px-2.5 py-2 font-mono text-muted-foreground text-xs leading-relaxed select-all">
        {prompt}
      </pre>
    </figure>
  );
}
