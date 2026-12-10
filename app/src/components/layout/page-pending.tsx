import { SidebarToggleBar } from "./sidebar-toggle";

/**
 * The page that was asked for, while it is still on its way: the frame's page panel, empty, said to
 * be busy. Every page the router opens draws this in its place when its code or its first data
 * takes longer than the router's pending wait (`defaultPendingComponent` in router.tsx), so the page
 * the person just left never stands in for the one they asked for.
 *
 * FOUND (2026-12-08, Chrome): on Skills, Chats then New conversation put /channel/new in the address
 * while the Skills page stayed on screen for over twenty seconds. The new conversation's code was
 * still on its way, and no page in the app said anything while its code or data loaded, so the
 * router kept the last page drawn under the new address until it came.
 *
 * Empty rather than a skeleton of any one page: it stands in for every page, and a guessed layout
 * that is wrong jumps when the real one lands. The sidebar's toggle stays in its usual band, so in a
 * narrow window, where the sheet closed as the page was asked for, the way to every other page is
 * still there while this one loads.
 */
export function PagePending() {
  return (
    <div
      aria-busy="true"
      aria-label="Opening the page"
      className="flex min-h-0 flex-1 flex-col"
      data-slot="page-pending"
      role="status"
    >
      <SidebarToggleBar />
    </div>
  );
}
