import type { ReactNode } from "react";

/**
 * What a Bot's main chat and its subthreads add right above the message box, under the dock (the
 * conversation's `dock`): the line that says what Send will do. The message box, or the driver bar in
 * its place, comes next, in the conversation's own column.
 *
 * It is also where the chat says, for a screen reader, what just changed: who drives now.
 */
export function MainChatStack({
  announcement,
  children,
}: {
  announcement: string;
  children?: ReactNode;
}) {
  return (
    <div
      className="@container/composer flex flex-col"
      data-slot="main-chat-stack"
    >
      {children}
      <p aria-live="polite" className="sr-only" role="status">
        {announcement}
      </p>
    </div>
  );
}
