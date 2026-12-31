import type { ReactNode } from "react";

/**
 * What sits above the message box in a Bot's main chat and its subthreads, top to bottom: the dock's
 * slot (the dock is its own slice's: jobs and requests, and its reply band), then what this chat adds
 * (the line that says what Send will do). The message box, or the driver bar in its place, comes next,
 * in the conversation's own column.
 *
 * It is also where the chat says, for a screen reader, what just changed: who drives now.
 */
export function MainChatStack({
  dock,
  announcement,
  children,
}: {
  dock?: ReactNode;
  announcement: string;
  children?: ReactNode;
}) {
  return (
    <div
      className="@container/composer flex flex-col"
      data-slot="main-chat-stack"
    >
      {dock ? <div data-slot="dock-slot">{dock}</div> : null}
      {children}
      <p aria-live="polite" className="sr-only" role="status">
        {announcement}
      </p>
    </div>
  );
}
