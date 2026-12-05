import { fireEvent } from "@testing-library/react";

/**
 * Every folded line under `root` opened, as a person clicking each one would: a turn's line, then
 * the steps inside it, then what each step got back. A folded step draws what it holds only once it
 * is opened (`useDrawnOnceOpened` in tool-line.tsx), so a step's line appears only once its group is
 * open, and its result once it is: this keeps opening until nothing under `root` is folded.
 */
export function openEveryFold(root: ParentNode): void {
  openFolds(root, "details:not([open]) > summary");
}

/**
 * Each finished turn's line under `root` opened, and nothing inside it: what the turn did on the way
 * to its answer, as a person opens it to read it. Its rows are drawn once it is. A task's turn folds
 * into "Worked for" (`WorkedFor`), a conversation's into its turn line (`TurnLine`).
 */
export function openWorkedFor(root: ParentNode): void {
  openFolds(
    root,
    '[data-slot="worked-for"] > details:not([open]) > summary, [data-slot="worked-for"] > div > details:not([open]) > summary, details[data-slot="turn-line"]:not([open]) > summary',
  );
}

function openFolds(root: ParentNode, selector: string): void {
  for (
    let summary = root.querySelector(selector);
    summary;
    summary = root.querySelector(selector)
  )
    fireEvent.click(summary);
}
