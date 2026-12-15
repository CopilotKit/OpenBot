import { createFileRoute } from "@tanstack/react-router";
import { WindowsComputerPage } from "@/components/windows-computer/windows-computer-page";

/**
 * The person's Windows computer, which they and their Bot take turns on: its live screen (view-only, the whole screen,
 * not masked), taking it over and handing it back, and recording a task on it. Experimental: where Windows computers
 * aren't on, the page says there is none.
 */
export const Route = createFileRoute("/_authed/_app/windows-computer")({
  component: WindowsComputerPage,
});
